"""Durable processing tasks and atomic document/task state transitions."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field

from aviatlas.services.errors import DocumentBusy
from aviatlas.storage.document_registry import DocumentRecord
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository

TaskStatus = Literal['queued', 'running', 'succeeded', 'failed']


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


class ProcessingTask(BaseModel):
    task_id: UUID = Field(default_factory=uuid4)
    document_id: UUID
    generation_id: UUID = Field(default_factory=uuid4)
    status: TaskStatus = 'queued'
    attempts: int = 0
    max_attempts: int = 3
    created_at: datetime = Field(default_factory=now_utc)
    updated_at: datetime = Field(default_factory=now_utc)
    available_at: datetime = Field(default_factory=now_utc)
    started_at: datetime | None = None
    finished_at: datetime | None = None
    last_error: str | None = None
    retry_of: UUID | None = None


class SQLiteTaskRepository:
    def __init__(self, documents: SQLiteDocumentRepository):
        self.documents = documents
        with documents.connect() as connection:
            connection.executescript('''
                CREATE TABLE IF NOT EXISTS processing_tasks (
                    id TEXT PRIMARY KEY,
                    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                    status TEXT NOT NULL,
                    available_at TEXT NOT NULL,
                    payload TEXT NOT NULL
                );
                CREATE UNIQUE INDEX IF NOT EXISTS one_active_processing_task
                    ON processing_tasks(document_id) WHERE status IN ('queued', 'running');
                CREATE INDEX IF NOT EXISTS processing_tasks_due
                    ON processing_tasks(status, available_at);
            ''')

    def get(self, task_id: UUID) -> ProcessingTask | None:
        with self.documents.connect() as connection:
            row = connection.execute('SELECT payload FROM processing_tasks WHERE id=?', (str(task_id),)).fetchone()
        return ProcessingTask.model_validate_json(row[0]) if row else None

    def list(self, limit=20, offset=0, *, document_id=None, status=None, include_temporary=False):
        clauses, values = [], []
        if document_id is None and not include_temporary:
            clauses.append("EXISTS (SELECT 1 FROM documents d WHERE d.id=processing_tasks.document_id "
                           "AND COALESCE(json_extract(d.payload, '$.resource_mode'), 'persistent')='persistent')")
        if document_id is not None:
            clauses.append('document_id=?')
            values.append(str(document_id))
        if status is not None:
            clauses.append('status=?')
            values.append(status)
        where = ' WHERE ' + ' AND '.join(clauses) if clauses else ''
        with self.documents.connect() as connection:
            total = connection.execute('SELECT COUNT(*) FROM processing_tasks' + where, values).fetchone()[0]
            rows = connection.execute('SELECT payload FROM processing_tasks' + where +
                                      ' ORDER BY rowid DESC LIMIT ? OFFSET ?', [*values, limit, offset]).fetchall()
        return [ProcessingTask.model_validate_json(row[0]) for row in rows], total

    def active(self) -> list[ProcessingTask]:
        with self.documents.connect() as connection:
            rows = connection.execute("SELECT payload FROM processing_tasks WHERE status IN ('queued', 'running') "
                                      'ORDER BY rowid').fetchall()
        return [ProcessingTask.model_validate_json(row[0]) for row in rows]

    def due(self, now: datetime) -> ProcessingTask | None:
        with self.documents.connect() as connection:
            row = connection.execute("SELECT payload FROM processing_tasks WHERE status='queued' AND available_at<=? "
                                     'ORDER BY available_at, rowid LIMIT 1', (now.isoformat(),)).fetchone()
        return ProcessingTask.model_validate_json(row[0]) if row else None

    @staticmethod
    def _save_document(connection, record: DocumentRecord):
        result = connection.execute('UPDATE documents SET payload=? WHERE id=?',
                                    (record.model_dump_json(), str(record.id)))
        if result.rowcount != 1:
            raise ValueError('Task document no longer exists.')

    def create(self, task: ProcessingTask, record: DocumentRecord) -> None:
        try:
            with self.documents.connect() as connection:
                connection.execute('INSERT INTO processing_tasks VALUES (?, ?, ?, ?, ?)',
                                   (str(task.task_id), str(task.document_id), task.status,
                                    task.available_at.isoformat(), task.model_dump_json()))
                self._save_document(connection, record)
        except sqlite3.IntegrityError as exc:
            raise DocumentBusy('Document already has an active processing task.') from exc

    def transition(self, task: ProcessingTask, *, expected: TaskStatus, attempts: int,
                   record: DocumentRecord | None = None) -> bool:
        """Compare-and-swap prevents duplicate claims and stale completions."""
        with self.documents.connect() as connection:
            result = connection.execute('UPDATE processing_tasks SET status=?, available_at=?, payload=? '
                                        "WHERE id=? AND status=? AND json_extract(payload, '$.attempts')=?",
                                        (task.status, task.available_at.isoformat(), task.model_dump_json(),
                                         str(task.task_id), expected, attempts))
            if result.rowcount != 1:
                return False
            if record is not None:
                self._save_document(connection, record)
        return True
