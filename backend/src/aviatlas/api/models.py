"""Pydantic models for API request and response schemas."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, ConfigDict, model_validator

from aviatlas.parsing.models import DocumentLink
from aviatlas.retrieval.models import RetrievalResult
from aviatlas.storage.task_repository import ProcessingTask


class DocumentUploadResponse(BaseModel):
    """Response schema for document upload."""

    document_id: UUID
    filename: str
    status: str
    task_id: UUID | None = None
    message: str


class ParseResponse(BaseModel):
    """Response schema for document parsing."""

    document_id: UUID
    status: str
    blocks_count: int
    chunks_count: int
    message: str


class QuestionRequest(BaseModel):
    """Request body for asking a question about an uploaded PDF."""

    document_id: UUID
    question: str = Field(min_length=1)
    top_k: int = Field(default=3, ge=1, le=10)


class QuestionAnswer(BaseModel):
    """Grounded answer returned to the user along with its evidence."""

    document_id: UUID
    question: str
    answer: str
    sources: list[RetrievalResult] = Field(default_factory=list)
    confidence: float | None = None
    created_at: datetime | None = None


class AnswerResponse(BaseModel):
    """Backward-compatible response schema for the current answer endpoint."""

    document_id: UUID
    question: str
    answer: str
    sources: list[str] = Field(default_factory=list)
    score: float | None = None

class DocumentMetadataUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str | None = Field(default=None, min_length=1, max_length=500)
    authors: list[str] = Field(default_factory=list, max_length=100)
    tags: list[str] = Field(default_factory=list, max_length=100)


class ReadingProgressInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page_number: int = Field(default=1, ge=1)
    position: float = Field(default=0, ge=0, le=1)


class ReadingProgress(ReadingProgressInput):
    document_id: UUID
    updated_at: datetime | None = None


class PublicationMetadata(BaseModel):
    """From the landing page's citation metadata; absent for other sources."""
    doi: str | None = None
    arxiv_id: str | None = None
    published: str | None = None
    venue: str | None = None
    landing_url: str | None = None
    pdf_url: str | None = None


class DocumentSummary(BaseModel):
    resource_mode: Literal["persistent", "temporary"] = "persistent"
    expires_at: datetime | None = None
    document_id: UUID
    task_id: UUID | None = None
    processing_version: int = 0
    generation_id: UUID | None = None
    filename: str
    source_url: str | None = None
    resolved_url: str | None = None
    acquired_at: datetime | None = None
    sha256: str | None = None
    title: str | None = None
    status: str
    uploaded_at: datetime
    last_updated_at: datetime
    parsed_at: datetime | None = None
    indexed_at: datetime | None = None
    page_count: int | None = None
    blocks_count: int
    chunks_count: int
    last_error: str | None = None
    collection_ids: list[UUID] = Field(default_factory=list)
    authors: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    extraction_strategy: str | None = None
    extraction_warnings: list[str] = Field(default_factory=list)
    landing_url: str | None = None
    publication: PublicationMetadata | None = None
    # Chunk size settings the document was indexed with (null before they were recorded).
    chunking: dict | None = None
    source_format: str = "pdf"
    text_layer: str | None = None
    ocr_page_count: int = 0
    # Indexed with an older chunker; processing again applies the current one.
    needs_reprocess: bool = False
    edited_chunks: int = 0
    excluded_chunks: int = 0
    # Corrections whose text was not found after reprocessing; they need review.
    pending_corrections: int = 0

class DocumentListResponse(BaseModel):
    items: list[DocumentSummary]
    total: int
    limit: int
    offset: int

class ProcessingResponse(BaseModel):
    resource_mode: Literal["persistent", "temporary"] = "persistent"
    expires_at: datetime | None = None
    task_id: UUID | None = None
    document_id: UUID
    status: str
    message: str = "Document queued. Poll the document detail endpoint for status."


class CollectionInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)


class CollectionSummary(BaseModel):
    collection_id: UUID
    name: str
    created_at: datetime
    updated_at: datetime
    document_count: int


