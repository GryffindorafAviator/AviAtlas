"""Optional cross-encoder reranking, and the evidence selected for answers."""
from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aviatlas.answering.context import estimate_tokens, select_evidence
from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.main import app
from aviatlas.chunking.greedy_chunker import GreedyChunker
from aviatlas.parsing.models import Block, BlockType, DocumentMetadata, ParsedDocument
from aviatlas.retrieval.dense import DenseRetriever
from aviatlas.retrieval.embedding import SentenceTransformerEmbedder
from aviatlas.retrieval.hybrid import HybridRetriever
from aviatlas.retrieval.keyword import KeywordRetriever
from aviatlas.retrieval.models import RetrievalResult
from aviatlas.retrieval.rerank import CrossEncoderReranker, rerank_candidates
from aviatlas.services.documents import DocumentService
from aviatlas.services.qa import QuestionAnsweringService, SearchService
from aviatlas.services.scope import ScopeResolver
from aviatlas.storage.keyword_index import SQLiteKeywordIndex
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex
from aviatlas.storage.qa_log_repository import SQLiteQALogRepository
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository


class Encoder:
    """The query and the notes point the same way, so first-stage order is notes first, deterministically."""
    def encode(self, texts, **kwargs):
        return np.array([[0.0, 1.0] if t == 'entropy' or 'often' in t else [1.0, 0.0] for t in texts])


class CrossEncoder:
    """Prefers passages that state a definition, whatever the first stage thought."""
    def __init__(self):
        self.pairs = []

    def predict(self, pairs, **kwargs):
        self.pairs.append(pairs)
        return np.array([5.0 if 'is defined as' in text else -1.0 for _, text in pairs])


class Answerer:
    def __init__(self):
        self.calls = []

    def generate(self, question, sources, **kwargs):
        self.calls.append(sources)
        return 'Answer [1].'


TEXTS = {
    'notes.txt': 'entropy entropy entropy entropy, mentioned often but never explained.',
    'definition.txt': 'In thermodynamics, entropy is defined as a measure of disorder.',
    'other.txt': 'entropy entropy appears in information theory too.',
}


@pytest.fixture
def lib(tmp_path):
    repo = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    vectors, embedder, keywords = InMemoryVectorIndex(), SentenceTransformerEmbedder('test', Encoder()), SQLiteKeywordIndex(repo)

    def parse(path):
        return ParsedDocument(metadata=DocumentMetadata(), blocks=[
            Block(id=uuid4(), type=BlockType.PARAGRAPH, order=0, content=path.read_text())])

    docs = DocumentService(repo, vectors, tmp_path / 'uploads', lambda: SimpleNamespace(parse=parse),
                           GreedyChunker(), embedder, keywords)
    for name, text in TEXTS.items():
        docs.parse(docs.upload(name, BytesIO(text.encode())).id)
    cross = CrossEncoder()
    dense, keyword = DenseRetriever(repo, embedder, vectors), KeywordRetriever(repo, keywords)
    plain = HybridRetriever(dense, keyword)
    reranking = HybridRetriever(dense, keyword, reranker=CrossEncoderReranker('test-reranker', cross), rerank_k=10)
    resolver, logs, answerer = ScopeResolver(repo), SQLiteQALogRepository(repo), Answerer()
    state = SimpleNamespace(cross=cross, answerer=answerer, logs=logs)

    def use(retriever):
        state.services = Services(docs, QuestionAnsweringService(repo, retriever, answerer, resolver, logs=logs),
                                  search=SearchService(retriever, resolver), logs=logs)
    use(reranking)
    state.use = lambda which: use(reranking if which == 'rerank' else plain)
    app.dependency_overrides[get_services] = lambda: state.services
    with TestClient(app) as client:
        state.http = client
        yield state
    app.dependency_overrides.pop(get_services, None)


def names(results):
    return [r['document_name'] for r in results]


def test_reranker_reorders_first_stage_candidates_and_reports_them(lib):
    first_stage = names(lib.http.post('/api/v1/search', json={'query': 'entropy', 'rerank': False}).json()['results'])
    assert first_stage[0] == 'notes.txt'
    debug = lib.http.post('/api/v1/search/debug', json={'query': 'entropy', 'top_k': 2}).json()
    assert names(debug['results']) == ['definition.txt', 'notes.txt']
    assert names(debug['candidates']) == first_stage            # what the reranker received, in first-stage order
    top = debug['results'][0]
    assert top['scores']['rerank'] == 5.0 and top['ranks']['hybrid'] == first_stage.index('definition.txt') + 1
    assert debug['config']['reranker'] == 'test-reranker' and debug['config']['rerank_k'] == 3
    assert debug['timings_ms']['rerank'] >= 0
    assert lib.cross.pairs[-1][0][0] == 'entropy'


