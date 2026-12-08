"""Durable tasks, bounded attempts, restart reconciliation and API contracts."""
from datetime import datetime, timedelta, timezone
from io import BytesIO
from threading import Event, Thread
from types import SimpleNamespace
from uuid import uuid4

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.main import app
from aviatlas.chunking.greedy_chunker import GreedyChunker
from aviatlas.parsing.models import Block, BlockType, DocumentMetadata, ParsedDocument
from aviatlas.services.documents import DocumentService
from aviatlas.services.errors import DocumentBusy
from aviatlas.services.tasks import TaskService
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
from aviatlas.storage.task_repository import SQLiteTaskRepository


class Clock:
    def __init__(self):
        self.now = datetime(2026, 12, 7, tzinfo=timezone.utc)
    def __call__(self):
        return self.now
    def advance(self, seconds=10):
        self.now += timedelta(seconds=seconds)


@pytest.fixture
def setup(tmp_path):
    clock = Clock()
    repo = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    vectors = InMemoryVectorIndex()
    parser = SimpleNamespace(calls=0, fail=False)
    def parse(path):
        parser.calls += 1
        if parser.fail:
            raise ValueError('secret provider details must not enter task error')
        return ParsedDocument(metadata=DocumentMetadata(page_count=1), blocks=[
            Block(id=uuid4(), type=BlockType.PARAGRAPH, order=0, content='evidence')])
    parser.parse = parse
    embedder = SimpleNamespace(model_name='test', encode=lambda texts: np.array([[1., 0.] for _ in texts]))
    def reopen():
        reopened = SQLiteDocumentRepository(repo.database_path)
        docs = DocumentService(reopened, vectors, tmp_path / 'uploads', lambda: parser, GreedyChunker(), embedder)
        tasks = TaskService(docs, SQLiteTaskRepository(reopened), clock=clock)
        return docs, tasks
    docs, tasks = reopen()
    record = docs.upload('paper.pdf', BytesIO(b'evidence'))
    return SimpleNamespace(docs=docs, tasks=tasks, record=record, clock=clock,
                           parser=parser, reopen=reopen, repo=repo)


def test_enqueue_is_durable_and_duplicate_execution_is_idempotent(setup):
    s = setup
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    assert task.status == 'queued' and task.attempts == 0
    assert SQLiteTaskRepository(SQLiteDocumentRepository(s.repo.database_path)).get(task.task_id) == task
    with pytest.raises(DocumentBusy):
        s.docs.enqueue(s.record.id)
    s.docs.process_queued(s.record.id)
    done = s.tasks.get(task.task_id)
    assert done.status == 'succeeded' and done.attempts == 1 and done.finished_at
    assert s.docs.get(s.record.id).generation_id == task.generation_id
    assert not s.tasks.run(task.task_id)
    assert s.parser.calls == 1


def test_automatic_attempts_have_backoff_and_manual_retry_keeps_history(setup):
    s = setup
    s.parser.fail = True
    s.docs.enqueue(s.record.id)
    task_id = s.tasks.latest(s.record.id).task_id
    for attempt in range(1, 4):
        assert s.tasks.run(task_id)
        task = s.tasks.get(task_id)
        assert task.attempts == attempt
        assert 'secret' not in task.last_error
        if attempt < 3:
            assert task.status == 'queued'
            assert task.available_at == s.clock() + timedelta(seconds=2 * 2 ** (attempt - 1))
            assert not s.tasks.run(task_id)
            s.clock.advance()
    assert task.status == 'failed'
    assert s.docs.get(s.record.id).status == 'failed'
    assert not s.tasks.run(task_id)
    retry = s.tasks.retry(task_id)
    assert retry.retry_of == task_id and retry.task_id != task_id
    assert retry.attempts == 0 and retry.generation_id != task.generation_id
    assert s.tasks.get(task_id).status == 'failed'
    s.parser.fail = False
    s.tasks.run(retry.task_id)
    assert s.tasks.get(retry.task_id).status == 'succeeded'
    with pytest.raises(DocumentBusy):
        s.tasks.retry(task_id)


def claim(tasks, task, clock):
    task.status, task.attempts, task.started_at = 'running', task.attempts + 1, clock()
    assert tasks.repository.transition(task, expected='queued', attempts=task.attempts - 1)


def test_restart_requeues_interrupted_work_and_preserves_attempt_budget(setup):
    s = setup
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    claim(s.tasks, task, s.clock)
    saved = s.docs.get(s.record.id)
    saved.set_status('parsing')
    s.repo.save(saved)
    docs, tasks = s.reopen()
    docs.recover_interrupted()
    restored = tasks.get(task.task_id)
    assert restored.status == 'queued' and restored.attempts == 1
    assert docs.get(s.record.id).status == 'queued'
    tasks.run(restored.task_id)
    assert tasks.get(task.task_id).status == 'succeeded'
    assert tasks.get(task.task_id).attempts == 2


