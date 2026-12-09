"""Composition root: wire concrete adapters into application services."""
from dataclasses import dataclass
from functools import lru_cache
from threading import Lock
from pathlib import Path
import os
from aviatlas.answering.generator import AnswerGenerator
from aviatlas.chunking.structured_chunker import StructuredChunker
from aviatlas.retrieval.dense import DenseRetriever
from aviatlas.retrieval.hybrid import HybridRetriever
from aviatlas.retrieval.keyword import KeywordRetriever
from aviatlas.retrieval.embedding import SentenceTransformerEmbedder
from aviatlas.retrieval.rerank import create_reranker, rerank_candidates
from aviatlas.services.documents import DocumentService
from aviatlas.services.tasks import TaskService
from aviatlas.services.resources import ResourceService
from aviatlas.storage.task_repository import SQLiteTaskRepository
from aviatlas.services.qa import QuestionAnsweringService, SearchService
from aviatlas.services.scope import ScopeResolver
from aviatlas.services.collections import CollectionService
from aviatlas.services.conversations import ConversationService
from aviatlas.services.corrections import CorrectionService
from aviatlas.services.verification import VerificationService
from aviatlas.storage.verification_repository import SQLiteVerificationRepository
from aviatlas.storage.correction_repository import SQLiteCorrectionRepository
from aviatlas.storage.qa_log_repository import SQLiteQALogRepository
from aviatlas.storage.conversation_repository import SQLiteConversationRepository
from aviatlas.storage.collection_repository import SQLiteCollectionRepository
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
from aviatlas.storage.chroma_vector_index import ChromaVectorIndex
from aviatlas.storage.keyword_index import SQLiteKeywordIndex
from aviatlas.storage.note_repository import SQLiteNoteRepository
from aviatlas.storage.integration_repository import SQLiteIntegrationRepository
from aviatlas.services.notes import NoteService
from aviatlas.services.exports import ExportService
from aviatlas.integrations.config import load_servers
from aviatlas.integrations.notion import Notion
from aviatlas.integrations.tools import ToolRunner

def _docling():
    from aviatlas.parsing.docling_parser import DoclingParser
    return DoclingParser()

@lru_cache(maxsize=1)
def create_parser():
    from aviatlas.parsing.router import FormatRouter
    return FormatRouter(_docling)

def _env_number(name: str, default, kind=int):
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        return kind(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a number.") from exc


def create_chunker() -> StructuredChunker:
    """Chunk size and overlap from the environment; a change marks indexed documents for reprocessing."""
    return StructuredChunker(max_chars=_env_number("AVIATLAS_CHUNK_MAX_CHARS", 1000),
                             min_chars=_env_number("AVIATLAS_CHUNK_MIN_CHARS", 200),
                             overlap_chars=_env_number("AVIATLAS_CHUNK_OVERLAP_CHARS", 0))


@dataclass
class Services:
    documents: DocumentService
    qa: QuestionAnsweringService
    collections: CollectionService | None = None
    search: SearchService | None = None
    conversations: ConversationService | None = None
    corrections: CorrectionService | None = None
    logs: SQLiteQALogRepository | None = None
    verification: VerificationService | None = None
    tasks: TaskService | None = None
    resources: ResourceService | None = None
    notes: NoteService | None = None
    integrations: ToolRunner | None = None
    exports: ExportService | None = None

_initialization_lock = Lock()

def get_services() -> Services:
    with _initialization_lock:
        return _build_services()

@lru_cache(maxsize=1)
def _build_services() -> Services:
    data_dir = Path(os.getenv("AVIATLAS_DATA_DIR") or Path(__file__).resolve().parents[3] / "data").resolve()
    repository = SQLiteDocumentRepository(data_dir / "documents.sqlite3")
    vectors = ChromaVectorIndex(repository, data_dir / "chroma")
    embedder = SentenceTransformerEmbedder()
    keywords = SQLiteKeywordIndex(repository)
    retriever = HybridRetriever(DenseRetriever(repository, embedder, vectors), KeywordRetriever(repository, keywords),
                                reranker=create_reranker(), rerank_k=rerank_candidates())
    collections = CollectionService(SQLiteCollectionRepository(repository))
    resolver = ScopeResolver(repository, collections)
    answerer = AnswerGenerator()
    corrections, logs = SQLiteCorrectionRepository(repository), SQLiteQALogRepository(repository)
    conversations = ConversationService(SQLiteConversationRepository(repository), retriever, answerer, resolver, logs=logs)
    documents = DocumentService(repository, vectors, data_dir / "uploads", create_parser,
                                create_chunker(), embedder, keywords, corrections=corrections)
    services = Services(
        documents,
        QuestionAnsweringService(repository, retriever, answerer, resolver, logs=logs),
        collections,
        SearchService(retriever, resolver),
        conversations,
        CorrectionService(documents, corrections),
        logs,
        VerificationService(conversations, SQLiteVerificationRepository(repository), answerer),
    )

    services.tasks = TaskService(documents, SQLiteTaskRepository(repository))
    services.resources = ResourceService(documents, collections=collections)
    services.notes = NoteService(SQLiteNoteRepository(repository), repository, conversations, services.verification)
    integration_records = SQLiteIntegrationRepository(repository)
    services.integrations = ToolRunner(load_servers(), integration_records)
    services.exports = ExportService(services.notes, Notion(services.integrations), integration_records)
    services.documents.recover_interrupted()
    services.documents.repair_records()
    services.documents.resume_deletions()
    services.documents.rebuild_keyword_indexes()
    services.conversations.recover_interrupted()
    return services