class CollectionListResponse(BaseModel):
    items: list[CollectionSummary]


class DocumentCollections(BaseModel):
    collection_ids: list[UUID] = Field(default_factory=list, max_length=100)


class ScopeInput(BaseModel):
    """Retrieval scope: explicit documents, a collection, or (neither) the whole library."""

    document_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=100)
    collection_id: UUID | None = None


class SearchRequest(ScopeInput):
    query: str = Field(min_length=1, max_length=1000)
    top_k: int = Field(default=10, ge=1, le=50)
    method: Literal["hybrid", "dense", "bm25"] = "hybrid"
    # Cross-encoder reranking: null uses it when configured; true requires it; false skips it.
    rerank: bool | None = None


class SearchDebugResponse(BaseModel):
    """Every retrieval stage for one query: candidates, fusion, and timings."""

    query: str
    method: str
    query_terms: list[str]
    document_ids: list[UUID]
    skipped_document_ids: list[UUID]
    dense: list[RetrievalResult]
    bm25: list[RetrievalResult]
    results: list[RetrievalResult]
    # The first-stage order the reranker received; empty when results were not reranked.
    candidates: list[RetrievalResult] = Field(default_factory=list)
    timings_ms: dict[str, float]
    config: dict[str, str | int | float]


class SearchResponse(BaseModel):
    query: str
    results: list[RetrievalResult]
    document_ids: list[UUID]
    skipped_document_ids: list[UUID]


