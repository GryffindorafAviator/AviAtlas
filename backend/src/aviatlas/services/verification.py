"""Verify the citations of a saved answer on request (FR-VER-04 to -10).

1. Local checks and calculation (no model).
2. Citation support: one model call judges each claim against its cited excerpts.
3. Cross-check: claims the citations do not establish are searched in the conversation's
   documents; one more model call judges them against the passages found, so support
   elsewhere and conflicting passages are reported (quotes must be verbatim, as in step 2).
"""
from __future__ import annotations
import logging
from dataclasses import asdict
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

from aviatlas.answering.generator import AnswerConfigurationError, AnswerGenerationError
from aviatlas.services.errors import (
    ConversationNotFound, GenerationFailed, GenerationUnavailable, InvalidInput, ServiceError,
)
from aviatlas.services.models import ScopeRequest
from aviatlas.services.qa import model_label
from aviatlas.answering.segments import _CITATION
from aviatlas.verification.claims import Claim, extract_claims, local_checks
from aviatlas.verification.support import (
    INSTRUCTIONS, LIMITATIONS, METHOD, VerificationFailed, judge, parse, payload,
)

STATUSES = ("supported", "unsupported", "conflicting", "insufficient_evidence", "computed", "unverified")
CROSS_CHECK_CLAIMS = 5   # claims searched per report
CROSS_CHECK_K = 3        # passages per claim
_FIRST_LIBRARY_EXCERPT = 101  # numbers for found passages, apart from the answer's citations
logger = logging.getLogger(__name__)


