"""Choose the evidence and history sent to the answer model.

Retrieval returns more candidates than an answer needs. Selection keeps them in rank order
and drops a candidate when it repeats text already chosen (near-duplicates appear when the
same passage is indexed in two documents, or when chunks overlap) or when it would exceed
the token budget. Citation numbers are assigned after selection, so they always match what
the model saw. Documents are not forced into the selection for diversity: retrieval rank
decides, and duplicates no longer take the places of other sources.
"""
from __future__ import annotations
from collections.abc import Sequence
from dataclasses import dataclass, field
import math
import re

from aviatlas.retrieval.models import RetrievalResult

EVIDENCE_TOKENS = 6000   # evidence budget per answer
HISTORY_TOKENS = 2000    # earlier conversation turns
DUPLICATE_SHARE = 0.8    # share of a candidate's terms already in one chosen source
_CJK = re.compile(r"[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]")
_TERM = re.compile(r"[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]|\w+")


def estimate_tokens(text: str) -> int:
    """A conservative, tokenizer-free estimate: one per CJK character, one per four other characters.

    Exact counts depend on the provider's tokenizer; the budget only needs the right magnitude.
    """
    cjk = len(_CJK.findall(text))
    return cjk + math.ceil((len(text) - cjk) / 4)


def _terms(text: str) -> set[str]:
    return set(_TERM.findall(text.lower()))


@dataclass
class ContextPlan:
    sources: list[RetrievalResult]
    tokens: int = 0
    dropped: list[dict] = field(default_factory=list)  # {"chunk_id", "rank", "reason"}

    def summary(self) -> dict:
        """For the Q&A log."""
        return {"evidence_tokens": self.tokens, "selected": len(self.sources), "dropped": self.dropped}


def select_evidence(candidates: Sequence[RetrievalResult], limit: int, *,
                    budget: int = EVIDENCE_TOKENS) -> ContextPlan:
    plan = ContextPlan([])
    chosen: list[set[str]] = []
    for candidate in candidates:
        reason = None
        terms = _terms(candidate.content)
        cost = estimate_tokens(candidate.content)
        if len(plan.sources) >= limit:
            reason = "limit"
        elif terms and any(len(terms & kept) >= DUPLICATE_SHARE * len(terms) for kept in chosen):
            reason = "duplicate"
        elif plan.sources and plan.tokens + cost > budget:
            reason = "budget"
        if reason:
            if reason != "limit":
                plan.dropped.append({"chunk_id": str(candidate.chunk_id), "rank": candidate.rank, "reason": reason})
            continue
        # The best candidate is always kept; alone it may exceed the budget, since chunk size is bounded.
        plan.sources.append(candidate)
        plan.tokens += cost
        chosen.append(terms)
    return plan


def fit_history(history: Sequence[dict], budget: int = HISTORY_TOKENS) -> list[dict]:
    """Keep the newest messages within the token budget, starting on a user message."""
    kept, used = [], 0
    for message in reversed(history):
        used += estimate_tokens(message["content"])
        if used > budget:
            break
        kept.append(message)
    kept.reverse()
    while kept and kept[0]["role"] != "user":
        kept.pop(0)
    return kept