def test_restart_resumes_queued_work_and_fails_exhausted_or_missing_source(setup):
    s = setup
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    docs, tasks = s.reopen()
    docs.recover_interrupted()
    assert tasks.get(task.task_id).status == 'queued'
    for attempt in range(task.max_attempts):
        claim(tasks, task, s.clock)
        if attempt + 1 < task.max_attempts:
            task.status = 'queued'
            assert tasks.repository.transition(task, expected='running', attempts=task.attempts)
    docs.recover_interrupted()
    assert tasks.get(task.task_id).status == 'failed'
    retry = tasks.retry(task.task_id)
    s.record.filepath.unlink()
    docs.recover_interrupted()
    assert tasks.get(retry.task_id).status == 'failed'
    assert docs.get(s.record.id).status == 'failed'


def test_restart_after_success_does_not_generate_twice(setup):
    s = setup
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    claim(s.tasks, task, s.clock)
    s.docs._parse(s.record.id, generation_id=task.generation_id)
    docs, tasks = s.reopen()
    docs.recover_interrupted()
    assert tasks.get(task.task_id).status == 'succeeded'
    assert not tasks.run(task.task_id)
    assert s.parser.calls == 1
    assert docs.get(s.record.id).processing_version == 1


def test_restart_replays_publication_before_task_reconciliation(setup, monkeypatch):
    s = setup
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    stage = s.repo.stage_publication
    class Interrupted(BaseException):
        pass
    # DocumentService uses its reopened repository, not the fixture's initial handle.
    def stop(*args):
        stage(*args)
        raise Interrupted()
    monkeypatch.setattr(s.docs.repository, 'stage_publication', stop)
    with pytest.raises(Interrupted):
        s.tasks.run(task.task_id)
    docs, tasks = s.reopen()
    docs.recover_interrupted()
    assert tasks.get(task.task_id).status == 'succeeded'
    assert s.parser.calls == 1
    assert docs.get(s.record.id).generation_id == task.generation_id
    assert docs.repository.pending_publications() == []


def test_reprocess_exhaustion_keeps_old_serving_version(setup):
    s = setup
    s.docs.parse(s.record.id)
    original = s.docs.get(s.record.id)
    s.parser.fail = True
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    for _ in range(task.max_attempts):
        s.tasks.run(task.task_id)
        s.clock.advance()
    kept = s.docs.get(s.record.id)
    assert s.tasks.get(task.task_id).status == 'failed'
    assert kept.searchable and kept.generation_id == original.generation_id
    assert kept.processing_version == original.processing_version


def test_concurrent_claims_run_parser_once(setup):
    s = setup
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    entered, release = Event(), Event()
    parse = s.parser.parse
    def waiting(path):
        entered.set()
        assert release.wait(5)
        return parse(path)
    s.parser.parse = waiting
    thread = Thread(target=s.tasks.run, args=(task.task_id,))
    thread.start()
    try:
        assert entered.wait(5)
        assert not s.tasks.run(task.task_id)
        with pytest.raises(DocumentBusy):
            s.docs.delete(s.record.id)
    finally:
        release.set()
        thread.join(5)
    assert not thread.is_alive()
    assert s.parser.calls == 1
    assert s.tasks.get(task.task_id).attempts == 1


def test_worker_lifecycle_processes_durable_work(setup):
    s = setup
    succeeded = Event()
    transition = s.tasks.repository.transition
    def observe(task, **kwargs):
        result = transition(task, **kwargs)
        if task.status == 'succeeded':
            succeeded.set()
        return result
    s.tasks.repository.transition = observe
    s.docs.enqueue(s.record.id)
    s.tasks.start()
    s.tasks.start()
    try:
        assert succeeded.wait(5)
    finally:
        s.tasks.stop()
    assert s.tasks._thread is None
    assert s.tasks.latest(s.record.id).status == 'succeeded'


