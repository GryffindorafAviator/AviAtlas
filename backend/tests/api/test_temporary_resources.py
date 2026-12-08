"""Temporary resources remain isolated until saved, and vanish after expiration."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from io import BytesIO
from threading import Event, Thread
from types import SimpleNamespace
from uuid import UUID, uuid4
import sqlite3

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aviatlas.acquisition.pdf import PublicResourceDownloader
from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.main import app
from aviatlas.chunking.structured_chunker import StructuredChunker
from aviatlas.parsing.models import Block, BlockType, DocumentMetadata, ParsedDocument
from aviatlas.parsing.router import FormatRouter
from aviatlas.retrieval.dense import DenseRetriever
from aviatlas.retrieval.hybrid import HybridRetriever
from aviatlas.retrieval.keyword import KeywordRetriever
from aviatlas.services.collections import CollectionService
from aviatlas.services.conversations import ConversationService
from aviatlas.services.corrections import CorrectionService
from aviatlas.services.documents import DocumentService
from aviatlas.services.qa import QuestionAnsweringService, SearchService
from aviatlas.services.resources import ResourceService
from aviatlas.services.scope import ScopeResolver
from aviatlas.services.tasks import TaskService
from aviatlas.storage.collection_repository import SQLiteCollectionRepository
from aviatlas.storage.conversation_repository import SQLiteConversationRepository
from aviatlas.storage.correction_repository import SQLiteCorrectionRepository
from aviatlas.storage.keyword_index import SQLiteKeywordIndex
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex
from aviatlas.storage.qa_log_repository import SQLiteQALogRepository
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
from aviatlas.storage.task_repository import SQLiteTaskRepository

URL = 'https://papers.example/article'
TEXT = 'Temporary quantum evidence belongs to an explicitly selected resource. ' * 6
HTML = f'<article><h1 id="quantum">Quantum resource</h1><p>{TEXT}</p></article>'.encode()


class Clock:
    def __init__(self):
        self.now = datetime.now(timezone.utc)
    def __call__(self):
        return self.now
    def advance(self, seconds=61):
        self.now += timedelta(seconds=seconds)


@pytest.fixture
def library(tmp_path, monkeypatch):
    clock = Clock()
    repo = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    vectors = InMemoryVectorIndex()
    network = SimpleNamespace(body=HTML, mime='text/html', calls=[])
    class Transport:
        @contextmanager
        def open(self, target, address, **kwargs):
            network.calls.append(target.url)
            with BytesIO(network.body) as stream:
                yield SimpleNamespace(status=200, getheader=lambda name: network.mime if name == 'Content-Type' else None,
                                      read1=stream.read)
    embedder = SimpleNamespace(model_name='test', encode=lambda texts: np.array([[1., 0.] for _ in texts]))
    pdf = SimpleNamespace(parse=lambda path: ParsedDocument(metadata=DocumentMetadata(page_count=1), blocks=[
        Block(id=uuid4(), type=BlockType.PARAGRAPH, order=0, content=TEXT)]))
    router = FormatRouter(lambda: pdf)
    answerer = SimpleNamespace(generate=lambda *args, **kwargs: 'Quantum evidence [1].')
    def compose():
        reopened = SQLiteDocumentRepository(repo.database_path)
        keywords = SQLiteKeywordIndex(reopened)
        corrections = SQLiteCorrectionRepository(reopened)
        collections = CollectionService(SQLiteCollectionRepository(reopened))
        logs = SQLiteQALogRepository(reopened)
        docs = DocumentService(reopened, vectors, tmp_path / 'uploads', lambda: router,
                               StructuredChunker(), embedder, keywords, corrections=corrections, clock=clock)
        tasks = TaskService(docs, SQLiteTaskRepository(reopened), clock=clock)
        resources = ResourceService(docs, PublicResourceDownloader(resolver=lambda *args: ['93.184.216.34'],
                                                                  transport=Transport()), collections)
        resolver = ScopeResolver(reopened, collections, clock=clock)
        retriever = HybridRetriever(DenseRetriever(reopened, embedder, vectors), KeywordRetriever(reopened, keywords))
        conversations = ConversationService(SQLiteConversationRepository(reopened), retriever, answerer, resolver, logs=logs)
        services = Services(docs, QuestionAnsweringService(reopened, retriever, answerer, resolver, logs),
                            collections, SearchService(retriever, resolver), conversations,
                            CorrectionService(docs, corrections), logs, tasks=tasks, resources=resources)
        monkeypatch.setattr(tasks, 'start', lambda: None)
        monkeypatch.setattr(resources, 'start', lambda: None)
        return services
    services = compose()
    app.dependency_overrides[get_services] = lambda: services
    try:
        with TestClient(app) as http:
            yield SimpleNamespace(http=http, services=services, clock=clock, network=network, repo=repo,
                                  compose=compose, answerer=answerer, router=router, vectors=vectors)
    finally:
        app.dependency_overrides.pop(get_services, None)


def acquire(s, mode='temporary', url=URL, process=True, ttl=60):
    body = {'url': url, 'mode': mode}
    if mode == 'temporary' and ttl is not None:
        body['ttl_seconds'] = ttl
    response = s.http.post('/api/v1/resources/import', json=body)
    assert response.status_code == 202, response.text
    data = response.json()
    if process:
        assert s.services.tasks.run(UUID(data['task_id']))
    return UUID(data['document_id']), UUID(data['task_id'])


def search(s, ids=None, collection=None):
    body = {'query': 'quantum', 'method': 'bm25'}
    if ids is not None:
        body['document_ids'] = [str(doc) for doc in ids]
    if collection:
        body['collection_id'] = str(collection)
    return s.http.post('/api/v1/search', json=body)


def test_default_library_collection_search_and_tasks_exclude_temporary(library):
    s = library
    permanent, _ = acquire(s, 'persistent')
    temporary, task = acquire(s)
    assert s.http.get('/api/v1/documents').json()['total'] == 1
    assert s.http.get('/api/v1/documents').json()['items'][0]['document_id'] == str(permanent)
    assert {row['document_id'] for row in search(s).json()['results']} == {str(permanent)}
    assert search(s).json()['skipped_document_ids'] == []
    explicit = search(s, [temporary]).json()
    assert {row['document_id'] for row in explicit['results']} == {str(temporary)}
    assert s.http.get('/api/v1/resources/temporary').json()['total'] == 1
    detail = s.http.get(f'/api/v1/documents/{temporary}').json()
    assert detail['resource_mode'] == 'temporary' and detail['expires_at']
    assert s.http.get(f'/api/v1/tasks/{task}').status_code == 200
    assert s.http.get('/api/v1/tasks').json()['total'] == 1
    assert s.http.get('/api/v1/tasks', params={'document_id': str(temporary)}).json()['total'] == 1
    collection = s.services.collections.create('Library')
    response = s.http.put(f'/api/v1/documents/{temporary}/collections', json={'collection_ids': [str(collection.collection_id)]})
    assert response.status_code == 400
    # Even a low-level membership inserted outside the public service cannot leak scope results.
    s.services.collections.repository.replace_memberships(temporary, [collection.collection_id])
    assert search(s, collection=collection.collection_id).json()['results'] == []


def test_expired_access_is_denied_before_physical_cleanup(library):
    s = library
    doc, task = acquire(s)
    path = s.repo.get(doc).filepath
    s.clock.advance()
    assert path.exists() and s.repo.get(doc) is not None
    for suffix in ['', '/file', '/content', '/progress', '/chunks', '/collections']:
        assert s.http.get(f'/api/v1/documents/{doc}' + suffix).status_code == 410
    assert s.http.get(f'/api/v1/tasks/{task}').status_code == 410
    assert s.http.post(f'/api/v1/tasks/{task}/retry').status_code == 410
    assert search(s, [doc]).status_code == 410
    assert s.http.post('/api/v1/ask', json={'question': 'quantum?', 'document_ids': [str(doc)]}).status_code == 410
    assert s.http.post(f'/api/v1/resources/{doc}/save', json={}).status_code == 410
    assert s.http.get('/api/v1/resources/temporary').json()['total'] == 0
    assert s.http.get('/api/v1/documents').json()['total'] == 0
    assert s.services.documents.cleanup_expired() == 1
    assert not path.exists() and s.repo.get(doc) is None
    assert not s.vectors.contains(doc) and not s.services.documents.keywords.contains(doc)
    assert s.services.tasks.repository.get(task) is None
    assert s.repo.pending_publications() == []
    assert s.services.documents.cleanup_expired() == 0
    assert s.http.get(f'/api/v1/documents/{doc}').status_code == 404


def test_temporary_answers_do_not_create_logs_or_saved_conversations(library):
    s = library
    doc, _ = acquire(s)
    result = s.http.post('/api/v1/documents/ask', json={'document_id': str(doc), 'question': 'quantum?'})
    assert result.status_code == 200 and result.json()['sources']
    assert s.services.logs.list(20, 0)[1] == 0
    result = s.http.post('/api/v1/conversations', json={'document_ids': [str(doc)]})
    assert result.status_code == 400
    assert s.services.conversations.list() == []
    permanent, _ = acquire(s, 'persistent')
    result = s.http.post('/api/v1/ask', json={'question': 'quantum?', 'document_ids': [str(permanent)],
                         'selection': {'text': TEXT, 'document_id': str(doc)}})
    assert result.status_code == 400
    assert s.services.logs.list(20, 0)[1] == 0
    assert s.http.post('/api/v1/documents/ask', json={'document_id': str(permanent), 'question': 'quantum?'}).status_code == 200
    assert s.services.logs.list(20, 0)[1] == 1


def test_answer_expiration_during_generation_discards_response_and_log(library):
    s = library
    doc, _ = acquire(s)
    def late(*args, **kwargs):
        s.clock.advance()
        return 'Should not be returned [1].'
    s.answerer.generate = late
    result = s.http.post('/api/v1/documents/ask', json={'document_id': str(doc), 'question': 'quantum?'})
    assert result.status_code == 410
    assert 'Should not be returned' not in result.text
    assert s.services.logs.list(20, 0)[1] == 0


def test_save_reuses_generation_and_blob_then_survives_expiration(library):
    s = library
    doc, _ = acquire(s)
    before = s.repo.get(doc)
    collection = s.services.collections.create('Saved')
    result = s.http.post(f'/api/v1/resources/{doc}/save', json={'collection_id': str(collection.collection_id)})
    assert result.status_code == 200, result.text
    assert result.json()['resource_mode'] == 'persistent' and result.json()['expires_at'] is None
    saved = s.repo.get(doc)
    assert saved.filepath == before.filepath and saved.generation_id == before.generation_id
    assert saved.chunks == before.chunks
    assert saved.metadata['sha256'] == before.metadata['sha256']
    s.clock.advance(86401)
    assert s.services.documents.cleanup_expired() == 0
    assert saved.filepath.exists()
    assert s.http.get('/api/v1/documents').json()['total'] == 1
    assert search(s, collection=collection.collection_id).json()['results']
    assert s.http.get('/api/v1/resources/temporary').json()['total'] == 0
    assert s.http.post('/api/v1/conversations', json={'document_ids': [str(doc)]}).status_code == 201


def test_save_conflicts_and_unknown_collection_leave_temporary_unchanged(library):
    s = library
    doc, _ = acquire(s)
    original = s.repo.get(doc).model_dump_json()
    response = s.http.post(f'/api/v1/resources/{doc}/save', json={'collection_id': str(uuid4())})
    assert response.status_code == 404
    assert s.repo.get(doc).model_dump_json() == original
    permanent, _ = acquire(s, 'persistent')
    assert s.http.post(f'/api/v1/resources/{doc}/save', json={}).status_code == 409
    assert s.repo.get(doc).model_dump_json() == original
    assert s.repo.get(permanent).resource_mode == 'persistent'


def test_save_and_collection_assignment_rollback_together(library):
    s = library
    doc, _ = acquire(s)
    collection = s.services.collections.create('Saved')
    with s.repo.connect() as connection:
        connection.execute("CREATE TRIGGER reject_membership BEFORE INSERT ON document_collections BEGIN SELECT RAISE(ABORT, 'failure'); END")
    with pytest.raises(sqlite3.IntegrityError):
        s.services.resources.save(doc, collection.collection_id)
    assert s.repo.get(doc).resource_mode == 'temporary' and s.repo.get(doc).expires_at
    assert s.services.collections.collection_ids(doc) == []


@pytest.mark.parametrize('body', [
    {'mode': 'temporary', 'ttl_seconds': 59}, {'mode': 'temporary', 'ttl_seconds': 86401},
    {'mode': 'persistent', 'ttl_seconds': 60}, {'mode': 'temporary', 'collection_id': str(uuid4())},
    {'mode': 'invalid'},
])
def test_invalid_temporary_lifecycle_is_rejected_before_network(library, body):
    result = library.http.post('/api/v1/resources/import', json={'url': URL, **body})
    assert result.status_code == 422
    assert library.network.calls == [] and library.repo.all_records() == []


def test_default_ttl_and_pdf_temporary_mode(library):
    s = library
    s.network.body, s.network.mime = b'%PDF-1.7 public evidence', 'application/pdf'
    doc, _ = acquire(s, ttl=None)
    saved = s.repo.get(doc)
    assert saved.expires_at == s.clock() + timedelta(hours=1)
    assert saved.metadata['source_format'] == 'pdf'
    assert saved.filepath.parent.name == 'temporary'
    assert search(s, [doc]).json()['results']


def test_expired_duplicate_can_be_imported_again_before_cleanup(library):
    s = library
    old, _ = acquire(s)
    s.clock.advance()
    new, _ = acquire(s)
    assert new != old
    assert s.services.documents.cleanup_expired() == 1
    assert s.repo.get(old) is None and s.repo.get(new).filepath.exists()


def test_expiration_cleanup_failure_is_retried_without_serving_data(library, monkeypatch):
    s = library
    doc, _ = acquire(s)
    s.clock.advance()
    delete = s.vectors.delete
    monkeypatch.setattr(s.vectors, 'delete', lambda *args: (_ for _ in ()).throw(OSError('temporarily unavailable')))
    assert s.services.documents.cleanup_expired() == 0
    assert s.repo.get(doc).status == 'deleting'
    assert s.http.get(f'/api/v1/documents/{doc}/file').status_code == 410
    monkeypatch.setattr(s.vectors, 'delete', delete)
    assert s.services.documents.cleanup_expired() == 1
    assert s.repo.get(doc) is None


def test_restart_purges_expired_publication_before_replay(library, monkeypatch):
    s = library
    doc, task = acquire(s, process=False)
    path = s.repo.get(doc).filepath
    stage = s.services.documents.repository.stage_publication
    class Interrupted(BaseException):
        pass
    def interrupt(*args):
        stage(*args)
        raise Interrupted()
    monkeypatch.setattr(s.services.documents.repository, 'stage_publication', interrupt)
    with pytest.raises(Interrupted):
        s.services.tasks.run(task)
    assert s.repo.pending_publications()
    s.clock.advance()
    restarted = s.compose()
    restarted.documents.recover_interrupted()
    assert s.repo.get(doc) is None and not path.exists()
    assert s.repo.pending_publications() == []
    assert restarted.tasks.repository.get(task) is None
    assert not s.vectors.contains(doc)


def test_restart_resumes_active_temporary_task_without_resetting_ttl(library):
    s = library
    doc, task = acquire(s, process=False)
    deadline = s.repo.get(doc).expires_at
    restarted = s.compose()
    restarted.documents.recover_interrupted()
    assert restarted.tasks.run(task)
    assert s.repo.get(doc).expires_at == deadline
    assert s.repo.get(doc).resource_mode == 'temporary'


def test_cleanup_skips_active_parser_then_worker_removes_expired_result(library, monkeypatch):
    s = library
    doc, task = acquire(s, process=False)
    path = s.repo.get(doc).filepath
    entered, release = Event(), Event()
    parse = s.router.parse_with_metadata
    errors = []
    def waiting(*args):
        entered.set()
        assert release.wait(5)
        return parse(*args)
    monkeypatch.setattr(s.router, 'parse_with_metadata', waiting)
    def execute():
        try:
            s.services.tasks.run(task)
        except Exception as error:
            errors.append(error)
    thread = Thread(target=execute)
    thread.start()
    try:
        assert entered.wait(5)
        s.clock.advance()
        assert s.services.documents.cleanup_expired() == 0
        assert s.http.get(f'/api/v1/documents/{doc}/file').status_code == 410
    finally:
        release.set()
        thread.join(5)
    assert not thread.is_alive() and not errors
    assert s.repo.get(doc) is None and not path.exists()
    assert s.repo.pending_publications() == []


def test_background_maintenance_removes_expired_resources(library, monkeypatch):
    s = library
    doc, _ = acquire(s)
    s.clock.advance()
    removed = Event()
    delete = s.services.documents.repository.delete
    def observe(document_id):
        delete(document_id)
        if document_id == doc:
            removed.set()
    monkeypatch.setattr(s.services.documents.repository, 'delete', observe)
    ResourceService.start(s.services.resources)
    try:
        assert removed.wait(5)
    finally:
        s.services.resources.stop()
    assert s.repo.get(doc) is None


def test_cleanup_removes_corrections_reading_progress_and_task_history(library):
    s = library
    doc, task = acquire(s)
    chunks = s.http.get(f'/api/v1/documents/{doc}/chunks').json()['chunks']
    response = s.http.patch(f'/api/v1/documents/{doc}/chunks/{chunks[0]["chunk_id"]}', json={'text': 'User correction'})
    assert response.status_code == 200
    assert s.http.put(f'/api/v1/documents/{doc}/progress', json={'page_number': 1, 'position': .7}).status_code == 200
    assert s.repo.get(doc).metadata['reading_progress']['position'] == .7
    with s.repo.connect() as connection:
        assert connection.execute('SELECT COUNT(*) FROM chunk_corrections').fetchone()[0] == 1
    s.clock.advance()
    assert s.services.documents.cleanup_expired() == 1
    with s.repo.connect() as connection:
        for table in ['documents', 'chunk_corrections', 'processing_tasks', 'document_publications',
                      'keyword_chunks', 'keyword_postings', 'keyword_manifest']:
            assert connection.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] == 0
    assert s.services.logs.list(20, 0)[1] == 0
    assert s.services.conversations.list() == []


def test_cleanup_stale_scan_does_not_delete_a_saved_resource(library, monkeypatch):
    s = library
    doc, _ = acquire(s)
    old = s.repo.get(doc)
    assert s.http.post(f'/api/v1/resources/{doc}/save', json={}).status_code == 200
    s.clock.advance()
    monkeypatch.setattr(s.services.documents.repository, 'all_records', lambda: [old])
    assert s.services.documents.cleanup_expired() == 0
    assert s.repo.get(doc).resource_mode == 'persistent' and old.filepath.exists()


def test_scope_remembers_ephemeral_policy_if_deleted_after_resolution(library, monkeypatch):
    s = library
    doc, _ = acquire(s)
    resolver = s.services.qa.resolver
    resolve = resolver.resolve
    def delete_after_resolve(request):
        resolved = resolve(request)
        s.services.documents.delete(doc)
        return resolved
    monkeypatch.setattr(resolver, 'resolve', delete_after_resolve)
    result = s.http.post('/api/v1/documents/ask', json={'document_id': str(doc), 'question': 'Temporary question?'})
    assert result.status_code != 200
    assert s.services.logs.list(20, 0)[1] == 0


def test_missing_selected_document_cannot_be_copied_into_persistent_logs(library):
    s = library
    permanent, _ = acquire(s, 'persistent')
    response = s.http.post('/api/v1/ask', json={'question': 'question', 'document_ids': [str(permanent)],
                          'selection': {'text': 'Stale temporary text', 'document_id': str(uuid4())}})
    assert response.status_code == 404
    assert s.services.logs.list(20, 0)[1] == 0


def test_persisted_temporary_records_require_explicit_aware_expiration():
    from pydantic import ValidationError
    from aviatlas.storage.document_registry import DocumentRecord
    for expires_at in [None, datetime(2026, 12, 8)]:
        with pytest.raises(ValidationError):
            DocumentRecord(id=uuid4(), filename='resource.pdf', resource_mode='temporary', expires_at=expires_at)
    legacy = DocumentRecord(id=uuid4(), filename='legacy.pdf')
    assert legacy.resource_mode == 'persistent' and legacy.expires_at is None


def test_save_retry_is_idempotent_and_does_not_reset_metadata_or_index(library):
    s = library
    doc, _ = acquire(s)
    collection = s.services.collections.create('Saved')
    body = {'collection_id': str(collection.collection_id)}
    first = s.http.post(f'/api/v1/resources/{doc}/save', json=body)
    assert first.status_code == 200
    saved = s.repo.get(doc).model_dump_json()
    s.clock.advance()
    retry = s.http.post(f'/api/v1/resources/{doc}/save', json=body)
    assert retry.status_code == 200
    assert s.repo.get(doc).model_dump_json() == saved
    assert s.http.post(f'/api/v1/resources/{doc}/save', json={}).status_code == 409
    assert s.repo.get(doc).model_dump_json() == saved
