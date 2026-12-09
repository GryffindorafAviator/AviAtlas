"""HTTP routes and transport-level validation for AviAtlas."""
from contextlib import asynccontextmanager
from dataclasses import asdict
import json
from pathlib import Path
from uuid import UUID
from dotenv import load_dotenv
from fastapi import BackgroundTasks, Depends, FastAPI, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, FileResponse, StreamingResponse
from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.models import DocumentUploadResponse, ParseResponse, QuestionAnswer, QuestionRequest, DocumentSummary, DocumentListResponse, ProcessingResponse
from aviatlas.api.models import CollectionInput, CollectionSummary, CollectionListResponse, DocumentCollections
from aviatlas.api.models import AskRequest, ScopeInput, SearchDebugResponse, SearchRequest, SearchResponse, SourceAwareAnswer
from aviatlas.api.models import (
    CitedSource, ConversationCreate, ConversationDetail, ConversationListResponse, ConversationRename,
    ConversationSummary, MessageOutput, MessageRequest,
)
from aviatlas.api.models import ContentBlock, DocumentContent, DocumentMetadataUpdate, ReadingProgressInput, ReadingProgress
from aviatlas.storage.document_registry import DocumentStatus
from aviatlas.storage.task_repository import ProcessingTask, TaskStatus
from aviatlas.services.provenance import refresh_sources
from aviatlas.api.models import ProcessingTaskList, PublicationMetadata, ResourceImportRequest, ResourceSaveRequest
from typing import Literal
from aviatlas.api.models import (
    AttachCorrection, ChunkOutput, ChunkUpdate, DocumentChunks, LogDetail, LogListResponse, LogSummary,
    OrphanedCorrectionOutput,
)
from aviatlas.services.corrections import UNSET
from aviatlas.chunking.structured_chunker import CHUNKER_VERSION
from aviatlas.parsing.formats import MEDIA_TYPES
from aviatlas.parsing.html_parser import safe_link
from aviatlas.services.models import ScopeRequest, Selection
from aviatlas.services.errors import (
    ChunkNotFound, CorrectionNotFound, CollectionNotFound, ConversationBusy, ConversationNotFound, DuplicateDocument,
    ResourceExpired, AcquisitionBusy, AcquisitionFailed, AcquisitionTimeout, ResourceTooLarge,
    TaskNotFound, DocumentBusy, ServiceError, InvalidInput, DocumentNotFound, DocumentNotReady,
    DocumentProcessingFailed, RetrievalUnavailable, GenerationUnavailable, GenerationFailed,
    NoteNotFound, IntegrationNotFound, IntegrationUnavailable, IntegrationFailed, IntegrationTimeout,
    ToolNotAllowed, ConfirmationRequired, ExportChanged,
)

load_dotenv(Path(__file__).resolve().parents[3] / ".env")


@asynccontextmanager
async def lifespan(application: FastAPI):
    provider = application.dependency_overrides.get(get_services, get_services)
    services = await run_in_threadpool(provider)
    tasks = services.documents.tasks
    resources = services.resources
    if resources is not None:
        resources.start()
    if tasks is not None:
        tasks.start()
    try:
        yield
    finally:
        if resources is not None:
            await run_in_threadpool(resources.stop)
        if tasks is not None:
            await run_in_threadpool(tasks.stop)
        if getattr(services, "integrations", None) is not None:
            await run_in_threadpool(services.integrations.close)


app = FastAPI(
    lifespan=lifespan,
    title="AviAtlas API",
    description="Backend API for AviAtlas - Intelligent Document Parsing and Retrieval",
    version="0.1.0",
)

_ERROR_STATUS = {
    ResourceExpired: 410,
    AcquisitionBusy: 429, AcquisitionFailed: 502, AcquisitionTimeout: 504, ResourceTooLarge: 413,
    TaskNotFound: 404,
    ChunkNotFound: 404, CorrectionNotFound: 404, CollectionNotFound: 404, ConversationNotFound: 404, ConversationBusy: 409, DocumentBusy: 409, DuplicateDocument: 409, InvalidInput: 400, DocumentNotFound: 404, DocumentNotReady: 400,
    DocumentProcessingFailed: 500, RetrievalUnavailable: 503,
    GenerationUnavailable: 503, GenerationFailed: 502,
    NoteNotFound: 404, IntegrationNotFound: 404, IntegrationUnavailable: 503, IntegrationFailed: 502,
    IntegrationTimeout: 504, ToolNotAllowed: 403, ConfirmationRequired: 409, ExportChanged: 409,
}

