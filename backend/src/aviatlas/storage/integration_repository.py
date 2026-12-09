"""Integration audit log and export records.

The audit log keeps which tool was called, when, how it ended and a digest of the arguments,
never the content sent. An export record remembers where content was written and how much
of it, so a retried export resumes instead of writing a second page.
"""
from __future__ import annotations
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from uuid import UUID, uuid4

from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class ExportRecord:
    id: UUID
    server: str
    destination_id: str
    content_hash: str
    title: str
    status: str            # writing, completed, failed
    total_blocks: int
    written_blocks: int
    item_ids: list[UUID]
    created_at: datetime
    updated_at: datetime
    page_id: str | None = None
    page_url: str | None = None
    error: str | None = None


class SQLiteIntegrationRepository:
    def __init__(self, documents: SQLiteDocumentRepository):
        self.documents = documents
        with documents.connect() as connection:
            connection.executescript('''
                CREATE TABLE IF NOT EXISTS integration_events (
                    id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    server TEXT NOT NULL,
                    tool TEXT NOT NULL,
                    write INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    duration_ms INTEGER,
                    arguments_sha256 TEXT,
                    error TEXT
                );
                CREATE INDEX IF NOT EXISTS integration_events_created ON integration_events(created_at);
                CREATE TABLE IF NOT EXISTS exports (
                    id TEXT PRIMARY KEY,
                    server TEXT NOT NULL,
                    destination_id TEXT NOT NULL,
                    content_hash TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    payload TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS exports_content ON exports(server, destination_id, content_hash);
                CREATE INDEX IF NOT EXISTS exports_created ON exports(created_at);
            ''')

    # -- audit ---------------------------------------------------------------------------
    def record_event(self, server: str, tool: str, write: bool, status: str, duration_ms: int | None,
                     arguments_sha256: str | None, error: str | None = None) -> None:
        with self.documents.connect() as connection:
            connection.execute('INSERT INTO integration_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                               (str(uuid4()), _now(), server, tool, int(write), status, duration_ms,
                                arguments_sha256, error))

    def events(self, limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
        with self.documents.connect() as connection:
            total = connection.execute('SELECT COUNT(*) FROM integration_events').fetchone()[0]
            rows = connection.execute(
                'SELECT id, created_at, server, tool, write, status, duration_ms, arguments_sha256, error '
                'FROM integration_events ORDER BY created_at DESC LIMIT ? OFFSET ?', (limit, offset)).fetchall()
        keys = ("id", "created_at", "server", "tool", "write", "status", "duration_ms", "arguments_sha256", "error")
        return [dict(zip(keys, r)) | {"write": bool(r[4])} for r in rows], total

    # -- exports -------------------------------------------------------------------------
    @staticmethod
    def _export(row) -> ExportRecord:
        data = json.loads(row[0])
        return ExportRecord(**{**data, "id": UUID(data["id"]), "item_ids": [UUID(i) for i in data["item_ids"]],
                               "created_at": datetime.fromisoformat(data["created_at"]),
                               "updated_at": datetime.fromisoformat(data["updated_at"])})

    def save_export(self, record: ExportRecord) -> None:
        record.updated_at = datetime.now(timezone.utc)
        payload = json.dumps({**record.__dict__, "id": str(record.id), "item_ids": [str(i) for i in record.item_ids],
                              "created_at": record.created_at.isoformat(), "updated_at": record.updated_at.isoformat()})
        with self.documents.connect() as connection:
            connection.execute(
                'INSERT INTO exports VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET '
                'status=excluded.status, updated_at=excluded.updated_at, payload=excluded.payload',
                (str(record.id), record.server, record.destination_id, record.content_hash, record.status,
                 record.created_at.isoformat(), record.updated_at.isoformat(), payload))

    def find_export(self, server: str, destination_id: str, content_hash: str) -> ExportRecord | None:
        """The newest export of this content to this destination."""
        with self.documents.connect() as connection:
            row = connection.execute(
                'SELECT payload FROM exports WHERE server = ? AND destination_id = ? AND content_hash = ? '
                'ORDER BY created_at DESC LIMIT 1', (server, destination_id, content_hash)).fetchone()
        return self._export(row) if row else None

    def exports(self, limit: int = 50, offset: int = 0) -> tuple[list[ExportRecord], int]:
        with self.documents.connect() as connection:
            total = connection.execute('SELECT COUNT(*) FROM exports').fetchone()[0]
            rows = connection.execute('SELECT payload FROM exports ORDER BY created_at DESC LIMIT ? OFFSET ?',
                                      (limit, offset)).fetchall()
        return [self._export(r) for r in rows], total