class SelectionInput(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    document_id: UUID | None = None
    page_number: int | None = Field(default=None, ge=1)


class AskRequest(ScopeInput):
    question: str = Field(min_length=1, max_length=4000)
    mode: Literal["grounded", "open"] = "grounded"
    selection: SelectionInput | None = None
    top_k: int = Field(default=5, ge=1, le=10)


class AnswerSegmentOutput(BaseModel):
    source_type: Literal["library", "model", "unlabeled"]
    text: str


class SourceAwareAnswer(BaseModel):
    """An answer split by knowledge source type, with its evidence and scope."""

    question: str
    answer: str
    mode: Literal["grounded", "open"]
    segments: list[AnswerSegmentOutput]
    sources: list[RetrievalResult]
    invalid_citations: list[int]
    document_ids: list[UUID]
    skipped_document_ids: list[UUID]
    created_at: datetime | None = None
    checks: list[dict] = Field(default_factory=list)


class CitedSource(RetrievalResult):
    """A stored source with its citation number in the answer."""

    citation: int


class SelectionOutput(BaseModel):
    text: str
    document_id: UUID | None = None
    page_number: int | None = None


class MessageOutput(BaseModel):
    message_id: UUID
    role: Literal["user", "assistant"]
    content: str
    status: Literal["complete", "streaming", "failed", "stopped"]
    created_at: datetime
    mode: Literal["grounded", "open"] | None = None
    selection: SelectionOutput | None = None
    segments: list[AnswerSegmentOutput] = Field(default_factory=list)
    sources: list[CitedSource] = Field(default_factory=list)
    invalid_citations: list[int] = Field(default_factory=list)
    # The query retrieval actually ran, after follow-up rewriting.
    search_query: str | None = None
    # Sources whose documents were deleted after the answer.
    removed_source_count: int = 0
    skipped_document_ids: list[UUID] = Field(default_factory=list)
    error: str | None = None
    # Local citation checks saved with the answer, and the newest verification report, if any.
    checks: list[dict] = Field(default_factory=list)
    verification: dict | None = None


class ConversationCreate(ScopeInput):
    title: str | None = Field(default=None, max_length=200)


class ConversationRename(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class ConversationSummary(BaseModel):
    conversation_id: UUID
    title: str | None
    document_ids: list[UUID] | None
    collection_id: UUID | None
    created_at: datetime
    updated_at: datetime
    message_count: int


class ConversationDetail(ConversationSummary):
    messages: list[MessageOutput]


class ConversationListResponse(BaseModel):
    items: list[ConversationSummary]


class MessageRequest(BaseModel):
    question: str = Field(min_length=1, max_length=4000)
    mode: Literal["grounded", "open"] = "grounded"
    selection: SelectionInput | None = None
    top_k: int = Field(default=5, ge=1, le=10)


class ContentBlock(BaseModel):
    heading_level: int | None = None
    source_anchor: str | None = None
    links: list[DocumentLink] = Field(default_factory=list)
    block_id: UUID
    type: str
    content: str
    page_number: int | None = None


class DocumentContent(BaseModel):
    document_id: UUID
    source_format: str
    blocks: list[ContentBlock]


class ChunkOutput(BaseModel):
    chunk_id: UUID
    position: int
    content: str               # what retrieval uses: the edited text if any
    original: str              # generated text
    edited: bool
    excluded: bool
    correction_id: UUID | None = None
    block_ids: list[UUID]
    page_range: tuple[int, int] | None = None
    section_title: str | None = None
    kind: str = "text"
    part: int | None = None
    parts: int | None = None


class OrphanedCorrectionOutput(BaseModel):
    correction_id: UUID
    original_text: str
    text: str | None
    excluded: bool
    context: dict
    candidate_chunk_ids: list[UUID]
    updated_at: datetime


class DocumentChunks(BaseModel):
    document_id: UUID
    status: str
    chunks: list[ChunkOutput]
    orphaned: list[OrphanedCorrectionOutput]


class ChunkUpdate(BaseModel):
    """Send `text` (null restores the generated text) and/or `excluded`."""

    text: str | None = Field(default=None, max_length=20000)
    excluded: bool | None = None


class AttachCorrection(BaseModel):
    chunk_id: UUID


class LogSummary(BaseModel):
    log_id: UUID
    created_at: datetime
    kind: str
    question: str
    mode: str
    status: str
    source_count: int
    model: str | None = None
    timings_ms: dict[str, float] = Field(default_factory=dict)
    error: str | None = None


class LogDetail(LogSummary):
    search_query: str | None = None
    scope: dict
    document_ids: list[str]
    skipped_document_ids: list[str]
    sources: list[dict]
    answer: str
    segments: list[dict]
    invalid_citations: list[int]
    conversation_id: str | None = None
    message_id: str | None = None
    # How evidence was selected: estimated tokens, sources kept, candidates dropped and why.
    context: dict = Field(default_factory=dict)


class LogListResponse(BaseModel):
    items: list[LogSummary]
    total: int
    limit: int
    offset: int


class ProcessingTaskList(BaseModel):
    items: list[ProcessingTask]
    total: int
    limit: int
    offset: int


class ResourceImportRequest(BaseModel):
    mode: Literal["persistent", "temporary"] = "persistent"
    ttl_seconds: int | None = Field(default=None, ge=60, le=86400)
    model_config = ConfigDict(extra="forbid")
    # An http(s) URL, a DOI (`doi:10.x/y` or bare `10.x/y`) or an arXiv identifier (`arXiv:2101.00001`).
    url: str = Field(min_length=1, max_length=4096)
    collection_id: UUID | None = None

    @model_validator(mode="after")
    def validate_lifecycle(self):
        if self.mode == 'persistent' and self.ttl_seconds is not None:
            raise ValueError('Only temporary resources can have an expiration.')
        if self.mode == 'temporary' and self.collection_id is not None:
            raise ValueError('Save temporary resources before assigning library collections.')
        return self


class ResourceSaveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collection_id: UUID | None = None


# -- Notebook ---------------------------------------------------------------------------------

class NoteCreate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal["highlight", "note", "bookmark", "answer"]
    document_id: UUID | None = None
    text: str | None = Field(default=None, max_length=10_000)
    comment: str | None = Field(default=None, max_length=20_000)
    page_number: int | None = Field(default=None, ge=1)
    position: float | None = Field(default=None, ge=0, le=1)
    tags: list[str] = Field(default_factory=list, max_length=20)
    conversation_id: UUID | None = None
    message_id: UUID | None = None


class NoteUpdate(BaseModel):
    """Only the fields sent are changed; null clears the comment."""
    model_config = ConfigDict(extra='forbid')
    comment: str | None = Field(default=None, max_length=20_000)
    tags: list[str] | None = Field(default=None, max_length=20)

    @model_validator(mode='after')
    def not_empty(self):
        if not self.model_fields_set:
            raise ValueError('Provide comment or tags.')
        return self


class SavedAnswerOutput(BaseModel):
    question: str
    content: str
    mode: str | None = None
    sources: list[dict] = Field(default_factory=list)
    verification: dict | None = None


class NoteOutput(BaseModel):
    id: UUID
    kind: Literal["highlight", "note", "bookmark", "answer"]
    created_at: datetime
    updated_at: datetime
    document_id: UUID | None = None
    document_name: str | None = None
    source_url: str | None = None
    text: str | None = None
    comment: str | None = None
    page_number: int | None = None
    position: float | None = None
    tags: list[str] = Field(default_factory=list)
    conversation_id: UUID | None = None
    message_id: UUID | None = None
    answer: SavedAnswerOutput | None = None
    # Where the passage is in the current version of the document (highlights and anchored notes).
    source_status: Literal["current", "relocated", "outdated", "unanchored", "missing"] | None = None
    block_ids: list[UUID] = Field(default_factory=list)
    provenance: list[dict] = Field(default_factory=list)
    page_range: tuple[int, int] | None = None
    section_title: str | None = None


class NoteListResponse(BaseModel):
    items: list[NoteOutput]
    total: int
    limit: int
    offset: int


# -- Integrations and export ------------------------------------------------------------------

class IntegrationStatus(BaseModel):
    name: str
    label: str
    configured: bool
    state: Literal["not_configured", "disconnected", "connecting", "connected", "failed"]
    error: str | None = None
    missing: list[str] = Field(default_factory=list, description="Environment variables to set on the server")
    tool_count: int = 0
    server_name: str | None = None
    account: str | None = None


class IntegrationTool(BaseModel):
    name: str
    description: str = Field(description="As reported by the external server (untrusted text)")
    allowed: bool
    write: bool


class IntegrationEvent(BaseModel):
    id: UUID
    created_at: datetime
    server: str
    tool: str
    write: bool
    status: str
    duration_ms: int | None = None
    arguments_sha256: str | None = None
    error: str | None = None


class IntegrationEventList(BaseModel):
    items: list[IntegrationEvent]
    total: int


class ExportDestination(BaseModel):
    id: str
    title: str
    url: str | None = None


class ExportDestinations(BaseModel):
    items: list[ExportDestination]


class ExportPreviewRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    note_ids: list[UUID] = Field(min_length=1, max_length=200)
    title: str | None = Field(default=None, max_length=200)
    destination_id: str | None = Field(default=None, max_length=64)


class ExportOutput(BaseModel):
    id: UUID
    destination_id: str
    title: str
    status: Literal["writing", "completed", "failed"]
    total_blocks: int
    written_blocks: int
    item_ids: list[UUID]
    created_at: datetime
    updated_at: datetime
    page_id: str | None = None
    page_url: str | None = None
    error: str | None = None


class ExportPreviewResponse(BaseModel):
    title: str
    markdown: str
    content_hash: str
    item_count: int
    block_count: int
    warnings: list[str] = Field(default_factory=list)
    duplicate: ExportOutput | None = Field(default=None, description="The same content was already exported to this page")


class ExportRequest(ExportPreviewRequest):
    destination_id: str = Field(max_length=64)
    content_hash: str = Field(pattern=r'^[0-9a-f]{64}$', description="From the preview the user confirmed")
    allow_duplicate: bool = False


class ExportResult(BaseModel):
    export: ExportOutput
    written: bool = Field(description="False when the same content was already exported to this page")


class ExportList(BaseModel):
    items: list[ExportOutput]
    total: int