class VerificationService:
    def __init__(self, conversations, repository, answerer):
        self.conversations, self.repository, self.answerer = conversations, repository, answerer

    def _message(self, conversation_id: UUID, message_id: UUID):
        message = next((m for m in self.conversations.messages(conversation_id) if m.message_id == message_id), None)
        if message is None or message.role != "assistant":
            raise ConversationNotFound("Answer not found.")
        if message.status not in ("complete", "stopped") or not message.content.strip():
            raise InvalidInput("Only finished answers can be verified.")
        return message

    def _judge(self, claims, excerpts):
        try:
            raw = self.answerer.judge(INSTRUCTIONS, payload(claims, excerpts))
        except AnswerConfigurationError as exc:
            raise GenerationUnavailable(str(exc)) from exc
        except AnswerGenerationError as exc:
            raise GenerationFailed(str(exc)) from exc
        try:
            return judge(claims, excerpts, parse(raw))
        except VerificationFailed as exc:
            raise GenerationFailed(str(exc)) from exc

    def _cross_check(self, conversation_id: UUID, results, chunk_of: dict) -> tuple[dict[int, list[dict]], str | None]:
        """Passages elsewhere in the conversation's documents that support or conflict with weak claims.
        Returns findings per claim index, and a limitation when the search could not run."""
        weak = [r for r in results if r.status in ("unsupported", "insufficient_evidence")
                or (r.status == "supported" and "uncited" in r.notes)][:CROSS_CHECK_CLAIMS]
        retriever, resolver = getattr(self.conversations, "retriever", None), getattr(self.conversations, "resolver", None)
        if not weak or retriever is None or resolver is None:
            return {}, None
        try:
            conversation = self.conversations.get(conversation_id)
            resolved = resolver.resolve(ScopeRequest(conversation.document_ids, conversation.collection_id))
            scope = resolver.retrieval_scope(resolved)
            excerpts, numbers, claims = {}, {}, []
            for r in weak:
                query = _CITATION.sub("", r.claim.text).strip()
                cited = {chunk_of.get(n) for n in r.claim.citations}  # already judged in step 2
                found = []
                for hit in retriever.search(query, scope, CROSS_CHECK_K + len(cited)) if resolved.document_ids else []:
                    if hit.chunk_id in cited:
                        continue
                    if hit.chunk_id not in numbers:
                        numbers[hit.chunk_id] = _FIRST_LIBRARY_EXCERPT + len(numbers)
                        excerpts[numbers[hit.chunk_id]] = {"document": hit.document_name, "hit": hit,
                                                           "pages": list(hit.page_range) if hit.page_range else None,
                                                           "text": hit.content}
                    found.append(numbers[hit.chunk_id])
                    if len(found) == CROSS_CHECK_K:
                        break
                if found:
                    claims.append(Claim(r.claim.index, r.claim.text, r.claim.source_type, found))
        except ServiceError as exc:
            logger.info("Cross-check skipped for %s: %s", conversation_id, exc)
            return {}, "cross_check_unavailable"
        if not claims:
            return {}, None
        sent = {n: {k: v for k, v in e.items() if k != "hit"} for n, e in excerpts.items()}
        findings = {}
        for outcome in self._judge(claims, sent):
            if outcome.status not in ("supported", "conflicting"):
                continue  # judged without a verified quote, or not about these passages
            findings[outcome.claim.index] = [{
                "relation": "supports" if outcome.status == "supported" else "conflicts", "quote": e.quote,
                "document_id": str(excerpts[e.citation]["hit"].document_id), "document_name": excerpts[e.citation]["document"],
                "chunk_id": str(excerpts[e.citation]["hit"].chunk_id), "page_range": excerpts[e.citation]["pages"],
            } for e in outcome.evidence]
        return findings, None

    def verify(self, conversation_id: UUID, message_id: UUID, *, cross_check: bool = True) -> dict:
        message = self._message(conversation_id, message_id)
        segments = [SimpleNamespace(**s) for s in message.payload.get("segments") or []] \
            or [SimpleNamespace(source_type="library", text=message.content)]
        excerpts = {n: {"document": s.document_name, "pages": list(s.page_range) if s.page_range else None,
                        "text": s.content} for n, s in message.sources}
        claims = local_checks(extract_claims(segments), {n: e["text"] for n, e in excerpts.items()})
        started = datetime.now(timezone.utc)
        if claims and excerpts:
            results = self._judge(claims, excerpts)
        else:
            # Nothing to send: no document claims, or every source was deleted.
            results = judge(claims, excerpts, {})
        findings, skipped = ({}, None)
        if cross_check and claims:
            findings, skipped = self._cross_check(conversation_id, results, {n: s.chunk_id for n, s in message.sources})
        for r in results:
            found = findings.get(r.claim.index) or []
            if any(f["relation"] == "conflicts" for f in found):
                r.status, r.notes = "conflicting", r.notes + ["conflicts_with_other_source"]
            elif found:
                r.notes = r.notes + ["supported_by_other_source"]
        claim_rows = []
        for r in results:
            source = dict(message.sources)
            claim_rows.append({
                "index": r.claim.index, "text": r.claim.text, "source_type": r.claim.source_type,
                "citations": r.claim.citations, "hints": r.claim.hints, "status": r.status,
                "model_verdict": r.model_verdict, "reason": r.reason, "notes": r.notes,
                "suggested_citations": r.suggested_citations,
                "computations": [asdict(c) for c in getattr(r.claim, "computations", [])],
                "library_evidence": findings.get(r.claim.index) or [],
                "evidence": [{**asdict(e), "document_name": source[e.citation].document_name,
                              "page_range": list(source[e.citation].page_range) if source[e.citation].page_range else None}
                             for e in r.evidence]})
        verification_id = uuid4()
        report = {
            "verification_id": str(verification_id), "message_id": str(message_id), "method": METHOD,
            "model": model_label(self.answerer) if claims and excerpts else None,
            "created_at": started.isoformat(), "claims": claim_rows,
            "summary": {s: sum(c["status"] == s for c in claim_rows) for s in STATUSES},
            "unchecked_segments": sum(s.source_type == "model" for s in segments),
            "cross_checked": cross_check and bool(claims) and skipped is None,
            # Cross-checking searches the conversation's own documents, not independent sources.
            "limitations": [("conversation_documents_only" if l == "no_cross_validation" and cross_check and skipped is None else l)
                            for l in LIMITATIONS] + (["no_sources"] if not excerpts else []) + ([skipped] if skipped else []),
        }
        self.repository.add(verification_id, message_id, started, report)
        return report

    def latest(self, message_ids: list[UUID]) -> dict[UUID, dict]:
        return self.repository.latest(message_ids)
