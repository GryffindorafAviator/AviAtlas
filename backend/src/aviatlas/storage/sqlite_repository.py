"""Durable document snapshots using SQLite and Pydantic JSON serialization."""
import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from uuid import UUID, uuid4
from aviatlas.storage.document_registry import DocumentRecord

class SQLiteDocumentRepository:
    def __init__(self, database_path: Path):
        self.database_path = Path(database_path).resolve()
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
            connection.execute("CREATE TABLE IF NOT EXISTS document_publications ("
                               "document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE, "
                               "payload TEXT NOT NULL)")

    @contextmanager
    def connect(self):
        connection = sqlite3.connect(self.database_path, timeout=30)
        connection.execute("PRAGMA foreign_keys=ON")
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def register(self, filename: str, filepath: Path | str | None = None) -> DocumentRecord:
        record = DocumentRecord(id=uuid4(), filename=filename,
                                filepath=Path(filepath).resolve() if filepath else None,
                                metadata={"source_type": "pdf", "page_count": 0, "language": "unknown"})
        self.save(record)
        return record

    def save(self, record: DocumentRecord) -> None:
        with self.connect() as connection:
            connection.execute(
                "INSERT INTO documents(id, payload) VALUES (?, ?) "
                "ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
                (str(record.id), record.model_dump_json()),
            )

    def get(self, doc_id: UUID | str) -> DocumentRecord | None:
        try:
            key = str(UUID(str(doc_id)))
        except ValueError:
            return None
        with self.connect() as connection:
            row = connection.execute("SELECT payload FROM documents WHERE id=?", (key,)).fetchone()
        return DocumentRecord.model_validate_json(row[0]) if row else None

    def delete(self, doc_id: UUID) -> None:
        with self.connect() as connection:
            connection.execute("DELETE FROM documents WHERE id=?", (str(doc_id),))

    def all_records(self) -> list[DocumentRecord]:
        with self.connect() as connection:
            rows = connection.execute("SELECT payload FROM documents ORDER BY rowid").fetchall()
        return [DocumentRecord.model_validate_json(row[0]) for row in rows]

    def promote(self, record: DocumentRecord, collection_id: UUID | None = None) -> None:
        from aviatlas.services.errors import CollectionNotFound, DocumentNotFound
        with self.connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            if collection_id is not None:
                if not connection.execute('SELECT 1 FROM collections WHERE id=?', (str(collection_id),)).fetchone():
                    raise CollectionNotFound('Collection not found.')
            result = connection.execute('UPDATE documents SET payload=? WHERE id=?',
                                        (record.model_dump_json(), str(record.id)))
            if result.rowcount != 1:
                raise DocumentNotFound('Document not found.')
            if collection_id is not None:
                connection.execute('INSERT OR IGNORE INTO document_collections VALUES (?, ?)',
                                   (str(record.id), str(collection_id)))

    def stage_publication(self, document_id: UUID, payload: dict) -> None:
        with self.connect() as connection:
            connection.execute("INSERT INTO document_publications VALUES (?, ?) "
                               "ON CONFLICT(document_id) DO UPDATE SET payload=excluded.payload",
                               (str(document_id), json.dumps(payload, allow_nan=False)))

    def pending_publications(self) -> list[tuple[UUID, dict]]:
        with self.connect() as connection:
            rows = connection.execute("SELECT document_id, payload FROM document_publications ORDER BY rowid").fetchall()
        return [(UUID(key), json.loads(payload)) for key, payload in rows]

    def finish_publication(self, document_id: UUID) -> None:
        with self.connect() as connection:
            connection.execute("DELETE FROM document_publications WHERE document_id=?", (str(document_id),))
