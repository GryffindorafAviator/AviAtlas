"""Optional second stage: a cross-encoder rescores the first stage's candidates.

A cross-encoder reads the query and the whole chunk together (up to 512 tokens), so it also
sees text past the embedding model's 128-token window. It is too slow to run over a library,
so it only reorders the top `RERANK_CANDIDATES` candidates of dense, BM25 or hybrid retrieval.
Off unless `RERANKER_MODEL` is set. It runs on the Apple GPU when there is one (about ten times
faster than CPU), sharing `GPU_LOCK` with Docling: another rerank is waited for, but a document
conversion is not (`RerankUnavailable`), and the first-stage order is used instead.
"""
from collections.abc import Sequence
from functools import lru_cache
from threading import Lock
import os

from aviatlas.gpu import GPU_LOCK, uses_gpu

_LOCK = Lock()  # the model is not thread-safe; one batch of pairs at a time
GPU_WAIT_SECONDS = 5  # longer than another rerank takes, much shorter than a document conversion


class RerankUnavailable(RuntimeError):
    """The GPU is busy with document conversion; use the first-stage order."""


def reranker_model_name() -> str | None:
    return os.getenv("RERANKER_MODEL") or None


def rerank_candidates() -> int:
    raw = os.getenv("RERANK_CANDIDATES") or "20"
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError("RERANK_CANDIDATES must be a whole number.") from exc
    if not 1 <= value <= 100:
        raise ValueError("RERANK_CANDIDATES must be between 1 and 100.")
    return value


def default_device() -> str:
    try:
        import torch
        return "mps" if torch.backends.mps.is_available() else "cpu"
    except ImportError:
        return "cpu"


@lru_cache(maxsize=1)
def _load(model_name: str, device: str):
    from sentence_transformers import CrossEncoder
    return CrossEncoder(model_name, device=device, max_length=512)


class CrossEncoderReranker:
    """`model` may be injected for tests: anything with `predict(pairs) -> scores`."""

    def __init__(self, model_name: str, model=None, *, device: str | None = None):
        self.model_name, self._model = model_name, model
        self.device = device or os.getenv("RERANKER_DEVICE") or default_device()

    def score(self, query: str, texts: Sequence[str]) -> list[float]:
        if not texts:
            return []
        gpu = uses_gpu(self.device)
        if gpu and not GPU_LOCK.acquire(timeout=GPU_WAIT_SECONDS):
            raise RerankUnavailable("Reranking skipped: the GPU is processing a document.")
        try:
            with _LOCK:
                model = self._model or _load(self.model_name, self.device)
                scores = model.predict([(query, text) for text in texts], batch_size=8, show_progress_bar=False)
        finally:
            if gpu:
                GPU_LOCK.release()
        return [float(s) for s in scores]


def create_reranker() -> CrossEncoderReranker | None:
    name = reranker_model_name()
    return CrossEncoderReranker(name) if name else None
