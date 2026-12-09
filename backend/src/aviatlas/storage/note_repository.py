"""Notes, highlights, bookmarks and saved answers.

No foreign key to documents or messages: a note keeps its text and the document name it
was made from after the document or conversation is deleted.
"""
from __future__ import annotations
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository

NoteKind = Literal["highlight", "note", "bookmark", "answer"]


class SavedAnswer(BaseModel):
    """Snapshot of an assistant message when it was saved."""
    question: str = ""
    content: str
    mode: str | None = None
    sources: list[dict] = Field(default_factory=list)  # CitedSource fields, with `citation`
    verification: dict | None = None


class NoteRecord(BaseModel):
    id: UUID
    kind: NoteKind
    created_at: datetime
    updated_at: datetime
    document_id: UUID | None = None
    document_name: str | None = None
    source_url: str | None = None
    text: str | None = None          # the passage the note is about
    comment: str | None = None       # the user's own words
    page_number: int | None = None
    position: float | None = None    # bookmarks: position within the page, 0–1
    block_ids: list[UUID] = Field(default_factory=list)
    generation_id: UUID | None = None
    tags: list[str] = Field(default_factory=list)
    conversation_id: UUID | None = None
    message_id: UUID | None = None
    answer: SavedAnswer | None = None


class SQLiteNoteRepository:
    def __init__(self, documents: SQLiteDocumentRepository):
        self.documents = documents
        with documents.connect() as connection:
            connection.executescript('''
                CREATE TABLE IF NOT EXISTS notes (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    document_id TEXT,
                    message_id TEXT,
                    created_at TEXT NOT NULL,
                    payload TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS notes_created ON notes(created_at);
                CREATE INDEX IF NOT EXISTS notes_document ON notes(document_id);
                CREATE UNIQUE INDEX IF NOT EXISTS notes_saved_answer ON notes(message_id) WHERE kind = 'answer';
            ''')

    def save(self, note: NoteRecord) -> None:
        with self.documents.connect() as connection:
            connection.execute(
                'INSERT INTO notes VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',
                (str(note.id), note.kind, str(note.document_id) if note.document_id else None,
                 str(note.message_id) if note.message_id else None, note.created_at.isoformat(),
                 note.model_dump_json()))

    def get(self, note_id: UUID) -> NoteRecord | None:
        with self.documents.connect() as connection:
            row = connection.execute('SELECT payload FROM notes WHERE id = ?', (str(note_id),)).fetchone()
        return NoteRecord.model_validate_json(row[0]) if row else None

    def many(self, note_ids: list[UUID]) -> dict[UUID, NoteRecord]:
        if not note_ids:
            return {}
        marks = ",".join("?" * len(note_ids))
        with self.documents.connect() as connection:
            rows = connection.execute(f'SELECT payload FROM notes WHERE id IN ({marks})',
                                      [str(n) for n in note_ids]).fetchall()
        notes = [NoteRecord.model_validate_json(r[0]) for r in rows]
        return {n.id: n for n in notes}

    def saved_answer(self, message_id: UUID) -> NoteRecord | None:
        with self.documents.connect() as connection:
            row = connection.execute("SELECT payload FROM notes WHERE message_id = ? AND kind = 'answer'",
                                     (str(message_id),)).fetchone()
        return NoteRecord.model_validate_json(row[0]) if row else None

    def list(self, *, kind: str | None = None, document_id: UUID | None = None,
             limit: int = 50, offset: int = 0) -> tuple[list[NoteRecord], int]:
        where, args = [], []
        if kind:
            where.append('kind = ?')
            args.append(kind)
        if document_id:
            where.append('document_id = ?')
            args.append(str(document_id))
        clause = f'WHERE {" AND ".join(where)}' if where else ''
        with self.documents.connect() as connection:
            total = connection.execute(f'SELECT COUNT(*) FROM notes {clause}', args).fetchone()[0]
            rows = connection.execute(f'SELECT payload FROM notes {clause} ORDER BY created_at DESC, id LIMIT ? OFFSET ?',
                                      [*args, limit, offset]).fetchall()
        return [NoteRecord.model_validate_json(r[0]) for r in rows], total

    def delete(self, note_id: UUID) -> bool:
        with self.documents.connect() as connection:
            return connection.execute('DELETE FROM notes WHERE id = ?', (str(note_id),)).rowcount > 0