@app.exception_handler(ServiceError)
async def service_error_handler(request: Request, exc: ServiceError):
    return JSONResponse(status_code=_ERROR_STATUS.get(type(exc), 500), content={"detail": str(exc)})

@app.get("/")
def read_root():
    return {"message": "AviAtlas API is running 🚀", "status": "healthy"}

@app.get("/api/v1/health")
def health_check():
    """Liveness: the process answers. Does not touch storage or models."""
    return {"status": "ok"}

def _worker_alive(worker) -> bool:
    thread = getattr(worker, "_thread", None)
    return worker is None or (thread is not None and thread.is_alive())

@app.get("/api/v1/ready")
def readiness(response: Response, services: Services = Depends(get_services)):
    """Readiness: startup recovery finished, storage usable, background workers running.

    `answer_model` and `notion` are reported but do not affect readiness (search and reading work without them)."""
    checks = {}
    try:
        with services.documents.repository.connect() as connection:
            connection.execute("SELECT 1").fetchone()
        checks["database"] = True
    except Exception:
        checks["database"] = False
    upload_dir = Path(services.documents.upload_dir)
    try:
        upload_dir.mkdir(parents=True, exist_ok=True)
        probe = upload_dir / ".ready"
        probe.write_bytes(b"")
        probe.unlink()
        checks["storage"] = True
    except OSError:
        checks["storage"] = False
    checks["processing_worker"] = _worker_alive(services.documents.tasks)
    checks["cleanup_worker"] = _worker_alive(services.resources)
    ready = all(checks.values())
    if not ready:
        response.status_code = 503
    integrations = {s.name: s.state for s in services.integrations.statuses()} if services.integrations else {}
    return {"status": "ready" if ready else "not_ready", "checks": checks,
            "answer_model": getattr(services.qa.answerer, "model_label", lambda: None)() is not None,
            "integrations": integrations}

@app.post("/api/v1/documents/upload", response_model=DocumentUploadResponse)
def upload_document(background_tasks: BackgroundTasks, file: UploadFile = File(...),
                    auto_process: bool = Query(default=True), collection_id: UUID | None = Query(default=None), services: Services = Depends(get_services)):
    if collection_id is not None:
        collection_service(services).get(collection_id)
    record = services.documents.upload(file.filename, file.file)
    if collection_id is not None:
        collection_service(services).replace_memberships(record.id, [collection_id])
    if auto_process:
        record = services.documents.enqueue(record.id)
        schedule_processing(background_tasks, services, record.id)
    return DocumentUploadResponse(
        document_id=record.id, filename=record.filename, status=record.status,
        task_id=record.metadata.get("processing_task_id") if auto_process else None,
        message="File uploaded and queued for processing." if auto_process else "File uploaded successfully.",
    )