def test_rerank_flag_and_unconfigured_reranker(lib):
    assert lib.http.post('/api/v1/search/debug', json={'query': 'entropy', 'rerank': False}).json()['candidates'] == []
    assert names(lib.http.post('/api/v1/search', json={'query': 'entropy', 'method': 'bm25', 'rerank': True})
                 .json()['results'])[0] == 'definition.txt'
    lib.use('plain')
    response = lib.http.post('/api/v1/search', json={'query': 'entropy', 'rerank': True})
    assert response.status_code == 400 and 'RERANKER_MODEL' in response.json()['detail']
    assert lib.http.post('/api/v1/search', json={'query': 'entropy'}).status_code == 200


def test_rerank_candidate_setting(monkeypatch):
    monkeypatch.setenv('RERANK_CANDIDATES', '30')
    assert rerank_candidates() == 30
    for bad in ('0', '500', 'many'):
        monkeypatch.setenv('RERANK_CANDIDATES', bad)
        with pytest.raises(ValueError, match='RERANK_CANDIDATES'):
            rerank_candidates()


def result(text, rank):
    return RetrievalResult(chunk_id=uuid4(), content=text, rank=rank)


def test_evidence_selection_drops_duplicates_then_respects_budget_and_limit():
    passage = 'Angular velocity measures how fast a body rotates about an axis. ' * 3
    candidates = [result(passage, 1), result(passage.upper(), 2), result('Torque changes angular momentum.', 3),
                  result('x' * 4000, 4), result('Moment of inertia resists rotation.', 5), result('Extra.', 6)]
    plan = select_evidence(candidates, 3, budget=200)
    assert [c.rank for c in plan.sources] == [1, 3, 5]
    assert plan.dropped == [{'chunk_id': str(candidates[1].chunk_id), 'rank': 2, 'reason': 'duplicate'},
                            {'chunk_id': str(candidates[3].chunk_id), 'rank': 4, 'reason': 'budget'}]
    assert plan.tokens == sum(estimate_tokens(c.content) for c in plan.sources)
    # The best candidate is kept even when it alone exceeds the budget.
    assert [c.rank for c in select_evidence(candidates[3:], 3, budget=10).sources] == [4]


def test_token_estimate_counts_cjk_characters():
    assert estimate_tokens('abcdefgh') == 2
    assert estimate_tokens('角速度描述转动') == 7
    assert estimate_tokens('角速度 angular') == 3 + 2


def test_answers_cite_the_selected_evidence_and_log_the_selection(lib):
    response = lib.http.post('/api/v1/ask', json={'question': 'entropy', 'top_k': 2})
    assert response.status_code == 200, response.text
    sources = response.json()['sources']
    assert names(sources) == ['definition.txt', 'notes.txt']
    assert [s.document_name for s in lib.answerer.calls[-1]] == names(sources)   # citations [1], [2] match
    log = lib.logs.list(1, 0)[0][0]
    assert log.context['selected'] == 2 and log.context['evidence_tokens'] > 0
    assert lib.http.get(f'/api/v1/logs/{log.log_id}').json()['context'] == log.context


def test_gpu_reranking_waits_for_another_rerank_but_not_for_a_document_conversion(monkeypatch):
    import threading
    from aviatlas import gpu
    from aviatlas.retrieval import rerank
    from aviatlas.retrieval.hybrid import RetrievalRun
    monkeypatch.setattr(rerank, 'GPU_WAIT_SECONDS', 0.05)
    reranker = CrossEncoderReranker('test-reranker', CrossEncoder(), device='mps')
    assert reranker.score('q', ['x is defined as y']) == [5.0]
    assert not gpu.GPU_LOCK.locked()
    gpu.GPU_LOCK.acquire()   # a document conversion holds the GPU
    try:
        with pytest.raises(rerank.RerankUnavailable):
            reranker.score('q', ['text'])
        retriever = HybridRetriever(None, None, reranker=reranker, rerank_k=5)
        run = retriever._rerank(RetrievalRun('q', 'hybrid', [result('a', 1), result('b', 2), result('c', 3)]), 2)
        assert [r.rank for r in run.results] == [1, 2] and 'GPU' in run.config['rerank_skipped']
        assert run.candidates == []
    finally:
        gpu.GPU_LOCK.release()
    # A short hold (another rerank) is waited for.
    gpu.GPU_LOCK.acquire()
    threading.Timer(0.01, gpu.GPU_LOCK.release).start()
    assert reranker.score('q', ['plain']) == [-1.0]
    # CPU reranking never takes the GPU lock.
    gpu.GPU_LOCK.acquire()
    try:
        assert CrossEncoderReranker('t', CrossEncoder(), device='cpu').score('q', ['plain']) == [-1.0]
    finally:
        gpu.GPU_LOCK.release()
