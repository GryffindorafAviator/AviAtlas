"""Single-process durable processing dispatcher; no model orchestration involved."""
import logging
from datetime import timedelta
from threading import Event, Lock, Thread
from uuid import UUID

from aviatlas.services.errors import (
    ResourceExpired, DocumentBusy, DocumentNotFound, DocumentProcessingFailed, InvalidInput, TaskNotFound,
)
from aviatlas.storage.task_repository import ProcessingTask, SQLiteTaskRepository, now_utc

logger = logging.getLogger(__name__)


class TaskService:
    def __init__(self, documents, repository: SQLiteTaskRepository, *, max_attempts=3,
                 retry_delay=2.0, clock=now_utc):
        if not 1 <= max_attempts <= 10 or retry_delay < 0:
            raise ValueError('Invalid processing retry policy.')
        self.documents, self.repository = documents, repository
        self.max_attempts, self.retry_delay, self.clock = max_attempts, retry_delay, clock
        self._stop, self._wake, self._lifecycle = Event(), Event(), Lock()
        self._thread = None
        documents.tasks = self

    def get(self, task_id: UUID) -> ProcessingTask:
        task = self.repository.get(task_id)
        if task is None:
            raise TaskNotFound('Processing task not found.')
        record = self.documents.repository.get(task.document_id)
        if record is not None and record.is_expired(self.documents.clock()):
            raise ResourceExpired('Temporary resource has expired.')
        return task

    def latest(self, document_id: UUID) -> ProcessingTask | None:
        tasks, _ = self.repository.list(1, document_id=document_id)
        return tasks[0] if tasks else None

    def enqueue(self, document_id: UUID, *, retry_only=False, retry_of=None):
        lock = self.documents._lock_for(document_id)
        if not lock.acquire(blocking=False):
            raise DocumentBusy('Document is being processed. Please wait.')
        try:
            record = self.documents.get(document_id)
            if record.status in {'queued', 'parsing', 'indexing', 'deleting'}:
                raise DocumentBusy('Document is already queued, processing, or deleting.')
            if retry_only and record.status != 'failed':
                raise InvalidInput('Only failed documents can be retried.')
            if retry_only and retry_of is None:
                latest = self.latest(document_id)
                if latest is not None and latest.status == 'failed':
                    retry_of = latest.task_id
            if retry_of is not None:
                previous = self.get(retry_of)
                latest = self.latest(document_id)
                if previous.status != 'failed' or latest.task_id != retry_of:
                    raise DocumentBusy('Only the latest failed task can be retried.')
            if not record.filepath or not record.filepath.is_file():
                raise DocumentNotFound('Uploaded file is missing from disk. Upload it again.')
            now = self.clock()
            task = ProcessingTask(document_id=document_id, max_attempts=self.max_attempts,
                                  created_at=now, updated_at=now, available_at=now, retry_of=retry_of)
            record.set_status('queued')
            record.metadata['processing_task_id'] = str(task.task_id)
            record.metadata.pop('last_error', None)
            self.repository.create(task, record)
            self._wake.set()
            return record
        finally:
            lock.release()

    def retry(self, task_id: UUID) -> ProcessingTask:
        task = self.get(task_id)
        record = self.enqueue(task.document_id, retry_of=task_id)
        return self.get(UUID(record.metadata['processing_task_id']))

    def run_document(self, document_id: UUID) -> bool:
        task = self.latest(document_id)
        return self.run(task.task_id) if task else False

    def run(self, task_id: UUID) -> bool:
        task = self.repository.get(task_id)
        if task is None:
            return False
        lock = self.documents._lock_for(task.document_id)
        if not lock.acquire(blocking=False):
            return False
        try:
            task = self.repository.get(task_id)
            now = self.clock()
            if task is None or task.status != 'queued' or task.available_at > now:
                return False
            record = self.documents.repository.get(task.document_id)
            if record is None:
                return False
            if record.is_expired(self.documents.clock()):
                self.documents.delete(record.id, expired_only=True)
                return False
            attempts = task.attempts
            task.status, task.attempts = 'running', attempts + 1
            task.started_at, task.updated_at = now, now
            if not self.repository.transition(task, expected='queued', attempts=attempts):
                return False
            try:
                self.documents._parse(task.document_id, generation_id=task.generation_id)
            except (DocumentNotFound, DocumentProcessingFailed):
                self._fail(task, 'Document processing failed. See document status and retry if needed.',
                           retryable=self._source_exists(task.document_id))
            except Exception:
                # Database/index errors remain retryable, without persisting provider details.
                logger.exception('Processing task failed: %s', task.task_id)
                self._fail(task, 'Processing interrupted by a system error. Please retry.', retryable=True)
            else:
                task.status, task.finished_at, task.updated_at = 'succeeded', self.clock(), self.clock()
                task.last_error = None
                self.repository.transition(task, expected='running', attempts=task.attempts)
            return True
        finally:
            lock.release()

    def _source_exists(self, document_id):
        record = self.documents.repository.get(document_id)
        return bool(record and record.filepath and record.filepath.is_file())

    def _fail(self, task, error, *, retryable):
        expired = self.documents.repository.get(task.document_id)
        if expired is not None and expired.is_expired(self.documents.clock()):
            self.documents.delete(task.document_id, expired_only=True)
            return
        now = self.clock()
        task.last_error, task.updated_at = error, now
        record = self.documents.get(task.document_id)
        if retryable and task.attempts < task.max_attempts:
            task.status = 'queued'
            task.available_at = now + timedelta(seconds=self.retry_delay * 2 ** (task.attempts - 1))
            record.set_status('queued')
        else:
            task.status, task.finished_at = 'failed', now
            # Reprocessing failure may retain a perfectly good serving version.
            ready = record.searchable and self.documents._indexes_ready(record)
            record.set_status('indexed' if ready else 'failed')
        record.update_metadata(last_error=error)
        self.repository.transition(task, expected='running', attempts=task.attempts, record=record)

    def _recover_task(self, task) -> bool:
        record = self.documents.repository.get(task.document_id)
        if record is None or record.is_expired(self.documents.clock()):
            return False
        now = self.clock()
        expected = task.status
        if record.generation_id == task.generation_id and record.status == 'indexed':
            task.status, task.finished_at, task.last_error = 'succeeded', now, None
        elif task.attempts >= task.max_attempts or not self._source_exists(task.document_id):
            task.status, task.finished_at = 'failed', now
            task.last_error = 'Processing was interrupted; automatic attempts exhausted or source file missing.'
            ready = record.searchable and self.documents._indexes_ready(record)
            record.set_status('indexed' if ready else 'failed')
            record.update_metadata(last_error=task.last_error)
        else:
            if expected == 'running':
                task.last_error = 'Processing was interrupted before task completion was recorded.'
                task.available_at = now
            task.status = 'queued'
            record.set_status('queued')
        task.updated_at = now
        self.repository.transition(task, expected=expected, attempts=task.attempts, record=record)
        return task.status == 'queued'

    def recover(self) -> set[UUID]:
        """Called after publication recovery, before the worker starts."""
        active_ids = set()
        for task in self.repository.active():
            if self._recover_task(task):
                active_ids.add(task.document_id)
        return active_ids

    def _reconcile_running(self):
        # A transient database failure after processing may leave a claim without
        # a completion record. Only reconcile claims whose executor released its
        # document lock; an actively running parser must never be reclaimed.
        for task in self.repository.active():
            if task.status != 'running':
                continue
            lock = self.documents._lock_for(task.document_id)
            if lock.acquire(blocking=False):
                try:
                    current = self.repository.get(task.task_id)
                    if current is not None and current.status == 'running':
                        self._recover_task(current)
                finally:
                    lock.release()

    def start(self):
        with self._lifecycle:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop.clear()
            self._thread = Thread(target=self._dispatch, name='aviatlas-processing', daemon=True)
            self._thread.start()

    def stop(self):
        with self._lifecycle:
            self._stop.set()
            self._wake.set()
            if self._thread is not None:
                # Finish the current native parser/model call before closing the app.
                self._thread.join()
                self._thread = None

    def _dispatch(self):
        while not self._stop.is_set():
            try:
                self._reconcile_running()
                task = self.repository.due(self.clock())
                if task is not None and self.run(task.task_id):
                    continue
            except Exception:
                logger.exception('Processing dispatcher failed; durable work remains queued.')
            self._wake.wait(timeout=.5)
            self._wake.clear()