def test_task_api_and_document_response_contracts(setup, monkeypatch):
    s = setup
    # Explicit execution makes HTTP assertions independent of thread scheduling.
    monkeypatch.setattr(s.tasks, 'start', lambda: None)
    services = Services(s.docs, SimpleNamespace(), tasks=s.tasks)
    app.dependency_overrides[get_services] = lambda: services
    try:
        with TestClient(app) as http:
            route = f'/api/v1/documents/{s.record.id}'
            response = http.post(route + '/process')
            assert response.status_code == 202
            task_id = response.json()['task_id']
            assert task_id
            assert http.post(route + '/process').status_code == 409
            assert http.get(f'/api/v1/tasks/{task_id}').json()['attempts'] == 0
            listing = http.get('/api/v1/tasks', params={'document_id': str(s.record.id), 'status': 'queued'}).json()
            assert listing['total'] == 1 and listing['items'][0]['task_id'] == task_id
            assert http.post(f'/api/v1/tasks/{task_id}/retry').status_code == 409
            s.parser.fail = True
            for _ in range(3):
                s.tasks.run(s.tasks.latest(s.record.id).task_id)
                s.clock.advance()
            retry = http.post(f'/api/v1/tasks/{task_id}/retry')
            assert retry.status_code == 202 and retry.json()['retry_of'] == task_id
            assert http.get('/api/v1/tasks', params={'limit': 1, 'offset': 1}).json()['total'] == 2
            assert http.get('/api/v1/tasks', params={'status': 'invalid'}).status_code == 422
            assert http.get('/api/v1/tasks', params={'limit': 0}).status_code == 422
            assert http.get(f'/api/v1/tasks/{uuid4()}').status_code == 404
            assert http.post(f'/api/v1/tasks/{uuid4()}/retry').status_code == 404
            assert http.get('/api/v1/tasks/not-uuid').status_code == 422
            assert http.delete(route).status_code == 204
            assert http.get(f'/api/v1/tasks/{task_id}').status_code == 404
            assert http.get('/api/v1/tasks').json()['total'] == 0
            upload = http.post('/api/v1/documents/upload', files={'file': ('next.pdf', b'next')})
            assert upload.status_code == 200 and upload.json()['task_id']
    finally:
        app.dependency_overrides.pop(get_services, None)


def test_finalization_failure_is_reconciled_without_reprocessing(setup, monkeypatch):
    s = setup
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    transition = s.tasks.repository.transition
    def unavailable(task, **kwargs):
        if task.status == 'succeeded':
            raise OSError('completion record temporarily unavailable')
        return transition(task, **kwargs)
    monkeypatch.setattr(s.tasks.repository, 'transition', unavailable)
    with pytest.raises(OSError):
        s.tasks.run(task.task_id)
    assert s.tasks.get(task.task_id).status == 'running'
    monkeypatch.setattr(s.tasks.repository, 'transition', transition)
    s.tasks._reconcile_running()
    assert s.tasks.get(task.task_id).status == 'succeeded'
    assert s.parser.calls == 1


def test_enqueue_and_document_queue_state_commit_atomically(setup, monkeypatch):
    s = setup
    def fail(connection, record):
        raise OSError('injected document write failure')
    monkeypatch.setattr(s.tasks.repository, '_save_document', fail)
    with pytest.raises(OSError):
        s.docs.enqueue(s.record.id)
    assert s.tasks.repository.list()[1] == 0
    assert s.docs.get(s.record.id).status == 'uploaded'


def test_worker_does_not_reclaim_an_active_executor(setup):
    s = setup
    entered, release = Event(), Event()
    parse = s.parser.parse
    def waiting(path):
        entered.set()
        assert release.wait(5)
        return parse(path)
    s.parser.parse = waiting
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    thread = Thread(target=s.tasks.run, args=(task.task_id,))
    thread.start()
    try:
        assert entered.wait(5)
        s.tasks._reconcile_running()
        assert s.tasks.get(task.task_id).status == 'running'
        assert s.tasks.get(task.task_id).attempts == 1
    finally:
        release.set()
        thread.join(5)
    assert not thread.is_alive()
    assert s.parser.calls == 1


def test_api_lifespan_starts_and_stops_dispatcher(setup):
    from threading import current_thread
    s = setup
    finished = Event()
    parse = s.parser.parse
    transition = s.tasks.repository.transition
    executor_names = []
    def observe_parse(path):
        executor_names.append(current_thread().name)
        return parse(path)
    def observe_completion(task, **kwargs):
        result = transition(task, **kwargs)
        if task.status == 'succeeded':
            finished.set()
        return result
    s.parser.parse = observe_parse
    s.tasks.repository.transition = observe_completion
    app.dependency_overrides[get_services] = lambda: Services(s.docs, SimpleNamespace(), tasks=s.tasks)
    try:
        with TestClient(app) as http:
            response = http.post('/api/v1/documents/upload', files={'file': ('new.pdf', b'new evidence')})
            assert response.status_code == 200
            assert finished.wait(5)
            task_id = response.json()['task_id']
            task = http.get(f'/api/v1/tasks/{task_id}').json()
            assert task['status'] == 'succeeded' and task['attempts'] == 1
            document = http.get('/api/v1/documents/' + response.json()['document_id']).json()
            assert document['task_id'] == task_id
            assert document['generation_id'] == task['generation_id']
        assert s.tasks._thread is None
        assert executor_names == ['aviatlas-processing']
    finally:
        app.dependency_overrides.pop(get_services, None)
        s.tasks.stop()


def test_missing_source_is_not_automatically_retried(setup):
    s = setup
    s.docs.enqueue(s.record.id)
    task = s.tasks.latest(s.record.id)
    s.record.filepath.unlink()
    assert s.tasks.run(task.task_id)
    failed = s.tasks.get(task.task_id)
    assert failed.status == 'failed' and failed.attempts == 1
    assert s.parser.calls == 0
    assert not s.tasks.run(task.task_id)
