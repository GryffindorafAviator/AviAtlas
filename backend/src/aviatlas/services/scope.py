"""Resolve user-facing retrieval scopes into explicit, searchable document ids."""
from uuid import UUID
from datetime import datetime, timezone

from aviatlas.retrieval.models import RetrievalScope
from aviatlas.services.errors import ResourceExpired, CollectionNotFound, DocumentNotFound, DocumentNotReady, InvalidInput
from aviatlas.services.models import ResolvedScope, ScopeRequest
from aviatlas.services.ports import DocumentRepository

MAX_DOCUMENTS = 100


class ScopeResolver:
    """Explicitly named documents must all be ready; collection and library
    scopes search the ready documents and report the rest as skipped."""

    def __init__(self, repository: DocumentRepository, collections=None, *, clock=None):
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        self.repository = repository
        self.collections = collections

    def resolve(self, request: ScopeRequest) -> ResolvedScope:
        if request.document_ids is not None and request.collection_id is not None:
            raise InvalidInput("Choose either documents or a collection, not both.")
        if request.document_ids is not None:
            ids = list(dict.fromkeys(request.document_ids))
            if not ids:
                raise InvalidInput("Select at least one document.")
            if len(ids) > MAX_DOCUMENTS:
                raise InvalidInput(f"Select at most {MAX_DOCUMENTS} documents.")
            temporary = []
            for document_id in ids:
                record = self.repository.get(document_id)
                if record is None:
                    raise DocumentNotFound("Document not found.")
                if record.is_expired(self.clock()):
                    raise ResourceExpired("Temporary resource has expired.")
                if record.resource_mode == "temporary":
                    temporary.append(document_id)
                if not record.searchable:
                    raise DocumentNotReady("Document is not ready. Please parse it first.")
            return ResolvedScope(ids, temporary_document_ids=temporary)
        if request.collection_id is not None:
            if self.collections is None:
                raise CollectionNotFound("Collection storage is unavailable.")
            members = self.collections.document_ids(request.collection_id)
            records = [r for r in self.repository.all_records() if r.id in members]
        else:
            records = self.repository.all_records()
        records = [r for r in records if r.resource_mode == "persistent"]
        records.sort(key=lambda r: r.uploaded_at)
        ready = [r.id for r in records if r.searchable]
        skipped = [r.id for r in records if not r.searchable]
        return ResolvedScope(ready, skipped)

    def temporary_ids(self, resolved: ResolvedScope) -> set[UUID]:
        return set(resolved.temporary_document_ids) | {document_id for document_id in resolved.document_ids
                if (record := self.repository.get(document_id)) is not None and record.resource_mode == 'temporary'}

    def ensure_live(self, ids) -> None:
        for document_id in ids:
            record = self.repository.get(document_id)
            if record is None or record.is_expired(self.clock()):
                raise ResourceExpired('Temporary resource expired or was removed during the request.')

    def validate_selection(self, selection, resolved: ResolvedScope) -> None:
        if selection and selection.document_id is not None:
            record = self.repository.get(selection.document_id)
            if record is None:
                raise DocumentNotFound('Selected document not found.')
            if record.resource_mode == 'temporary':
                if record.is_expired(self.clock()):
                    raise ResourceExpired('Temporary resource has expired.')
                if selection.document_id not in resolved.document_ids:
                    raise InvalidInput('Select the temporary document explicitly before using its text.')

    @staticmethod
    def retrieval_scope(resolved: ResolvedScope) -> RetrievalScope:
        return RetrievalScope.of(resolved.document_ids)


def single_document(document_id: UUID) -> ScopeRequest:
    return ScopeRequest(document_ids=[document_id])
