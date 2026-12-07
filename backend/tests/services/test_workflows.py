"""Application workflows can run without FastAPI or model providers."""
from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import numpy as np
import pytest

from aviatlas.chunking.greedy_chunker import GreedyChunker
from aviatlas.parsing.models import Block, BlockType, DocumentMetadata, ParsedDocument
from aviatlas.retrieval.dense import DenseRetriever
from aviatlas.retrieval.embedding import SentenceTransformerEmbedder
from aviatlas.services.documents import DocumentService
from aviatlas.services.errors import DocumentProcessingFailed, DocumentNotReady
from aviatlas.services.qa import QuestionAnsweringService
from aviatlas.storage.document_registry import DocumentRegistry
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex


class Encoder:
    def encode(self, texts, **kwargs):
        return np.array([[1., 0.] for _ in texts])


def test_services_share_index_and_keep_it_when_a_reparse_fails(tmp_path):
    repository, vectors = DocumentRegistry(), InMemoryVectorIndex()
    embedder = SentenceTransformerEmbedder('test-model', Encoder())
    block = Block(id=uuid4(), type=BlockType.PARAGRAPH, order=0, content='test evidence')
    parsed = ParsedDocument(metadata=DocumentMetadata(page_count=1), blocks=[block])
    parser = SimpleNamespace(parse=lambda path: parsed)
    docs = DocumentService(repository, vectors, tmp_path, lambda: parser, GreedyChunker(), embedder)
    qa = QuestionAnsweringService(repository, DenseRetriever(repository, embedder, vectors),
                                 SimpleNamespace(generate=lambda question, sources, **kwargs: 'answer [1]'))
    record = docs.upload('test.pdf', BytesIO(b'%PDF'))
    assert record.filepath.read_bytes() == b'%PDF'
    docs.parse(record.id)
    [hit] = qa.ask(record.id, 'question').sources
    assert (hit.content, hit.document_id, hit.rank, hit.retrieval_method) == (
        'test evidence', record.id, 1, 'dense')
    def fail(path): raise ValueError('bad input')
    parser.parse = fail
    with pytest.raises(DocumentProcessingFailed): docs.parse(record.id)
    # The previous version keeps serving, and the failure is reported on the document.
    kept = docs.get(record.id)
    assert kept.status == 'indexed' and 'previous version is still in use' in kept.metadata['last_error']
    assert qa.ask(record.id, 'question').sources[0].content == 'test evidence'
    parser.parse = lambda path: parsed
    docs.update_metadata(record.id, {'title': 'Custom title', 'authors': ['Reader'], 'tags': ['Science']})
    docs.save_reading_progress(record.id, 1, .5)
    docs.parse(record.id)
    assert docs.get(record.id).title == 'Custom title'
    assert docs.get(record.id).metadata['authors'] == ['Reader']
    assert docs.reading_progress(record.id)['position'] == .5
    assert qa.ask(record.id, 'question').answer == 'answer [1]'
    assert 'last_error' not in docs.get(record.id).metadata
    # A document that never had an index still fails outright.
    fresh = docs.upload('other.pdf', BytesIO(b'%PDF other'))
    parser.parse = fail
    with pytest.raises(DocumentProcessingFailed): docs.parse(fresh.id)
    assert docs.get(fresh.id).status == 'failed' and not vectors.contains(fresh.id)
    with pytest.raises(DocumentNotReady): qa.ask(fresh.id, 'question')


def test_empty_retrieval_does_not_invoke_generator(tmp_path):
    repository = DocumentRegistry()
    record = repository.register('test.pdf')
    from aviatlas.retrieval.models import RetrievalChunk
    record.chunks = [RetrievalChunk(content='evidence')]
    record.set_status('indexed')
    def unexpected(*args): raise AssertionError('Generator must not be called')
    qa = QuestionAnsweringService(repository, SimpleNamespace(search=lambda query, scope, top_k: []),
                                 SimpleNamespace(generate=unexpected))
    assert qa.ask(record.id, 'question').sources == []


@pytest.mark.parametrize('failure', ['vectors', 'keywords', 'snapshot', 'rollback'])
def test_reprocess_publication_failure_restores_serving_version(tmp_path, failure):
    from aviatlas.storage.keyword_index import InMemoryKeywordIndex
    from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
    repository = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    vectors, keywords = InMemoryVectorIndex(), InMemoryKeywordIndex()
    embedder = SentenceTransformerEmbedder('test-model', Encoder())
    def parsed(text):
        return ParsedDocument(metadata=DocumentMetadata(title=text, page_count=1), blocks=[
            Block(id=uuid4(), type=BlockType.PARAGRAPH, order=0, content=text)])
    parser = SimpleNamespace(parse=lambda path: parsed('original evidence'))
    docs = DocumentService(repository, vectors, tmp_path / 'uploads', lambda: parser,
                           GreedyChunker(), embedder, keywords=keywords)
    record = docs.upload('paper.pdf', BytesIO(b'paper'))
    docs.parse(record.id)
    original = docs.get(record.id)
    ids = [c.id for c in original.indexed_chunks]
    old_vectors = vectors.vectors(record.id, ids)
    target, name = {'vectors': (vectors, 'replace'), 'keywords': (keywords, 'replace'),
                    'snapshot': (repository, 'save'), 'rollback': (keywords, 'replace')}[failure]
    method = getattr(target, name)
    fired = False
    def fail_once(*args, **kwargs):
        nonlocal fired
        if failure == 'rollback':
            fired = True
            raise OSError('persistent keyword failure')
        if not fired and (failure != 'snapshot' or args[0].title == 'replacement evidence'):
            fired = True
            raise OSError('injected publication failure')
        return method(*args, **kwargs)
    setattr(target, name, fail_once)
    parser.parse = lambda path: parsed('replacement evidence')
    with pytest.raises(DocumentProcessingFailed):
        docs.parse(record.id)
    assert fired
    kept = docs.get(record.id)
    if failure == 'rollback':
        assert kept.status == 'failed' and not kept.searchable
        assert not vectors.contains(record.id) and not keywords.contains(record.id)
        return
    assert kept.status == 'indexed'
    assert kept.title == original.title
    assert kept.processing_version == original.processing_version
    assert kept.generation_id == original.generation_id
    assert repository.pending_publications() == []
    assert kept.blocks == original.blocks and kept.chunks == original.chunks
    assert 'previous version is still in use' in kept.metadata['last_error']
    vectors.ensure_ready(record.id, ids, model_name=embedder.model_name)
    keywords.ensure_ready(record.id, ids)
    assert vectors.vectors(record.id, ids) == old_vectors
    assert keywords.search(['original'], 3, [record.id])
    assert not keywords.search(['replacement'], 3, [record.id])
    docs.parse(record.id)
    assert docs.get(record.id).title == 'replacement evidence'