@app.post("/api/v1/documents/parse", response_model=ParseResponse)
def parse_document(document_id: str, services: Services = Depends(get_services)):
    try:
        target_id = UUID(document_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid document_id.") from exc
    return asdict(services.documents.parse(target_id))

@app.post("/api/v1/documents/ask", response_model=QuestionAnswer)
def ask_question(request: QuestionRequest, services: Services = Depends(get_services)):
    return asdict(services.qa.ask(request.document_id, request.question, request.top_k))


def scope_request(body: ScopeInput) -> ScopeRequest:
    return ScopeRequest(document_ids=body.document_ids, collection_id=body.collection_id)

def search_service(services: Services):
    if services.search is None:
        raise HTTPException(status_code=503, detail="Search is unavailable.")
    return services.search

@app.post("/api/v1/search", response_model=SearchResponse)
def search(request: SearchRequest, services: Services = Depends(get_services)):
    return asdict(search_service(services).search(request.query, scope_request(request), request.top_k, request.method,
                                                       request.rerank))

@app.post("/api/v1/search/debug", response_model=SearchDebugResponse)
def search_debug(request: SearchRequest, services: Services = Depends(get_services)):
    run, scope = search_service(services).inspect(request.query, scope_request(request), request.top_k, request.method,
                                                  request.rerank)
    return {**asdict(run), "document_ids": scope.document_ids, "skipped_document_ids": scope.skipped_document_ids}

def selection_of(body) -> Selection | None:
    return body.selection and Selection(body.selection.text, body.selection.document_id, body.selection.page_number)

@app.post("/api/v1/ask", response_model=SourceAwareAnswer)
def ask(request: AskRequest, services: Services = Depends(get_services)):
    return asdict(services.qa.answer(request.question, scope_request(request), mode=request.mode,
                                     selection=selection_of(request), top_k=request.top_k))


def conversation_service(services: Services):
    if services.conversations is None:
        raise HTTPException(status_code=503, detail="Conversations are unavailable.")
    return services.conversations

def conversation_summary(record) -> ConversationSummary:
    return ConversationSummary(**asdict(record))

def message_output(message, verification: dict | None = None, repository=None) -> MessageOutput:
    payload = message.payload
    saved = refresh_sources(message.sources, repository) if repository is not None else message.sources
    sources = [CitedSource(**source.model_dump(), citation=n) for n, source in saved]
    return MessageOutput(
        message_id=message.message_id, role=message.role, content=message.content, status=message.status,
        created_at=message.created_at, mode=payload.get("mode"), selection=payload.get("selection"),
        segments=payload.get("segments") or [], sources=sources,
        invalid_citations=payload.get("invalid_citations") or [], search_query=payload.get("search_query"),
        removed_source_count=max(0, (payload.get("source_count") or 0) - len(sources)),
        skipped_document_ids=payload.get("skipped_document_ids") or [], error=payload.get("error"),
        checks=payload.get("checks") or [], verification=verification)

@app.post("/api/v1/conversations", response_model=ConversationSummary, status_code=201)
def create_conversation(request: ConversationCreate, services: Services = Depends(get_services)):
    return conversation_summary(conversation_service(services).create(scope_request(request), request.title))

@app.get("/api/v1/conversations", response_model=ConversationListResponse)
def list_conversations(limit: int = Query(default=100, ge=1, le=500), services: Services = Depends(get_services)):
    return {"items": [conversation_summary(c) for c in conversation_service(services).list(limit)]}

@app.get("/api/v1/conversations/{conversation_id}", response_model=ConversationDetail)
def conversation_detail(conversation_id: UUID, services: Services = Depends(get_services)):
    conversations = conversation_service(services)
    record = conversations.get(conversation_id)
    messages = conversations.messages(conversation_id)
    reports = services.verification.latest([m.message_id for m in messages]) if services.verification else {}
    return ConversationDetail(**asdict(record), messages=[message_output(m, reports.get(m.message_id), services.documents.repository) for m in messages])

@app.patch("/api/v1/conversations/{conversation_id}", response_model=ConversationSummary)
def rename_conversation(conversation_id: UUID, request: ConversationRename, services: Services = Depends(get_services)):
    return conversation_summary(conversation_service(services).rename(conversation_id, request.title))

@app.delete("/api/v1/conversations/{conversation_id}", status_code=204)
def delete_conversation(conversation_id: UUID, services: Services = Depends(get_services)):
    conversation_service(services).delete(conversation_id)
    return Response(status_code=204)


def sse_event(event) -> str:
    data = event.data
    if event.name == "started":
        body = {"user": message_output(data["user"]).model_dump(mode="json"),
                "assistant": message_output(data["assistant"]).model_dump(mode="json")}
    elif event.name == "retrieval":
        body = {**data, "sources": [CitedSource(**s.model_dump(), citation=n).model_dump(mode="json")
                                    for n, s in enumerate(data["sources"], 1)]}
    elif event.name in ("done", "error"):
        body = {**data, "message": data["message"] and message_output(data["message"]).model_dump(mode="json")}
    else:
        body = data
    return f"event: {event.name}\ndata: {json.dumps(body, ensure_ascii=False)}\n\n"

@app.post("/api/v1/conversations/{conversation_id}/messages")
def post_message(conversation_id: UUID, request: MessageRequest, services: Services = Depends(get_services)):
    """Server-Sent Events: started, retrieval, delta*, then done or error."""
    turn = conversation_service(services).ask(conversation_id, request.question, mode=request.mode,
                                              selection=selection_of(request), top_k=request.top_k)

    async def stream():
        events = turn.events()
        try:
            while (event := await run_in_threadpool(next, events, None)) is not None:
                yield sse_event(event)
        finally:
            # A disconnected client stops generation; the turn saves what it has.
            turn.cancel()

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def publication_of(record) -> PublicationMetadata | None:
    value = record.metadata.get("publication")
    return PublicationMetadata(**{k: v for k, v in value.items() if k in PublicationMetadata.model_fields}) if value else None


def summarize(record, collection_ids=None, pending: int = 0, stale: bool | None = None) -> DocumentSummary:
    return DocumentSummary(
        document_id=record.id, filename=record.filename, title=record.title,
        resource_mode=record.resource_mode, expires_at=record.expires_at,
        processing_version=record.processing_version, generation_id=record.generation_id,
        task_id=record.metadata.get("processing_task_id"),
        extraction_strategy=record.metadata.get("extraction_strategy"),
        extraction_warnings=[*(record.metadata.get("acquisition_warnings") or []),
                             *(record.metadata.get("extraction_warnings") or [])],
        landing_url=record.metadata.get("landing_url"), publication=publication_of(record),
        chunking=record.metadata.get("chunking"),
        source_url=record.metadata.get("source_url"), resolved_url=record.metadata.get("resolved_url"),
        acquired_at=record.metadata.get("acquired_at"), sha256=record.metadata.get("sha256"),
        status=record.status, uploaded_at=record.uploaded_at,
        last_updated_at=record.last_updated_at, parsed_at=record.parsed_at,
        indexed_at=record.indexed_at, page_count=record.metadata.get("page_count"),
        blocks_count=len(record.blocks), chunks_count=len(record.chunks),
        last_error=record.metadata.get("last_error"), collection_ids=collection_ids or [],
        authors=record.metadata.get("authors") or [], tags=record.metadata.get("tags") or [],
        source_format=record.metadata.get("source_format") or "pdf",
        text_layer=record.metadata.get("text_layer"), ocr_page_count=len(record.metadata.get("ocr_pages") or []),
        needs_reprocess=stale if stale is not None else (
            record.status == "indexed" and record.metadata.get("chunker") != CHUNKER_VERSION),
        edited_chunks=sum(c.edited_text is not None for c in record.chunks),
        excluded_chunks=sum(c.excluded for c in record.chunks), pending_corrections=pending,
    )

@app.get("/api/v1/documents", response_model=DocumentListResponse)
def list_documents(limit: int = Query(default=20, ge=1, le=100),
                   offset: int = Query(default=0, ge=0), collection_id: UUID | None = Query(default=None),
                   query: str | None = Query(default=None, max_length=500),
                   status: DocumentStatus | None = Query(default=None),
                   source_format: Literal["pdf", "docx", "markdown", "text", "html"] | None = Query(default=None),
                   tag: str | None = Query(default=None, max_length=200),
                   sort_by: Literal["uploaded_at", "last_updated_at", "title"] = "uploaded_at",
                   order: Literal["asc", "desc"] = "desc", services: Services = Depends(get_services)):
    ids = collection_service(services).document_ids(collection_id) if collection_id is not None else None
    records, total = services.documents.list(limit, offset, document_ids=ids, query=query, status=status,
                                              source_format=source_format, tag=tag, sort_by=sort_by, order=order)
    return DocumentListResponse(items=[summarize(record, services.collections.collection_ids(record.id) if services.collections else [],
                                                 pending_corrections(services, record.id), services.documents.needs_reprocess(record))
                                       for record in records],
                                total=total, limit=limit, offset=offset)

@app.get("/api/v1/documents/{document_id}", response_model=DocumentSummary)
def document_detail(document_id: UUID, services: Services = Depends(get_services)):
    record = services.documents.get(document_id)
    return summarize(record, services.collections.collection_ids(document_id) if services.collections else [],
                     pending_corrections(services, document_id), services.documents.needs_reprocess(record))

@app.patch("/api/v1/documents/{document_id}", response_model=DocumentSummary)
def update_document_metadata(document_id: UUID, request: DocumentMetadataUpdate,
                             services: Services = Depends(get_services)):
    services.documents.update_metadata(document_id, request.model_dump(exclude_unset=True))
    return document_detail(document_id, services)


@app.get("/api/v1/documents/{document_id}/progress", response_model=ReadingProgress)
def reading_progress(document_id: UUID, services: Services = Depends(get_services)):
    return {"document_id": document_id, **services.documents.reading_progress(document_id)}


@app.put("/api/v1/documents/{document_id}/progress", response_model=ReadingProgress)
def save_reading_progress(document_id: UUID, request: ReadingProgressInput,
                          services: Services = Depends(get_services)):
    return {"document_id": document_id, **services.documents.save_reading_progress(
        document_id, request.page_number, request.position)}


@app.post("/api/v1/documents/{document_id}/process", response_model=ProcessingResponse, status_code=202)
def process_document(document_id: UUID, background_tasks: BackgroundTasks,
                     services: Services = Depends(get_services)):
    record = services.documents.enqueue(document_id)
    schedule_processing(background_tasks, services, document_id)
    return ProcessingResponse(document_id=document_id, status=record.status, task_id=record.metadata.get("processing_task_id"),
                              resource_mode=record.resource_mode, expires_at=record.expires_at)

@app.post("/api/v1/documents/{document_id}/retry", response_model=ProcessingResponse, status_code=202)
def retry_document(document_id: UUID, background_tasks: BackgroundTasks,
                   services: Services = Depends(get_services)):
    record = services.documents.enqueue(document_id, retry_only=True)
    schedule_processing(background_tasks, services, document_id)
    return ProcessingResponse(document_id=document_id, status=record.status, task_id=record.metadata.get("processing_task_id"),
                              resource_mode=record.resource_mode, expires_at=record.expires_at)

@app.delete("/api/v1/documents/{document_id}", status_code=204)
def delete_document(document_id: UUID, services: Services = Depends(get_services)):
    services.documents.delete(document_id)
    return Response(status_code=204)


@app.get("/api/v1/documents/{document_id}/file")
def document_file(document_id: UUID, services: Services = Depends(get_services)):
    record = services.documents.get(document_id)
    if not record.filepath or not record.filepath.is_file():
        raise DocumentNotFound("Original file is missing. Upload it again.")
    fmt = record.metadata.get("source_format") or "pdf"
    # Only PDFs render inline (in the reader); other formats download.
    return FileResponse(record.filepath, media_type=MEDIA_TYPES.get(fmt, "application/octet-stream"),
                        filename=record.filename, content_disposition_type="inline" if fmt == "pdf" else "attachment",
                        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@app.get("/api/v1/documents/{document_id}/content", response_model=DocumentContent)
def document_content(document_id: UUID, services: Services = Depends(get_services)):
    """Parsed blocks in reading order, for the text reader."""
    record = services.documents.get(document_id)
    return DocumentContent(document_id=record.id, source_format=record.metadata.get("source_format") or "pdf", blocks=[
        ContentBlock(block_id=b.id, type=b.type.value, content=b.content,
                     heading_level=b.heading_level, source_anchor=b.source_anchor,
                     links=[{'text': link.text, 'url': url} for link in b.links
                            if (url := safe_link(link.url, record.metadata.get('resolved_url') or record.metadata.get('source_url')))],
                     page_number=b.provenance[0].page_number if b.provenance else None) for b in record.blocks])


def collection_service(services: Services):
    if services.collections is None:
        raise HTTPException(status_code=503, detail="Collection storage is unavailable.")
    return services.collections


@app.get("/api/v1/collections", response_model=CollectionListResponse)
def list_collections(services: Services = Depends(get_services)):
    return {"items": [asdict(c) for c in collection_service(services).list()]}


@app.post("/api/v1/collections", response_model=CollectionSummary, status_code=201)
def create_collection(request: CollectionInput, services: Services = Depends(get_services)):
    return asdict(collection_service(services).create(request.name))


@app.patch("/api/v1/collections/{collection_id}", response_model=CollectionSummary)
def rename_collection(collection_id: UUID, request: CollectionInput, services: Services = Depends(get_services)):
    return asdict(collection_service(services).rename(collection_id, request.name))


@app.delete("/api/v1/collections/{collection_id}", status_code=204)
def delete_collection(collection_id: UUID, services: Services = Depends(get_services)):
    collection_service(services).delete(collection_id)
    return Response(status_code=204)


@app.get("/api/v1/documents/{document_id}/collections", response_model=DocumentCollections)
def document_collections(document_id: UUID, services: Services = Depends(get_services)):
    services.documents.get(document_id)
    return {"collection_ids": collection_service(services).collection_ids(document_id)}


@app.put("/api/v1/documents/{document_id}/collections", response_model=DocumentCollections)
def update_document_collections(document_id: UUID, request: DocumentCollections, services: Services = Depends(get_services)):
    services.documents.get(document_id)
    return {"collection_ids": collection_service(services).replace_memberships(document_id, request.collection_ids)}


def pending_corrections(services: Services, document_id: UUID) -> int:
    if services.corrections is None:
        return 0
    return sum(c.status == "orphaned" for c in services.corrections.repository.for_document(document_id))


def correction_service(services: Services):
    if services.corrections is None:
        raise HTTPException(status_code=503, detail="Chunk editing is unavailable.")
    return services.corrections


def chunk_output(record, position: int, chunk) -> ChunkOutput:
    blocks = {b.id: b for b in record.blocks}
    pages = [p.page_number for b in chunk.block_ids if b in blocks for p in blocks[b].provenance]
    return ChunkOutput(
        chunk_id=chunk.id, position=position, content=chunk.resolved_text, original=chunk.content,
        edited=chunk.edited_text is not None, excluded=chunk.excluded, correction_id=chunk.correction_id,
        block_ids=chunk.block_ids, page_range=(min(pages), max(pages)) if pages else None,
        section_title=chunk.section_title, kind=chunk.metadata.get("kind", "text"),
        part=chunk.metadata.get("part"), parts=chunk.metadata.get("parts"))


@app.get("/api/v1/documents/{document_id}/chunks", response_model=DocumentChunks)
def document_chunks(document_id: UUID, services: Services = Depends(get_services)):
    record, orphans = correction_service(services).overview(document_id)
    return DocumentChunks(
        document_id=record.id, status=record.status,
        chunks=[chunk_output(record, i, c) for i, c in enumerate(record.chunks, 1)],
        orphaned=[OrphanedCorrectionOutput(
            correction_id=o.correction.correction_id, original_text=o.correction.original_text, text=o.correction.text,
            excluded=o.correction.excluded, context=o.correction.context, candidate_chunk_ids=o.candidate_chunk_ids,
            updated_at=o.correction.updated_at) for o in orphans])


@app.patch("/api/v1/documents/{document_id}/chunks/{chunk_id}", response_model=ChunkOutput)
def update_chunk(document_id: UUID, chunk_id: UUID, request: ChunkUpdate, services: Services = Depends(get_services)):
    fields = request.model_fields_set
    if not fields & {"text", "excluded"} or ("excluded" in fields and request.excluded is None):
        raise HTTPException(status_code=422, detail="Send text and/or excluded.")
    chunk = correction_service(services).update(
        document_id, chunk_id, text=request.text if "text" in fields else UNSET,
        excluded=request.excluded if "excluded" in fields else UNSET)
    record = services.documents.get(document_id)
    return chunk_output(record, next(i for i, c in enumerate(record.chunks, 1) if c.id == chunk.id), chunk)


@app.post("/api/v1/documents/{document_id}/corrections/{correction_id}/attach", response_model=ChunkOutput)
def attach_correction(document_id: UUID, correction_id: UUID, request: AttachCorrection,
                      services: Services = Depends(get_services)):
    chunk = correction_service(services).attach(document_id, correction_id, request.chunk_id)
    record = services.documents.get(document_id)
    return chunk_output(record, next(i for i, c in enumerate(record.chunks, 1) if c.id == chunk.id), chunk)


@app.delete("/api/v1/documents/{document_id}/corrections/{correction_id}", status_code=204)
def dismiss_correction(document_id: UUID, correction_id: UUID, services: Services = Depends(get_services)):
    correction_service(services).dismiss(document_id, correction_id)
    return Response(status_code=204)


def log_service(services: Services):
    if services.logs is None:
        raise HTTPException(status_code=503, detail="Q&A logs are unavailable.")
    return services.logs


def log_summary(log) -> dict:
    return {"log_id": log.log_id, "created_at": log.created_at, "kind": log.kind, "question": log.question,
            "mode": log.mode, "status": log.status, "source_count": len(log.sources), "model": log.model,
            "timings_ms": log.timings_ms, "error": log.error}


@app.get("/api/v1/logs", response_model=LogListResponse)
def list_logs(limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0),
              status: str | None = Query(default=None, pattern="^(complete|no_evidence|stopped|failed)$"),
              services: Services = Depends(get_services)):
    items, total = log_service(services).list(limit, offset, status)
    return {"items": [log_summary(log) for log in items], "total": total, "limit": limit, "offset": offset}


@app.get("/api/v1/logs/{log_id}", response_model=LogDetail)
def log_detail(log_id: UUID, services: Services = Depends(get_services)):
    log = log_service(services).get(log_id)
    if log is None:
        raise HTTPException(status_code=404, detail="Log entry not found.")
    return {**asdict(log), **log_summary(log)}


@app.delete("/api/v1/logs/{log_id}", status_code=204)
def delete_log(log_id: UUID, services: Services = Depends(get_services)):
    if not log_service(services).delete(log_id):
        raise HTTPException(status_code=404, detail="Log entry not found.")
    return Response(status_code=204)


@app.delete("/api/v1/logs", status_code=204)
def clear_logs(services: Services = Depends(get_services)):
    log_service(services).clear()
    return Response(status_code=204)


@app.post("/api/v1/conversations/{conversation_id}/messages/{message_id}/verification")
def verify_answer(conversation_id: UUID, message_id: UUID, cross_check: bool = Query(default=True),
                  services: Services = Depends(get_services)):
    """Check each claim against the excerpts it cites, then search the conversation's documents for
    claims they do not establish (`cross_check`). One or two model calls."""
    if services.verification is None:
        raise HTTPException(status_code=503, detail="Verification is unavailable.")
    return services.verification.verify(conversation_id, message_id, cross_check=cross_check)


def task_service(services: Services):
    if services.documents.tasks is None:
        raise HTTPException(status_code=503, detail="Persistent processing tasks are unavailable.")
    return services.documents.tasks


@app.get("/api/v1/tasks", response_model=ProcessingTaskList)
def list_tasks(limit: int = Query(default=20, ge=1, le=100), offset: int = Query(default=0, ge=0),
               document_id: UUID | None = None, status: TaskStatus | None = None,
               services: Services = Depends(get_services)):
    if document_id is not None:
        services.documents.get(document_id)
    items, total = task_service(services).repository.list(limit, offset, document_id=document_id, status=status)
    return {"items": items, "total": total, "limit": limit, "offset": offset}


@app.get("/api/v1/tasks/{task_id}", response_model=ProcessingTask)
def get_task(task_id: UUID, services: Services = Depends(get_services)):
    return task_service(services).get(task_id)


@app.post("/api/v1/tasks/{task_id}/retry", response_model=ProcessingTask, status_code=202)
def retry_task(task_id: UUID, background_tasks: BackgroundTasks, services: Services = Depends(get_services)):
    task = task_service(services).retry(task_id)
    schedule_processing(background_tasks, services, task.document_id)
    return task


def schedule_processing(background_tasks: BackgroundTasks, services: Services, document_id: UUID):
    # Production uses one bounded dispatcher. Lightweight adapters retain the
    # existing BackgroundTasks behavior without requiring a durable task store.
    if services.documents.tasks is None:
        background_tasks.add_task(services.documents.process_queued, document_id)


@app.post("/api/v1/resources/import", response_model=ProcessingResponse, status_code=202)
def import_resource(request: ResourceImportRequest, background_tasks: BackgroundTasks,
                    services: Services = Depends(get_services)):
    if services.resources is None:
        raise HTTPException(status_code=503, detail="Resource imports are unavailable.")
    record = services.resources.import_resource(request.url, request.collection_id,
                                                mode=request.mode, ttl_seconds=request.ttl_seconds)
    schedule_processing(background_tasks, services, record.id)
    return ProcessingResponse(document_id=record.id, status=record.status,
                              resource_mode=record.resource_mode, expires_at=record.expires_at,
                              task_id=record.metadata.get("processing_task_id"))


@app.get("/api/v1/resources/temporary", response_model=DocumentListResponse)
def list_temporary_resources(limit: int = Query(default=20, ge=1, le=100), offset: int = Query(default=0, ge=0),
                             services: Services = Depends(get_services)):
    records, total = services.documents.list(limit, offset, resource_mode='temporary')
    return DocumentListResponse(items=[summarize(record, stale=services.documents.needs_reprocess(record)) for record in records],
                                total=total, limit=limit, offset=offset)


@app.post("/api/v1/resources/{document_id}/save", response_model=DocumentSummary)
def save_temporary_resource(document_id: UUID, request: ResourceSaveRequest,
                            services: Services = Depends(get_services)):
    if services.resources is None:
        raise HTTPException(status_code=503, detail="Resource imports are unavailable.")
    services.resources.save(document_id, request.collection_id)
    return document_detail(document_id, services)


# -- Notebook: notes, highlights, bookmarks, saved answers ----------------------------------------

from aviatlas.api.models import (  # noqa: E402
    ExportDestinations, ExportList, ExportOutput, ExportPreviewRequest, ExportPreviewResponse, ExportRequest,
    ExportResult, IntegrationEventList, IntegrationStatus, IntegrationTool, NoteCreate, NoteListResponse,
    NoteOutput, NoteUpdate,
)
from aviatlas.services import notes as notes_module  # noqa: E402


def note_service(services: Services):
    if services.notes is None:
        raise HTTPException(status_code=503, detail="Notebook is unavailable.")
    return services.notes

def note_output(view) -> NoteOutput:
    note = view.note
    return NoteOutput(**note.model_dump(exclude={"block_ids", "generation_id"}),
                      source_status=view.source_status, block_ids=view.block_ids,
                      provenance=[p.model_dump(mode="json") for p in view.provenance],
                      page_range=view.page_range, section_title=view.section_title)

@app.get("/api/v1/notes", response_model=NoteListResponse)
def list_notes(kind: Literal["highlight", "note", "bookmark", "answer"] | None = None,
               document_id: UUID | None = None, limit: int = Query(default=50, ge=1, le=200),
               offset: int = Query(default=0, ge=0), services: Services = Depends(get_services)):
    views, total = note_service(services).list(kind=kind, document_id=document_id, limit=limit, offset=offset)
    return NoteListResponse(items=[note_output(v) for v in views], total=total, limit=limit, offset=offset)

@app.post("/api/v1/notes", response_model=NoteOutput, status_code=201)
def create_note(request: NoteCreate, services: Services = Depends(get_services)):
    return note_output(note_service(services).create(**request.model_dump()))

@app.get("/api/v1/notes/{note_id}", response_model=NoteOutput)
def get_note(note_id: UUID, services: Services = Depends(get_services)):
    return note_output(note_service(services).get(note_id))

@app.patch("/api/v1/notes/{note_id}", response_model=NoteOutput)
def update_note(note_id: UUID, request: NoteUpdate, services: Services = Depends(get_services)):
    changes = {k: getattr(request, k) for k in request.model_fields_set}
    return note_output(note_service(services).update(
        note_id, comment=changes.get("comment", notes_module.UNSET), tags=changes.get("tags", notes_module.UNSET)))

@app.delete("/api/v1/notes/{note_id}", status_code=204)
def delete_note(note_id: UUID, services: Services = Depends(get_services)):
    note_service(services).delete(note_id)
    return Response(status_code=204)


# -- Integrations (MCP) and export ------------------------------------------------------------------

def integration_runner(services: Services):
    if services.integrations is None or services.exports is None:
        raise HTTPException(status_code=503, detail="Integrations are unavailable.")
    return services.integrations

def integration_status(status, account: str | None = None) -> IntegrationStatus:
    return IntegrationStatus(**asdict(status), account=account)

@app.get("/api/v1/integrations", response_model=list[IntegrationStatus])
def list_integrations(services: Services = Depends(get_services)):
    return [integration_status(s) for s in integration_runner(services).statuses()]

@app.post("/api/v1/integrations/{name}/check", response_model=IntegrationStatus)
def check_integration(name: str, services: Services = Depends(get_services)):
    """Start the server if needed, list its tools and, for Notion, confirm the token works."""
    runner = integration_runner(services)
    runner.check(name)
    account = services.exports.notion.whoami() if name == "notion" else None
    return integration_status(runner.status(name), account)

@app.get("/api/v1/integrations/{name}/tools", response_model=list[IntegrationTool])
def integration_tools(name: str, services: Services = Depends(get_services)):
    return integration_runner(services).tools(name)

@app.get("/api/v1/integrations/audit/events", response_model=IntegrationEventList)
def integration_events(limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0),
                       services: Services = Depends(get_services)):
    integration_runner(services)
    items, total = services.exports.repository.events(limit, offset)
    return {"items": items, "total": total}

