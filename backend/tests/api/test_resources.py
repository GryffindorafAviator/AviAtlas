"""URL imports use real document storage/tasks and a deterministic network adapter."""
from contextlib import contextmanager
from hashlib import sha256
from io import BytesIO
from types import SimpleNamespace
from uuid import UUID, uuid4

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aviatlas.acquisition.pdf import DownloadPolicy, PublicPDFDownloader
from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.main import app
from aviatlas.chunking.greedy_chunker import GreedyChunker
from aviatlas.parsing.models import Block, BlockType, DocumentMetadata, ParsedDocument
from aviatlas.retrieval.dense import DenseRetriever
from aviatlas.services.collections import CollectionService
from aviatlas.services.documents import DocumentService
from aviatlas.services.qa import QuestionAnsweringService
from aviatlas.services.resources import ResourceService
from aviatlas.services.tasks import TaskService
from aviatlas.storage.collection_repository import SQLiteCollectionRepository
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
from aviatlas.storage.task_repository import SQLiteTaskRepository

PDF = b'%PDF-1.7\npublic evidence'
URL = 'https://papers.example/paper.pdf'


class Transport:
    def __init__(self):
        self.calls, self.responses = [], []
    @contextmanager
    def open(self, target, address, **kwargs):
        self.calls.append(target.url)
        status, headers, body = self.responses.pop(0) if self.responses else (200, {'Content-Type': 'application/pdf'}, PDF)
        stream = BytesIO(body)
        try:
            yield SimpleNamespace(status=status, getheader=headers.get, read1=stream.read)
        finally:
            stream.close()


@pytest.fixture
def library(tmp_path, monkeypatch):
    repo = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    collections = CollectionService(SQLiteCollectionRepository(repo))
    vectors = InMemoryVectorIndex()
    parser = SimpleNamespace(parse=lambda path: ParsedDocument(metadata=DocumentMetadata(page_count=1), blocks=[
        Block(id=uuid4(), type=BlockType.PARAGRAPH, order=0, content='public evidence')]))
    embedder = SimpleNamespace(model_name='test', encode=lambda texts: np.array([[1., 0.] for _ in texts]))
    docs = DocumentService(repo, vectors, tmp_path / 'uploads', lambda: parser, GreedyChunker(), embedder)
    tasks = TaskService(docs, SQLiteTaskRepository(repo), max_attempts=1)
    monkeypatch.setattr(tasks, 'start', lambda: None)
    transport = Transport()
    downloader = PublicPDFDownloader(DownloadPolicy(max_bytes=100), resolver=lambda *args: ['93.184.216.34'],
                                     transport=transport)
    resources = ResourceService(docs, downloader, collections)
    qa = QuestionAnsweringService(repo, DenseRetriever(repo, embedder, vectors),
                                  SimpleNamespace(generate=lambda *args, **kwargs: 'Public evidence [1].'))
    services = Services(docs, qa, collections=collections, tasks=tasks, resources=resources)
    app.dependency_overrides[get_services] = lambda: services
    try:
        with TestClient(app) as http:
            yield SimpleNamespace(http=http, docs=docs, tasks=tasks, resources=resources,
                                  transport=transport, repo=repo, collections=collections)
    finally:
        app.dependency_overrides.pop(get_services, None)


def test_import_preserves_provenance_and_queries_through_existing_pipeline(library):
    s = library
    collection = s.collections.create('Papers')
    response = s.http.post('/api/v1/resources/import', json={'url': URL + '#page=1',
                                                           'collection_id': str(collection.collection_id)})
    assert response.status_code == 202, response.text
    body = response.json()
    assert body['status'] == 'queued' and body['task_id']
    doc_id, task_id = UUID(body['document_id']), UUID(body['task_id'])
    before = s.http.get(f'/api/v1/documents/{doc_id}').json()
    assert before['source_url'] == before['resolved_url'] == URL
    assert before['acquired_at'] and before['sha256'] == sha256(PDF).hexdigest()
    assert before['collection_ids'] == [str(collection.collection_id)]
    assert s.http.get(f'/api/v1/documents/{doc_id}/file').content == PDF
    s.tasks.run(task_id)
    after = s.http.get(f'/api/v1/documents/{doc_id}').json()
    assert after['status'] == 'indexed' and after['source_url'] == URL
    persisted = SQLiteDocumentRepository(s.repo.database_path).get(doc_id)
    assert persisted.metadata['source_url'] == URL and persisted.metadata['source_type'] == 'url'
    assert s.tasks.get(task_id).status == 'succeeded'
    result = s.http.post('/api/v1/documents/ask', json={'document_id': str(doc_id), 'question': 'What is the evidence?'})
    assert result.status_code == 200, result.text
    assert result.json()['sources'][0]['content'] == 'public evidence'


