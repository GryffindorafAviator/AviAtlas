"""Retrieve evidence and generate source-aware answers independently of HTTP."""
import logging
from datetime import datetime, timezone
from time import perf_counter
from uuid import UUID
from aviatlas.answering.context import ContextPlan, select_evidence
from aviatlas.answering.generator import AnswerConfigurationError, AnswerGenerationError
from aviatlas.answering.segments import invalid_citations, join_segments, split_segments
from aviatlas.retrieval.hybrid import METHODS, RetrievalRun
from aviatlas.retrieval.models import RetrievalResult
from aviatlas.storage.qa_log_repository import QALog, source_reference
from aviatlas.verification.claims import checks
from aviatlas.services.errors import (
    ResourceExpired, ServiceError, InvalidInput, DocumentNotFound, DocumentNotReady, RetrievalUnavailable,
    GenerationUnavailable, GenerationFailed,
)
from aviatlas.services.models import (
    AnswerMode, AnswerResult, AnswerSegment, ResolvedScope, ScopeRequest, SearchResult, Selection,
)
from aviatlas.services.ports import DocumentRepository, Answerer, Retriever
from aviatlas.services.scope import ScopeResolver

logger = logging.getLogger(__name__)

MAX_SELECTION_CHARS = 2000
NO_EVIDENCE = "The documents in scope contain nothing that answers this question."
NO_DOCUMENTS = "There are no searchable documents in scope. Upload and process a document first."


def elapsed(start: float) -> float:
    return round((perf_counter() - start) * 1000, 1)


def model_label(answerer) -> str | None:
    label = getattr(answerer, "model_label", None)
    return label() if callable(label) else None


def new_log(kind: str, question: str, mode: str, search_query: str, scope: ScopeRequest,
            resolved: ResolvedScope, answerer) -> QALog:
    return QALog(kind=kind, question=question, mode=mode, status="failed", search_query=search_query,
                 scope={"document_ids": [str(d) for d in scope.document_ids] if scope.document_ids else None,
                        "collection_id": str(scope.collection_id) if scope.collection_id else None},
                 document_ids=[str(d) for d in resolved.document_ids],
                 skipped_document_ids=[str(d) for d in resolved.skipped_document_ids], model=model_label(answerer))


def record_log(logs, log: QALog) -> None:
    """Logging must never fail an answer."""
    if logs is None:
        return
    try:
        logs.add(log)
    except Exception:
        logger.exception("Could not write Q&A log")


def validate_question(question: str, mode: str, selection: Selection | None,
                      top_k: int) -> tuple[str, Selection | None]:
    """Return the stripped question and selection (None if blank)."""
    query = question.strip()
    if not query:
        raise InvalidInput("Question cannot be empty.")
    if not 1 <= top_k <= 10:
        raise InvalidInput("top_k must be between 1 and 10.")
    if mode not in ("grounded", "open"):
        raise InvalidInput("mode must be 'grounded' or 'open'.")
    if selection is not None:
        text = selection.text.strip()
        if not text:
            return query, None
        if len(text) > MAX_SELECTION_CHARS:
            raise InvalidInput(f"Selected text must be at most {MAX_SELECTION_CHARS} characters.")
        selection = Selection(text, selection.document_id, selection.page_number)
    return query, selection


def retrieve_evidence(retriever: Retriever, resolver: ScopeResolver, resolved: ResolvedScope,
              query: str, top_k: int) -> ContextPlan:
    """Retrieve spare candidates, then select up to `top_k` within the evidence budget."""
    if not resolved.document_ids:
        return ContextPlan([])
    try:
        candidates = retriever.search(query, resolver.retrieval_scope(resolved), min(2 * top_k, 20))
        return select_evidence(candidates, top_k)
    except DocumentNotReady:
        raise
    except Exception as exc:
        logger.exception("Retrieval failed for %d documents", len(resolved.document_ids))
        raise RetrievalUnavailable("Retrieval failed. Please retry.") from exc


