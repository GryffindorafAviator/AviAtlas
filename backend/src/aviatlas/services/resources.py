"""Acquire a public PDF, preserve provenance, then queue the existing pipeline."""
from threading import Lock
from uuid import UUID

from aviatlas.acquisition.pdf import PublicPDFDownloader
from aviatlas.acquisition.url_policy import validate_url
from aviatlas.services.errors import DuplicateDocument, InvalidInput


class ResourceService:
    def __init__(self, documents, downloader: PublicPDFDownloader | None = None, collections=None):
        self.documents = documents
        self.downloader = downloader or PublicPDFDownloader()
        self.collections = collections
        self._import_guard = Lock()

    def _check_duplicate(self, urls: set[str]):
        for record in self.documents.repository.all_records():
            if urls & {record.metadata.get('source_url'), record.metadata.get('resolved_url')}:
                raise DuplicateDocument('This resource URL is already in the library.')

    def import_pdf(self, url: str, collection_id: UUID | None = None):
        canonical = validate_url(url).url
        if collection_id is not None:
            if self.collections is None:
                raise InvalidInput('Collection storage is unavailable.')
            self.collections.get(collection_id)
        with self._import_guard:
            self._check_duplicate({canonical})
        with self.downloader.download(canonical) as acquired:
            # Recheck after downloading, so concurrent requests and redirect aliases
            # cannot create two records for the same source.
            with self._import_guard:
                self._check_duplicate({acquired.source_url, acquired.resolved_url})
                if collection_id is not None:
                    self.collections.get(collection_id)
                record = self.documents.upload(acquired.filename, acquired.stream, source_metadata={
                    'source_type': 'url', 'source_url': acquired.source_url,
                    'resolved_url': acquired.resolved_url, 'acquired_at': acquired.acquired_at.isoformat(),
                })
                if collection_id is not None:
                    self.collections.replace_memberships(record.id, [collection_id])
                # If queueing fails, the downloaded authoritative file remains in
                # the library as uploaded and can be processed explicitly.
                return self.documents.enqueue(record.id)