def test_duplicate_url_and_content_do_not_create_extra_documents_or_tasks(library):
    s = library
    assert s.http.post('/api/v1/resources/import', json={'url': URL}).status_code == 202
    assert s.http.post('/api/v1/resources/import', json={'url': URL}).status_code == 409
    assert s.transport.calls == [URL]
    assert s.http.post('/api/v1/resources/import', json={'url': 'https://other.example/copy.pdf'}).status_code == 409
    assert len(s.repo.all_records()) == 1
    assert s.tasks.repository.list()[1] == 1
    assert len(list(s.docs.upload_dir.iterdir())) == 1


def test_redirect_alias_is_preserved_and_deduplicated(library):
    s = library
    final = 'https://cdn.example/download'
    s.transport.responses = [(302, {'Location': final}, b''), (200, {}, PDF)]
    response = s.http.post('/api/v1/resources/import', json={'url': URL})
    assert response.status_code == 202
    detail = s.http.get('/api/v1/documents/' + response.json()['document_id']).json()
    assert detail['source_url'] == URL and detail['resolved_url'] == final
    assert detail['filename'] == 'download.pdf'
    assert s.http.post('/api/v1/resources/import', json={'url': final}).status_code == 409
    assert len(s.transport.calls) == 2


@pytest.mark.parametrize('body,status', [
    ({'url': 'file:///secret'}, 400), ({'url': 'http://127.0.0.1/secret'}, 400),
    ({'url': 'http://169.254.169.254/latest/meta-data'}, 400),
    ({'url': URL, 'mode': 'unsupported'}, 422), ({'url': ''}, 422),
    ({'url': URL, 'collection_id': 'bad'}, 422),
])
def test_bad_imports_do_not_create_artifacts(library, body, status):
    assert library.http.post('/api/v1/resources/import', json=body).status_code == status
    assert library.repo.all_records() == []
    assert library.tasks.repository.list()[1] == 0
    assert library.transport.calls == []


@pytest.mark.parametrize('remote,status', [
    ((200, {}, b'<html>not a PDF</html>'), 400),
    ((200, {'Content-Length': '1000'}, PDF), 413),
    ((403, {}, b'access restricted'), 502),
    ((200, {}, PDF * 10), 413),
])
def test_download_failures_leave_no_library_artifacts(library, remote, status):
    library.transport.responses = [remote]
    assert library.http.post('/api/v1/resources/import', json={'url': URL}).status_code == status
    assert library.repo.all_records() == []
    assert library.tasks.repository.list()[1] == 0
    assert not library.docs.upload_dir.exists()


def test_unknown_collection_is_rejected_before_network(library):
    response = library.http.post('/api/v1/resources/import', json={'url': URL, 'collection_id': str(uuid4())})
    assert response.status_code == 404
    assert library.transport.calls == [] and library.repo.all_records() == []


def test_failed_queue_keeps_authoritative_source_for_manual_recovery(library, monkeypatch):
    def unavailable(*args):
        raise OSError('queue unavailable')
    monkeypatch.setattr(library.docs, 'enqueue', unavailable)
    with pytest.raises(OSError):
        library.resources.import_pdf(URL)
    [record] = library.repo.all_records()
    assert record.status == 'uploaded' and record.filepath.read_bytes() == PDF
    assert record.metadata['source_url'] == URL
    assert library.tasks.repository.list()[1] == 0


def test_concurrent_imports_keep_one_document_and_one_task(library, monkeypatch):
    from threading import Barrier, Thread
    from aviatlas.services.errors import DuplicateDocument
    barrier = Barrier(2)
    successes, failures = [], []
    @contextmanager
    def simultaneous_download(*args, **kwargs):
        barrier.wait(timeout=5)
        stream = BytesIO(PDF)
        try:
            yield SimpleNamespace(status=200, getheader=lambda _: None, read1=stream.read)
        finally:
            stream.close()
    monkeypatch.setattr(library.transport, 'open', simultaneous_download)
    def acquire():
        try:
            successes.append(library.resources.import_pdf(URL))
        except Exception as error:
            failures.append(error)
    threads = [Thread(target=acquire) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(6)
    assert not any(thread.is_alive() for thread in threads)
    assert len(successes) == len(failures) == 1
    assert isinstance(failures[0], DuplicateDocument)
    assert len(library.repo.all_records()) == library.tasks.repository.list()[1] == 1
    assert len(list(library.docs.upload_dir.iterdir())) == 1
