"""Document upload, parsing, chunking and indexing workflow."""
import hashlib
import logging
import os
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO
from threading import Lock, RLock
from uuid import UUID, uuid4

from aviatlas.chunking.anchors import occurrences
from aviatlas.chunking.coverage import incomplete_blocks
from aviatlas.chunking.structured_chunker import LEGACY_CHUNKING
from aviatlas.retrieval.guard import index_guard
from aviatlas.parsing.formats import UnsupportedFormat, check_content, source_format
from aviatlas.storage.correction_repository import from_json, to_json
from aviatlas.storage.document_registry import DocumentRecord
from aviatlas.retrieval.tokenizer import tokenize
from aviatlas.services.errors import (
    ResourceExpired, ResourceTooLarge, InvalidInput, DocumentNotFound, DocumentNotReady, DocumentProcessingFailed,
    DocumentBusy, DuplicateDocument,
)
from aviatlas.services.models import ParseResult
from aviatlas.services.ports import DocumentRepository, Parser, Chunker, Embedder, KeywordIndex, VectorIndex

logger = logging.getLogger(__name__)

_CHUNK = 1024 * 1024


def max_upload_bytes() -> int:
    """`AVIATLAS_MAX_UPLOAD_MB` (default 200)."""
    try:
        megabytes = int(os.getenv("AVIATLAS_MAX_UPLOAD_MB") or 200)
    except ValueError as exc:
        raise ValueError("AVIATLAS_MAX_UPLOAD_MB must be a whole number of megabytes.") from exc
    if megabytes <= 0:
        raise ValueError("AVIATLAS_MAX_UPLOAD_MB must be positive.")
    return megabytes * 1024 * 1024


class _TooLarge(Exception):
    pass


def _copy_and_hash(stream: BinaryIO, path: Path, limit: int) -> str:
    digest, size = hashlib.sha256(), 0
    with path.open("wb") as buffer:
        while block := stream.read(_CHUNK):
            size += len(block)
            if size > limit:
                raise _TooLarge()
            digest.update(block)
            buffer.write(block)
    return digest.hexdigest()


def _hash_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while block := source.read(_CHUNK):
            digest.update(block)
    return digest.hexdigest()

