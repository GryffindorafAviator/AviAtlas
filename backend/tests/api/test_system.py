"""Liveness and readiness endpoints."""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.main import app
from aviatlas.chunking.greedy_chunker import GreedyChunker
from aviatlas.services.documents import DocumentService
from aviatlas.services.resources import ResourceService
from aviatlas.services.tasks import TaskService
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
from aviatlas.storage.task_repository import SQLiteTaskRepository


@pytest.fixture
def system(tmp_path):
    repo = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    docs = DocumentService(repo, InMemoryVectorIndex(), tmp_path / 'uploads', lambda: None, GreedyChunker(),
                           SimpleNamespace(model_name='test'))
    docs.tasks = TaskService(docs, SQLiteTaskRepository(repo))
    services = Services(docs, SimpleNamespace(answerer=SimpleNamespace(model_label=lambda: None)),
                        resources=ResourceService(docs))
    app.dependency_overrides[get_services] = lambda: services
    try:
        with TestClient(app) as http:
            yield SimpleNamespace(http=http, services=services, tmp_path=tmp_path)
    finally:
        app.dependency_overrides.pop(get_services, None)


def test_ready_once_storage_and_workers_run(system):
    assert system.http.get('/api/v1/health').json() == {'status': 'ok'}
    body = system.http.get('/api/v1/ready').json()
    assert body == {'status': 'ready', 'checks': {'database': True, 'storage': True, 'processing_worker': True,
                                                  'cleanup_worker': True},
                    'answer_model': False, 'integrations': {}}


def test_not_ready_when_a_worker_stopped_or_storage_is_unwritable(system, monkeypatch):
    system.services.documents.tasks.stop()
    response = system.http.get('/api/v1/ready')
    assert response.status_code == 503 and response.json()['checks']['processing_worker'] is False
    system.services.documents.tasks.start()
    monkeypatch.setattr(system.services.documents, 'upload_dir', system.tmp_path / 'file')
    (system.tmp_path / 'file').write_text('not a directory')
    response = system.http.get('/api/v1/ready')
    assert response.status_code == 503 and response.json()['checks'] == {
        'database': True, 'storage': False, 'processing_worker': True, 'cleanup_worker': True}


def test_uploads_over_the_limit_are_refused_and_not_kept(system, monkeypatch):
    monkeypatch.setenv('AVIATLAS_MAX_UPLOAD_MB', '1')
    response = system.http.post('/api/v1/documents/upload?auto_process=false',
                                files={'file': ('big.md', b'x' * (1024 * 1024 + 1), 'text/markdown')})
    assert response.status_code == 413 and response.json() == {'detail': 'The file is larger than 1 MB.'}
    assert system.services.documents.repository.all_records() == []
    assert list((system.tmp_path / 'uploads').iterdir()) == []