class SearchService:
    """Knowledge search; available even when no answer model is configured (§15.4)."""

    def __init__(self, retriever, resolver: ScopeResolver):
        self.retriever = retriever  # a HybridRetriever: supports method= and run()
        self.resolver = resolver

    @staticmethod
    def _validate(query: str, top_k: int, method: str) -> str:
        query = query.strip()
        if not query:
            raise InvalidInput("Search query cannot be empty.")
        if not 1 <= top_k <= 50:
            raise InvalidInput("top_k must be between 1 and 50.")
        if method not in METHODS:
            raise InvalidInput(f"method must be one of: {', '.join(METHODS)}.")
        return query

    def _check_rerank(self, rerank: bool | None) -> None:
        if rerank and getattr(self.retriever, "reranker", None) is None:
            raise InvalidInput("Reranking is not configured. Set RERANKER_MODEL in backend/.env.")

    def search(self, query: str, scope: ScopeRequest, top_k: int = 10, method: str = "hybrid",
               rerank: bool | None = None) -> SearchResult:
        query = self._validate(query, top_k, method)
        self._check_rerank(rerank)
        resolved = self.resolver.resolve(scope)
        temporary = self.resolver.temporary_ids(resolved)
        run = self._run(resolved, query, top_k, method, rerank)
        self.resolver.ensure_live(temporary)
        return SearchResult(query, run.results if run else [], resolved.document_ids, resolved.skipped_document_ids)

    def inspect(self, query: str, scope: ScopeRequest, top_k: int = 10,
                method: str = "hybrid", rerank: bool | None = None) -> tuple[RetrievalRun, ResolvedScope]:
        """Retrieval with every stage's candidates, scores, and timings (§9.8)."""
        query = self._validate(query, top_k, method)
        self._check_rerank(rerank)
        resolved = self.resolver.resolve(scope)
        temporary = self.resolver.temporary_ids(resolved)
        run = self._run(resolved, query, top_k, method, rerank) or RetrievalRun(query, method, [])
        self.resolver.ensure_live(temporary)
        return run, resolved

    def _run(self, resolved: ResolvedScope, query: str, top_k: int, method: str,
             rerank: bool | None = None) -> RetrievalRun | None:
        if not resolved.document_ids:
            return None
        try:
            if rerank is None:  # retrievers without reranking support keep their old signature
                return self.retriever.run(query, self.resolver.retrieval_scope(resolved), top_k, method)
            return self.retriever.run(query, self.resolver.retrieval_scope(resolved), top_k, method, rerank)
        except DocumentNotReady:
            raise
        except Exception as exc:
            logger.exception("Retrieval failed for %d documents", len(resolved.document_ids))
            raise RetrievalUnavailable("Retrieval failed. Please retry.") from exc


class QuestionAnsweringService:
    def __init__(self, repository: DocumentRepository, retriever: Retriever, answerer: Answerer,
                 resolver: ScopeResolver | None = None, logs=None):
        self.repository = repository
        self.logs = logs
        self.retriever = retriever
        self.answerer = answerer
        self.resolver = resolver or ScopeResolver(repository)

    def ask(self, document_id: UUID, question: str, top_k: int = 3) -> AnswerResult:
        """Document-grounded question answering over one document."""
        record = self.repository.get(document_id)
        if record is None:
            raise DocumentNotFound("Document not found.")
        if record.is_expired(self.resolver.clock()):
            raise ResourceExpired("Temporary resource has expired.")
        if not record.chunks:
            raise DocumentNotReady("Document has not been indexed yet. Please parse it first.")
        return self.answer(question, ScopeRequest(document_ids=[document_id]), top_k=top_k)

    def answer(self, question: str, scope: ScopeRequest, *, mode: AnswerMode = "grounded",
               selection: Selection | None = None, top_k: int = 5) -> AnswerResult:
        query, selection = validate_question(question, mode, selection, top_k)
        resolved = self.resolver.resolve(scope)
        self.resolver.validate_selection(selection, resolved)
        temporary = self.resolver.temporary_ids(resolved)
        single = scope.document_ids[0] if scope.document_ids and len(scope.document_ids) == 1 else None
        # The selected passage sharpens retrieval toward the part being read.
        retrieval_query = f"{query}\n{selection.text}" if selection else query
        log = new_log("ask", query, mode, retrieval_query, scope, resolved, self.answerer)
        started = perf_counter()
        sources: list[RetrievalResult] = []

        def result(segments: list[AnswerSegment], invalid: list[int] | None = None) -> AnswerResult:
            self.resolver.ensure_live(temporary)
            log.answer, log.segments, log.invalid_citations = join_segments(segments), [s.__dict__ for s in segments], invalid or []
            return AnswerResult(single, question, join_segments(segments), sources,
                                datetime.now(timezone.utc), mode, segments, invalid or [],
                                resolved.document_ids, resolved.skipped_document_ids,
                                checks(segments, {n: s.content for n, s in enumerate(sources, 1)}))

        try:
            plan = retrieve_evidence(self.retriever, self.resolver, resolved, retrieval_query, top_k)
            sources, log.context = plan.sources, plan.summary()
            log.timings_ms["retrieval"] = elapsed(started)
            log.sources = [source_reference(n, s) for n, s in enumerate(sources, 1)]
            if not sources and mode == "grounded":
                # Never ask the model to answer without evidence in grounded modes.
                log.status = "no_evidence"
                return result([AnswerSegment("library", NO_EVIDENCE if resolved.document_ids else NO_DOCUMENTS)])
            generating = perf_counter()
            try:
                raw = self.answerer.generate(query, sources, mode=mode, selection=selection)
            except AnswerConfigurationError as exc:
                raise GenerationUnavailable(str(exc)) from exc
            except AnswerGenerationError as exc:
                raise GenerationFailed(str(exc)) from exc
            log.timings_ms["generation"] = elapsed(generating)
            segments = split_segments(raw, mode)
            if not segments:
                raise GenerationFailed("The model returned an empty answer. Please retry.")
            log.status = "complete"
            return result(segments, invalid_citations(raw, len(sources)))
        except ServiceError as exc:
            log.error = str(exc)
            raise
        finally:
            log.timings_ms["total"] = elapsed(started)
            record_log(None if temporary else self.logs, log)