class DocumentService:
    def __init__(self, repository: DocumentRepository, vectors: VectorIndex,
                 upload_dir: Path, parser_factory: Callable[[], Parser],
                 chunker: Chunker, embedder: Embedder | None,
                 keywords: KeywordIndex | None = None, tokenizer=tokenize, corrections=None,
                 clock=None):
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        self.tasks = None
        self.repository = repository
        self.corrections = corrections
        self.vectors = vectors
        self.keywords = keywords
        self.tokenizer = tokenizer
        self.upload_dir = upload_dir
        self.parser_factory = parser_factory
        self.chunker = chunker
        self.embedder = embedder
        self._locks: dict[UUID, RLock] = {}
        self._locks_guard = Lock()
        self._upload_guard = Lock()

    def _lock_for(self, document_id: UUID):
        with self._locks_guard:
            return self._locks.setdefault(document_id, RLock())

    def get(self, document_id: UUID) -> DocumentRecord:
        record = self.repository.get(document_id)
        if record is None:
            raise DocumentNotFound("Document not found.")
        if record.is_expired(self.clock()):
            raise ResourceExpired("Temporary resource has expired.")
        return record

    def list(self, limit: int = 20, offset: int = 0, document_ids: set[UUID] | None = None,
             *, query: str | None = None, status: str | None = None,
             source_format: str | None = None, tag: str | None = None,
             sort_by: str = "uploaded_at", order: str = "desc", resource_mode: str = "persistent"):
        records = [r for r in self.repository.all_records()
                   if r.resource_mode == resource_mode and not r.is_expired(self.clock()) and r.status != "deleting"]
        if document_ids is not None:
            records = [r for r in records if r.id in document_ids]
        if query and query.strip():
            needle = query.strip().casefold()
            records = [r for r in records if needle in " ".join([
                r.filename, r.title or "", *r.metadata.get("authors", []),
                *r.metadata.get("tags", [])]).casefold()]
        if status:
            records = [r for r in records if r.status == status]
        if source_format:
            records = [r for r in records if (r.metadata.get("source_format") or "pdf") == source_format]
        if tag:
            records = [r for r in records if tag.casefold() in [t.casefold() for t in r.metadata.get("tags", [])]]
        if sort_by not in {"uploaded_at", "last_updated_at", "title"} or order not in {"asc", "desc"}:
            raise InvalidInput("Invalid document sort order.")
        # Stable tie-breaking keeps pagination deterministic.
        records.sort(key=lambda r: str(r.id))
        records.sort(key=lambda r: (r.title or r.filename).casefold() if sort_by == "title"
                     else getattr(r, sort_by), reverse=order == "desc")
        return records[offset:offset + limit], len(records)

    def update_metadata(self, document_id: UUID, values: dict) -> DocumentRecord:
        with self._lock_for(document_id):
            record = self.get(document_id)
            if not values:
                raise InvalidInput("Send at least one metadata field.")
            cleaned = {}
            for name in ("authors", "tags"):
                if name in values:
                    if any(not item.strip() or len(item.strip()) > 200 for item in values[name]):
                        raise InvalidInput(f"{name} must contain nonempty strings of at most 200 characters.")
                    cleaned[name] = list(dict.fromkeys(item.strip() for item in values[name]))
                    cleaned[f"user_{name}"] = cleaned[name]
            if "title" in values:
                record.title = values["title"]
                cleaned["user_title"] = values["title"]
            record.update_metadata(**cleaned)
            self.repository.save(record)
            return record

    def needs_reprocess(self, record: DocumentRecord) -> bool:
        """Indexed with another chunker version or chunking configuration than the current one."""
        if record.status != "indexed":
            return False
        version, config = getattr(self.chunker, "version", None), getattr(self.chunker, "config", None)
        stored = record.metadata.get("chunking") or LEGACY_CHUNKING.get(record.metadata.get("chunker"))
        return record.metadata.get("chunker") != version or (config is not None and stored != config)

    def reading_progress(self, document_id: UUID) -> dict:
        return self.get(document_id).metadata.get("reading_progress") or {"page_number": 1, "position": 0}

    def save_reading_progress(self, document_id: UUID, page_number: int, position: float) -> dict:
        with self._lock_for(document_id):
            record = self.get(document_id)
            page_count = record.metadata.get("page_count")
            if page_count and page_number > page_count:
                raise InvalidInput("Reading page exceeds document page count.")
            progress = {"page_number": page_number, "position": position,
                        "updated_at": datetime.now(timezone.utc).isoformat()}
            record.update_metadata(reading_progress=progress)
            self.repository.save(record)
            return progress

    def enqueue(self, document_id: UUID, retry_only: bool = False) -> DocumentRecord:
        if self.tasks is not None:
            return self.tasks.enqueue(document_id, retry_only=retry_only)
        lock = self._lock_for(document_id)
        if not lock.acquire(blocking=False):
            raise DocumentBusy("Document is being processed. Please wait.")
        try:
            record = self.get(document_id)
            if record.status in {"queued", "parsing", "indexing", "deleting"}:
                raise DocumentBusy("Document is already queued, processing, or deleting.")
            if retry_only and record.status != "failed":
                raise InvalidInput("Only failed documents can be retried.")
            if not record.filepath or not record.filepath.exists():
                raise DocumentNotFound("Uploaded file is missing from disk. Upload it again.")
            record.set_status("queued")
            record.metadata.pop("last_error", None)
            self.repository.save(record)
            return record
        finally:
            lock.release()

    def process_queued(self, document_id: UUID) -> None:
        if self.tasks is not None:
            self.tasks.run_document(document_id)
            return
        with self._lock_for(document_id):
            record = self.repository.get(document_id)
            if record is None or record.status != "queued":
                return
            try:
                self._parse(document_id)
            except DocumentProcessingFailed:
                # Failure is persisted by _parse; background exceptions must not
                # replace an already-sent HTTP response.
                logger.exception("Background processing failed: %s", document_id)
            except Exception:
                record = self.repository.get(document_id)
                if record:
                    record.set_status("failed")
                    record.update_metadata(last_error="Processing failed. Please retry.")
                    self.repository.save(record)
                logger.exception("Background processing interrupted: %s", document_id)

    def delete(self, document_id: UUID, *, expired_only: bool = False) -> bool:
        lock = self._lock_for(document_id)
        if not lock.acquire(blocking=False):
            raise DocumentBusy("Document is being processed. Delete it after processing finishes.")
        try:
            record = self.repository.get(document_id)
            if record is None:
                raise DocumentNotFound("Document not found.")
            if expired_only and not record.is_expired(self.clock()):
                return False
            if record.status in {"parsing", "indexing"} and not expired_only:
                raise DocumentBusy("Document is being processed. Please wait.")
            record.set_status("deleting")
            self.repository.save(record)
            try:
                with index_guard.write():
                    self._delete_indexes(document_id)
                if record.filepath:
                    record.filepath.unlink(missing_ok=True)
                self.repository.delete(document_id)
                return True
            except Exception as exc:
                record.update_metadata(last_error="Deletion failed. Please retry deletion.")
                self.repository.save(record)
                raise DocumentProcessingFailed("Deletion failed. Please retry deletion.") from exc
        finally:
            lock.release()

    def cleanup_expired(self) -> int:
        removed = 0
        for record in self.repository.all_records():
            if not record.is_expired(self.clock()):
                continue
            try:
                if self.delete(record.id, expired_only=True):
                    removed += 1
            except (DocumentBusy, DocumentNotFound):
                continue  # Active processing is cleaned once it releases its lock.
            except DocumentProcessingFailed:
                logger.warning("Temporary resource cleanup will be retried: %s", record.id)
        return removed

    def repair_records(self) -> None:
        """Backfill content hashes for deduplication, drop titles that were only the
        generated storage name, and drop chunks of documents that have no index."""
        for record in self.repository.all_records():
            changed = False
            if record.title == str(record.id):
                record.title, changed = None, True
            if record.status in {"failed", "uploaded"} and record.chunks:
                # Chunks of a document without an index (left by older versions) must not look searchable.
                record.chunks, changed = [], True
            if "sha256" not in record.metadata and record.filepath and record.filepath.is_file():
                try:
                    record.metadata["sha256"], changed = _hash_file(record.filepath), True
                except OSError:
                    logger.exception("Could not hash document: %s", record.id)
            if changed:
                self.repository.save(record)

    def _delete_indexes(self, document_id: UUID) -> None:
        self.vectors.delete(document_id)
        if self.keywords is not None:
            self.keywords.delete(document_id)

    def _write_keywords(self, document_id: UUID, chunks) -> None:
        if self.keywords is not None:
            self.keywords.replace(document_id, [(c.id, self.tokenizer(c.resolved_text)) for c in chunks])

    def rebuild_keyword_indexes(self) -> int:
        """Build keyword entries that are missing or stale from stored chunks.

        Keyword indexes derive only from chunk text, so unlike vectors they can be
        rebuilt locally without reparsing or re-embedding."""
        if self.keywords is None:
            return 0
        rebuilt = 0
        for record in self.repository.all_records():
            if not record.searchable:
                continue
            try:
                self.keywords.ensure_ready(record.id, [c.id for c in record.indexed_chunks])
            except DocumentNotReady:
                with self._lock_for(record.id):
                    self._write_keywords(record.id, record.indexed_chunks)
                rebuilt += 1
        return rebuilt

    def recover_interrupted(self) -> None:
        self.cleanup_expired()
        self.recover_publications()
        managed = self.tasks.recover() if self.tasks is not None else set()
        # One server process only: any in-flight records belong to the previous run.
        for record in self.repository.all_records():
            if record.id in managed:
                continue
            if record.status in {"queued", "parsing", "indexing"} and record.indexed_chunks and self._indexes_ready(record):
                # An interrupted reprocess never touched the serving version.
                record.set_status("indexed")
                record.update_metadata(last_error="Reprocessing was interrupted; the previous version is still in use.")
                self.repository.save(record)
            elif record.status in {"queued", "parsing", "indexing"} or (
                    record.status == "uploaded" and record.filepath is None):
                self._delete_indexes(record.id)
                record.set_status("failed")
                record.chunks = []
                record.update_metadata(last_error="Processing was interrupted. Upload or parse again.")
                self.repository.save(record)
        removed = self.vectors.collect_garbage()
        if removed:
            logger.info("Removed %d vector collections left by interrupted rebuilds", removed)

    def resume_deletions(self) -> None:
        for record in self.repository.all_records():
            if record.status == "deleting":
                try:
                    self.delete(record.id)
                except DocumentProcessingFailed:
                    logger.exception("Could not resume deletion: %s", record.id)

    def upload(self, filename: str | None, stream: BinaryIO, *, source_metadata: dict | None = None,
               resource_mode: str = "persistent", expires_at: datetime | None = None) -> DocumentRecord:
        try:
            fmt = source_format(filename)
        except UnsupportedFormat as exc:
            raise InvalidInput(str(exc)) from exc
        if resource_mode not in {'persistent', 'temporary'}:
            raise InvalidInput('Invalid resource mode.')
        if resource_mode == 'temporary' and (expires_at is None or expires_at.tzinfo is None or expires_at <= self.clock()):
            raise InvalidInput('Temporary resources need a future timezone-aware expiration.')
        if resource_mode == 'persistent' and expires_at is not None:
            raise InvalidInput('Persistent resources cannot expire.')
        record = self.repository.register(filename)
        record.resource_mode, record.expires_at = resource_mode, expires_at
        record.metadata.update(source_metadata or {})
        record.metadata["source_format"] = fmt
        storage_dir = self.upload_dir.resolve() / "temporary" if resource_mode == "temporary" else self.upload_dir.resolve()
        file_path = storage_dir / f"{record.id}{Path(filename).suffix.lower()}"
        try:
            storage_dir.mkdir(parents=True, exist_ok=True)
            sha256 = _copy_and_hash(stream, file_path, max_upload_bytes())
        except _TooLarge:
            file_path.unlink(missing_ok=True)
            self.repository.delete(record.id)
            raise ResourceTooLarge(f"The file is larger than {max_upload_bytes() // (1024 * 1024)} MB.")
        except Exception as exc:
            record.set_status("failed")
            self.repository.save(record)
            logger.exception("Document upload failed: %s", record.id)
            raise DocumentProcessingFailed("Failed to save file. Check server logs and retry.") from exc
        try:
            if fmt == 'html':
                from aviatlas.parsing.html_parser import HTMLDocumentParser
                HTMLDocumentParser().parse(file_path, content_type=record.metadata.get('http_content_type') or '')
            else:
                check_content(file_path, fmt)
        except UnsupportedFormat as exc:
            file_path.unlink(missing_ok=True)
            self.repository.delete(record.id)
            raise InvalidInput(str(exc)) from exc
        # Check and claim the hash atomically so concurrent identical uploads
        # cannot both be kept.
        with self._upload_guard:
            existing = next((r for r in self.repository.all_records()
                             if r.id != record.id and r.resource_mode == resource_mode and not r.is_expired(self.clock())
                             and r.metadata.get("sha256") == sha256), None)
            if existing is not None:
                file_path.unlink(missing_ok=True)
                self.repository.delete(record.id)
                raise DuplicateDocument(f"This file is already in the library as \"{existing.filename}\".")
            record.filepath = file_path
            record.metadata["sha256"] = sha256
            self.repository.save(record)
        return record

    def parse(self, document_id: UUID) -> ParseResult:
        lock = self._lock_for(document_id)
        if not lock.acquire(blocking=False):
            raise DocumentBusy("Document is being processed. Please wait.")
        try:
            if self.get(document_id).status in {"queued", "parsing", "indexing", "deleting"}:
                raise DocumentBusy("Document is already queued, processing, or deleting.")
            return self._parse(document_id)
        finally:
            lock.release()

    def _parse(self, document_id: UUID, *, generation_id: UUID | None = None) -> ParseResult:
        record = self.repository.get(document_id)
        if record is None:
            raise DocumentNotFound("Document not found.")
        if not record.filepath or not record.filepath.exists():
            raise DocumentNotFound("Uploaded file is missing from disk.")
        if record.is_expired(self.clock()):
            raise ResourceExpired("Temporary resource has expired.")
        # A document that is already searchable keeps serving its current index and chunks
        # until the new version is complete (System Design §12.4).
        previous = bool(record.indexed_chunks) and self._indexes_ready(record)
        record.set_status("parsing")
        self.repository.save(record)
        writing = False
        backup = record.model_copy(deep=True) if previous else None
        try:
            if not previous:
                self._delete_indexes(document_id)
            parser = self.parser_factory()
            parse_with_metadata = getattr(parser, "parse_with_metadata", None)
            parsed = (parse_with_metadata(record.filepath, record.metadata) if parse_with_metadata
                      else parser.parse(record.filepath))
            chunks = self.chunker.chunk(parsed.blocks, document_id=document_id, knowledge_base_id=None)
            if not chunks:
                raise ValueError("No searchable text was extracted from the document.")
            attachments = self._apply_corrections(document_id, chunks, parsed.blocks)
            record.set_status("indexing")
            self.repository.save(record)
            included = [c for c in chunks if not c.excluded]
            vectors = self.embedder.encode([c.resolved_text for c in included])
            candidate = record.model_copy(deep=True)
            candidate.blocks, candidate.chunks = parsed.blocks, chunks
            # Precedence: the user's edits, then the publisher's citation metadata, then what the parser found.
            publication = record.metadata.get("publication") or {}
            candidate.title = record.metadata.get("user_title", publication.get("title") or parsed.metadata.title)
            metadata = parsed.metadata.model_dump()
            if publication.get("authors"):
                metadata["authors"] = publication["authors"]
            for field in ("authors", "tags"):
                if f"user_{field}" in record.metadata:
                    metadata[field] = record.metadata[f"user_{field}"]
            metadata["source_format"] = record.metadata.get("source_format") or metadata["source_format"] or "pdf"
            incomplete = incomplete_blocks(parsed.blocks, chunks)
            if incomplete:
                logger.warning("Document %s: %d blocks are not fully covered by chunks", document_id, len(incomplete))
                metadata["extraction_warnings"] = [*metadata["extraction_warnings"],
                    f"{len(incomplete)} passages could not be fully included in search chunks; "
                    "they appear in the reader but parts of them are not searchable."]
            candidate.update_metadata(**metadata, chunker=getattr(self.chunker, "version", None),
                                      chunking=getattr(self.chunker, "config", None))
            candidate.parsed_at = datetime.now(timezone.utc)
            candidate.processing_version = record.processing_version + 1
            candidate.generation_id = generation_id or uuid4()
            candidate.set_status("indexed")
            candidate.metadata.pop("last_error", None)
            publication = {
                "record": candidate.model_dump(mode="json"), "model": self.embedder.model_name,
                "vectors": [[float(value) for value in vector] for vector in vectors],
                "attachments": {str(key): str(value) if value else None for key, value in attachments.items()},
            }
            with index_guard.write():
                old_ids = [c.id for c in backup.indexed_chunks] if backup else []
                old_vectors = self.vectors.vectors(document_id, old_ids) if backup else {}
                if backup and len(old_vectors) != len(old_ids):
                    raise DocumentNotReady("Previous vectors are incomplete; reprocessing cannot safely publish.")
                # Commit the complete target before touching either serving index.
                self.repository.stage_publication(document_id, publication)
                try:
                    writing = True
                    self._publish(publication)
                    self.repository.finish_publication(document_id)
                    record = candidate
                except Exception:
                    if backup:
                        self.vectors.replace(document_id, old_ids, [old_vectors[c] for c in old_ids],
                                             model_name=self.embedder.model_name)
                        self._write_keywords(document_id, backup.indexed_chunks)
                        self.repository.save(backup)
                        self._restore_attachments(backup)
                        self.repository.finish_publication(document_id)
                        record = backup
                        writing = False
                    raise
        except Exception as exc:
            logger.exception("Document processing failed: %s", document_id)
            if previous and not writing:
                # Publication was not attempted or was rolled back; keep the old version.
                record.set_status("indexed")
                record.update_metadata(last_error=f"Reprocessing failed ({type(exc).__name__}: {exc})"[:400]
                                       + "; the previous version is still in use.")
                self.repository.save(record)
            else:
                record.set_status("failed")
                record.chunks = []
                record.update_metadata(last_error=f"{type(exc).__name__}: {exc}"[:500])
                self.repository.save(record)
                try:
                    self._delete_indexes(document_id)
                    self.repository.finish_publication(document_id)
                except Exception:
                    logger.exception("Failed to clean up index: %s", document_id)
            if isinstance(exc, ResourceExpired):
                raise
            raise DocumentProcessingFailed(
                "Document processing failed. Check server logs and retry parsing."
            ) from exc
        return ParseResult(document_id, record.status, len(parsed.blocks), len(chunks))

    def _restore_attachments(self, record: DocumentRecord) -> None:
        if self.corrections is not None:
            attached = {c.correction_id: c.id for c in record.chunks if c.correction_id}
            self.corrections.set_attachments({c.correction_id: attached.get(c.correction_id)
                                             for c in self.corrections.for_document(record.id)})

    def _publish(self, publication: dict) -> None:
        """Idempotent replay; caller holds the index write lock."""
        candidate = DocumentRecord.model_validate(publication["record"])
        if candidate.is_expired(self.clock()):
            raise ResourceExpired("Temporary resource expired before publication.")
        ids = [c.id for c in candidate.indexed_chunks]
        self.vectors.replace(candidate.id, ids, publication["vectors"], model_name=publication["model"])
        self._write_keywords(candidate.id, candidate.indexed_chunks)
        if self.corrections is None:
            pass
        elif "corrections" in publication:  # chunk edit: the document's complete set
            self.corrections.replace_for_document(candidate.id, [from_json(c) for c in publication["corrections"]])
        else:
            self.corrections.set_attachments({UUID(key): UUID(value) if value else None
                                             for key, value in publication["attachments"].items()})
        if candidate.is_expired(self.clock()):
            raise ResourceExpired("Temporary resource expired during publication.")
        self.repository.save(candidate)

    def recover_publications(self) -> int:
        """Finish durable targets before normal startup recovery or index garbage collection.

        Errors deliberately abort initialization and retain the journal for the next
        attempt; requests must not observe a partly recovered generation.
        """
        recovered = 0
        for document_id, publication in self.repository.pending_publications():
            with self._lock_for(document_id), index_guard.write():
                stored = self.repository.get(document_id)
                if stored is not None and stored.is_expired(self.clock()):
                    continue  # Failed cleanup retains the journal for later deletion, never replay.
                if stored is not None:
                    candidate = DocumentRecord.model_validate(publication["record"])
                    if candidate.id != document_id:
                        raise ValueError("Publication document identity mismatch.")
                    self._publish(publication)
                    recovered += 1
                self.repository.finish_publication(document_id)
        return recovered

    def _indexes_ready(self, record: DocumentRecord) -> bool:
        ids = [c.id for c in record.indexed_chunks]
        try:
            self.vectors.ensure_ready(record.id, ids, model_name=self.embedder.model_name)
            if self.keywords is not None:
                self.keywords.ensure_ready(record.id, ids)
        except DocumentNotReady:
            return False
        return True

    def _apply_corrections(self, document_id: UUID, chunks, blocks) -> dict:
        """Reapply stored corrections to freshly generated chunks; return correction -> chunk id (None: orphaned)."""
        if self.corrections is None:
            return {}
        by_anchor = dict(zip(occurrences([c.content for c in chunks]), chunks))
        attachments = {}
        for correction in self.corrections.for_document(document_id):
            chunk = by_anchor.get((correction.anchor, correction.occurrence))
            if chunk is not None:
                chunk.edited_text, chunk.excluded, chunk.correction_id = correction.text, correction.excluded, correction.correction_id
            attachments[correction.correction_id] = chunk.id if chunk is not None else None
        return attachments

    def publish_edit(self, record: DocumentRecord, candidate: DocumentRecord, changed: set[UUID],
                     corrections: list) -> None:
        """Publish a chunk edit through the journal, re-embedding only `changed` chunks.

        A handled failure journals and republishes `record` (the caller reports the chunk unchanged);
        if that also fails, restart completes the rollback. A process exit after the target is
        journaled completes the edit on restart. Caller holds the document lock."""
        with index_guard.write():
            old_ids = [c.id for c in record.indexed_chunks]
            old = self.vectors.vectors(record.id, old_ids)
            included = candidate.indexed_chunks
            missing = [c for c in included if c.id in changed or c.id not in old]
            fresh = dict(zip((c.id for c in missing), self.embedder.encode([c.resolved_text for c in missing]))) \
                if missing else {}
            payload = lambda rec, ids, vecs, rows: {
                "record": rec.model_dump(mode="json"), "model": self.embedder.model_name,
                "vectors": [[float(v) for v in vecs[i]] for i in ids],
                "corrections": [to_json(c) for c in rows]}
            target = payload(candidate, [c.id for c in included], {**old, **fresh}, corrections)
            backup = payload(record, old_ids, old, self.corrections.for_document(record.id) if self.corrections else []) \
                if len(old) == len(old_ids) else None
            self.repository.stage_publication(record.id, target)
            try:
                self._publish(target)
                self.repository.finish_publication(record.id)
            except Exception:
                if backup is not None:
                    try:
                        self.repository.stage_publication(record.id, backup)
                        self._publish(backup)
                        self.repository.finish_publication(record.id)
                    except Exception:
                        logger.exception("Could not roll back a chunk edit; the rollback completes on restart: %s", record.id)
                raise
