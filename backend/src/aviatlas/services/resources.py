"""Acquire public resources, preserve provenance, then queue the existing pipeline."""
import logging
from datetime import timedelta
from threading import Event, Lock, Thread
from uuid import UUID

from aviatlas.acquisition.pdf import PublicPDFDownloader, PublicResourceDownloader
from aviatlas.acquisition.url_policy import validate_url
from aviatlas.services.errors import DocumentBusy, DuplicateDocument, InvalidInput


logger = logging.getLogger(__name__)


class ResourceService:
    def __init__(self, documents, downloader: PublicPDFDownloader | None = None, collections=None, *, cleanup_interval=30):
        self.documents = documents
        self.downloader = downloader or PublicResourceDownloader()
        self.collections = collections
        self._import_guard = Lock()
        if cleanup_interval <= 0:
            raise ValueError("Cleanup interval must be positive.")
        self.cleanup_interval = cleanup_interval
        self._stop, self._lifecycle = Event(), Lock()
        self._thread = None

    def _check_duplicate(self, urls: set[str], mode="persistent", exclude=None, sha256=None):
        for record in self.documents.repository.all_records():
            if record.id == exclude or record.resource_mode != mode or record.is_expired(self.documents.clock()):
                continue
            if urls & {record.metadata.get('source_url'), record.metadata.get('resolved_url')} or (
                    sha256 and record.metadata.get('sha256') == sha256):
                raise DuplicateDocument('This source or content already exists in the selected resource mode.')

    def import_pdf(self, url: str, collection_id: UUID | None = None):
        return self.import_resource(url, collection_id, required_format='pdf')

    def import_resource(self, url: str, collection_id: UUID | None = None, *, required_format=None,
                        mode="persistent", ttl_seconds=None):
        if mode not in {'persistent', 'temporary'}:
            raise InvalidInput('Invalid resource mode.')
        if mode == 'temporary' and collection_id is not None:
            raise InvalidInput('Temporary resources cannot belong to library collections.')
        if mode == 'persistent' and ttl_seconds is not None:
            raise InvalidInput('Persistent resources cannot have an expiration.')
        ttl = 3600 if ttl_seconds is None else ttl_seconds
        if not 60 <= ttl <= 86400:
            raise InvalidInput('Temporary resource lifetime must be between 60 and 86400 seconds.')
        canonical = validate_url(url).url
        if collection_id is not None:
            if self.collections is None:
                raise InvalidInput('Collection storage is unavailable.')
            self.collections.get(collection_id)
        with self._import_guard:
            self._check_duplicate({canonical}, mode)
        with self.downloader.download(canonical) as acquired:
            if required_format and acquired.source_format != required_format:
                raise InvalidInput('This operation requires a PDF resource.')
            # Recheck after downloading, so concurrent requests and redirect aliases
            # cannot create two records for the same source.
            with self._import_guard:
                self._check_duplicate({acquired.source_url, acquired.resolved_url}, mode)
                if collection_id is not None:
                    self.collections.get(collection_id)
                record = self.documents.upload(acquired.filename, acquired.stream, source_metadata={
                    'source_type': 'url', 'source_url': acquired.source_url,
                    'resolved_url': acquired.resolved_url, 'acquired_at': acquired.acquired_at.isoformat(),
                    'http_content_type': acquired.content_type,
                }, resource_mode=mode, expires_at=self.documents.clock() + timedelta(seconds=ttl) if mode == 'temporary' else None)
                if collection_id is not None:
                    self.collections.replace_memberships(record.id, [collection_id])
                # If queueing fails, the downloaded authoritative file remains in
                # the library as uploaded and can be processed explicitly.
                return self.documents.enqueue(record.id)

    def save(self, document_id: UUID, collection_id: UUID | None = None):
        with self._import_guard:
            lock = self.documents._lock_for(document_id)
            if not lock.acquire(blocking=False):
                raise DocumentBusy('Document is being processed. Save it after processing finishes.')
            try:
                record = self.documents.get(document_id)
                if record.status == 'deleting':
                    raise DocumentBusy('Resource is being deleted.')
                if record.resource_mode != 'temporary':
                    if record.metadata.get('saved_to_library_at'):
                        requested = str(collection_id) if collection_id is not None else None
                        if record.metadata.get('saved_collection_id') != requested:
                            raise DocumentBusy('Resource was already saved; use collection management to change its destination.')
                        return record
                    raise InvalidInput('Only temporary resources can be saved with this operation.')
                if collection_id is not None:
                    if self.collections is None:
                        raise InvalidInput('Collection storage is unavailable.')
                    self.collections.get(collection_id)
                with self.documents._upload_guard:
                    self._check_duplicate({record.metadata.get('source_url'), record.metadata.get('resolved_url')} - {None},
                                          exclude=record.id, sha256=record.metadata.get('sha256'))
                    promoted = record.model_copy(deep=True)
                    promoted.resource_mode, promoted.expires_at = 'persistent', None
                    promoted.update_metadata(saved_to_library_at=self.documents.clock().isoformat(),
                                             saved_collection_id=str(collection_id) if collection_id is not None else None)
                    self.documents.repository.promote(promoted, collection_id)
                    return promoted
            finally:
                lock.release()

    def start(self):
        with self._lifecycle:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop.clear()
            self._thread = Thread(target=self._maintain, name='aviatlas-expiration', daemon=True)
            self._thread.start()

    def stop(self):
        with self._lifecycle:
            self._stop.set()
            if self._thread is not None:
                self._thread.join()
                self._thread = None

    def _maintain(self):
        while not self._stop.is_set():
            try:
                self.documents.cleanup_expired()
            except Exception:
                logger.exception('Temporary resource cleanup failed; it will be retried.')
            self._stop.wait(self.cleanup_interval)