@app.get("/api/v1/exports/notion/destinations", response_model=ExportDestinations)
def export_destinations(query: str = Query(default="", max_length=200), services: Services = Depends(get_services)):
    """Notion pages shared with the integration, most recently edited first."""
    integration_runner(services)
    return {"items": services.exports.notion.search_pages(query)}

@app.post("/api/v1/exports/notion/preview", response_model=ExportPreviewResponse)
def preview_export(request: ExportPreviewRequest, services: Services = Depends(get_services)):
    integration_runner(services)
    preview = services.exports.preview(request.note_ids, request.title, request.destination_id)
    return ExportPreviewResponse(**{**preview.__dict__, "duplicate": asdict(preview.duplicate) if preview.duplicate else None})

@app.post("/api/v1/exports/notion", response_model=ExportResult)
def run_export(request: ExportRequest, services: Services = Depends(get_services)):
    """Write the previewed content to a Notion page (the confirmation is the preview's content_hash)."""
    integration_runner(services)
    record, written = services.exports.export(request.note_ids, request.destination_id, request.content_hash,
                                              title=request.title, allow_duplicate=request.allow_duplicate)
    return ExportResult(export=ExportOutput(**asdict(record)), written=written)

@app.get("/api/v1/exports", response_model=ExportList)
def list_exports(limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0),
                 services: Services = Depends(get_services)):
    integration_runner(services)
    items, total = services.exports.history(limit, offset)
    return {"items": [asdict(r) for r in items], "total": total}
