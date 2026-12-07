# AviAtlas — Backend Development Specification

**Version:** 0.1  
**Status:** Proposed  
**Scope:** Resume-ready V1 and future extensions

## 1. Objective

Develop AviAtlas into a reliable, extensible personal knowledge workspace that supports document management, online resource acquisition, intelligent retrieval, evidence-grounded question answering, knowledge verification, and external application integration.

Prioritize functional completeness, measurable retrieval quality, maintainability, and production readiness over unnecessary architectural complexity.

## 2. Architecture Principles

- Maintain a modular monolith architecture.
- Preserve existing working functionality and frontend API contracts.
- Separate application services, core intelligence, and infrastructure.
- Separate authoritative data from derived search indexes.
- Maintain traceability from answers to original resources.
- Use provider-independent interfaces where justified.
- Introduce external dependencies only when they solve concrete problems.
- Keep deterministic operations independent of LLM orchestration.
- Evaluate existing implementations before replacing them.

## 3. Functional Requirements

### 3.1 Library Management

- Manage documents and collections.
- Support many-to-many document and collection relationships.
- Support document metadata, titles, authors, source types, and tags.
- Provide server-side search, filtering, sorting, and pagination.
- Support document updates, deletion, retry, and reprocessing.
- Track processing status and failure details.
- Detect duplicate resources using appropriate identifiers or content hashes.
- Preserve source identity and version information.

### 3.2 Resource Acquisition

Support the following resource sources:

- Local file uploads.
- Remote PDF URLs.
- Online academic papers.
- Web articles and technical documentation.
- Markdown and plain-text resources.
- External application resources through supported integrations.

Provide a unified resource acquisition interface.

For URL imports:

1. Validate the URL and access permissions.
2. Identify the resource type.
3. Retrieve the resource with bounded timeouts and size limits.
4. Extract metadata and content.
5. Pass the resource to the document processing pipeline.

For academic paper URLs, resolve available metadata and accessible full-text resources where possible.

For HTML resources, extract meaningful article content while removing navigation, advertisements, and unrelated elements.

Support two acquisition modes:

- **Temporary:** Process and query a resource without permanently adding it to the library.
- **Persistent:** Store the resource and index it for future retrieval.

Temporary resources must have explicit expiration and cleanup policies.

Preserve the original URL, acquisition timestamp, content hash, and available publication metadata.

Do not bypass authentication, paywalls, or access restrictions.

A full embedded browser is outside the V1 scope.

### 3.3 Document Processing

Support:

- PDF.
- Scanned PDF and OCR.
- DOCX.
- Markdown.
- Plain text.
- Extracted HTML content.

Extract structured document elements where supported:

- Sections and headings.
- Paragraphs.
- Lists.
- Tables.
- Figures and captions.
- Mathematical equations.
- Code blocks.

Preserve reading order and source locations.

Use native extraction when appropriate and OCR when required.

Record extraction limitations, warnings, and processing failures.

### 3.4 Chunking

Implement structure-aware chunking.

Requirements:

- Respect section and paragraph boundaries.
- Preserve table, equation, and code integrity where possible.
- Support configurable chunk sizes and overlap.
- Preserve section hierarchy and source block references.
- Support chunk inspection, correction, and reindexing.
- Track chunking strategy and version.
- Avoid silently losing document content.

### 3.5 Storage and Persistence

Maintain authoritative storage for:

- Original resources.
- Document metadata and versions.
- Collections and memberships.
- Parsed document structures.
- User corrections.
- Conversations and messages.
- Reading progress.
- Notes and annotations.
- Integration configuration.

Maintain rebuildable derived artifacts:

- Generated chunks.
- Embeddings.
- Vector indexes.
- Keyword indexes.
- Retrieval caches.

Persist user-authored chunk corrections independently of rebuildable artifacts.

Ensure document deletion, reprocessing, and index updates maintain data consistency.

Use database migrations and explicit transaction boundaries where applicable.

### 3.6 Embedding and Indexing

- Support configurable embedding providers.
- Support batched embedding generation.
- Track embedding model identity and dimensionality.
- Maintain vector and keyword indexes.
- Support document-scoped and library-wide retrieval.
- Support incremental index updates.
- Detect stale or incompatible indexes.
- Support rebuilding indexes from authoritative data.
- Prevent failed indexing operations from exposing incomplete documents as ready.

### 3.7 Retrieval

Support independent retrieval strategies:

- Dense retrieval.
- BM25 keyword retrieval.
- Hybrid retrieval.
- Reciprocal Rank Fusion.
- Optional cross-encoder reranking.

Support retrieval scopes:

- Single document.
- Selected documents.
- Selected collections.
- Entire library.
- Temporary resources.

Support metadata filters where available.

Preserve retrieval scores, rankings, source identifiers, and execution timings.

Evaluate retrieval strategies independently and in combination.

### 3.8 Context Engineering

Construct relevant, bounded, and traceable generation context.

Requirements:

- Context selection.
- Duplicate and overlapping passage removal.
- Token-budget management.
- Conversation context selection.
- Source diversity where appropriate.
- Preservation of citation identifiers.
- Explicit handling of insufficient evidence.
- Separation of trusted instructions from untrusted retrieved content.

Avoid sending unnecessary document content to external model providers.

### 3.9 Answering and Conversation Management

Support:

- Document-grounded question answering.
- Cross-document question answering.
- Library-wide question answering.
- Open-knowledge explanations.
- Multi-turn conversations.
- Streaming responses.
- Generation cancellation.
- Conversation history and management.
- Configurable model providers.

Clearly distinguish library-grounded information, model-generated explanations, external evidence, and computational results.

Do not fabricate citations or present unsupported information as verified.

### 3.10 Provenance and Citation

Maintain traceability from generated answers to supporting evidence and original resources.

For PDF documents, preserve available page numbers and bounding boxes.

For web resources, preserve original URLs, section identifiers, text spans, and available source snapshots.

Support:

- Citation validation.
- Source navigation.
- Evidence previews.
- Source version tracking.
- Citation integrity after reprocessing.

Distinguish citation existence from actual evidence support.

### 3.11 Knowledge Verification

Support basic claim and evidence verification.

The verification workflow should:

1. Identify verifiable claims.
2. Determine appropriate verification methods.
3. Retrieve relevant evidence or invoke supported tools.
4. Evaluate evidence support and conflicts.
5. Produce a traceable verification result.

Support verification states including supported, unsupported, conflicting, insufficient evidence, and computationally checked.

Model agreement alone must not be treated as proof.

Advanced formal verification is outside the initial scope.

### 3.12 Personal Knowledge Management

Support:

- Persistent reading progress.
- Bookmarks.
- Highlights.
- Document annotations.
- Personal notes.
- Saved AI answers.

Preserve links to original resources and source locations.

Allow knowledge items to be exported to supported external applications.

Advanced knowledge graphs and personalized learning paths are deferred.

### 3.13 Agent and Tool Orchestration

Provide a controlled tool execution layer.

Requirements:

- Typed tool definitions.
- Tool registration and discovery.
- Input and output validation.
- Execution timeouts.
- Error handling.
- Permission checks.
- Execution logging.
- Cancellation where supported.

Support deterministic tool invocation from explicit user actions.

Support LLM-directed tool selection when necessary.

Require user confirmation for sensitive or destructive external actions.

Do not introduce a multi-agent framework unless justified by concrete workflows.

### 3.14 MCP and External Integration

Implement a reusable external integration layer with MCP client support.

Requirements:

- MCP server registration and configuration.
- Connection lifecycle management.
- Supported transport handling.
- Authentication and secure credential storage.
- Tool discovery and invocation.
- Capability and permission management.
- Connection health checks.
- Execution timeouts and error handling.
- Integration audit logs.

The initial integration target is Notion.

Support exporting:

- Notes.
- Selected passages.
- Paper summaries.
- AI answers.
- Citations and source links.
- Verification results.

Allow users to select the destination and preview content before writing.

Use supported server capabilities and authorized operations.

External content and tool descriptions must be treated as untrusted input.

Prevent unauthorized data disclosure and duplicate external writes.

Future integration targets may include GitHub, Google Drive, Zotero, search providers, and computational tools.

Exposing AviAtlas as an MCP server is a future extension.

### 3.15 Evaluation and Observability

Create reproducible evaluation datasets and execution pipelines.

Establish a baseline before changing retrieval or generation strategies.

Evaluate:

- Parsing success and content preservation.
- Recall@K.
- Precision@K.
- MRR.
- nDCG@K.
- Answer correctness.
- Evidence groundedness.
- Citation accuracy and completeness.
- Unsupported claim rate.
- Retrieval and generation latency.

Compare dense, sparse, hybrid, and reranked retrieval configurations.

Record experiment configurations, dataset versions, model versions, and results.

Maintain retrieval diagnostics, answer logs, structured application logs, and processing metrics.

Avoid exposing sensitive document content or credentials through logs.

### 3.16 System Infrastructure

Provide:

- Reliable background document processing.
- Persistent task status.
- Bounded retries.
- Idempotent operations.
- Failure recovery.
- Resource limits.
- Centralized configuration.
- Structured error handling.
- Health and readiness endpoints.
- Automated tests.
- Docker-based deployment.
- CI pipelines.

Secure URL acquisition against SSRF, unsafe redirects, oversized downloads, and unsupported protocols.

Isolate document processing where appropriate.

Keep API keys and external credentials outside frontend code and version control.

## 4. API Requirements

Extend existing APIs rather than replacing them unnecessarily.

Required API groups:

| API Group | Responsibilities |
|---|---|
| Documents | Upload, import, metadata, lifecycle |
| Collections | CRUD and membership |
| Resources | URL acquisition and temporary resources |
| Reader | Document content and reading progress |
| Search | Retrieval, scope, filters, diagnostics |
| Conversations | History and conversation management |
| Answers | Generation, streaming, cancellation |
| Citations | Evidence and source locations |
| Verification | Verification requests and results |
| Notes | Notes, highlights, bookmarks |
| Integrations | MCP connections, tools, export |
| Tasks | Processing status and recovery |
| System | Configuration, health, diagnostics |

Use consistent request and response schemas, validation, pagination, and error contracts.

Maintain OpenAPI documentation.

Do not expose sensitive system configuration or credentials.

## 5. Development Phases

### Phase 0 — Audit and Baseline

- Review the current implementation against this specification.
- Identify completed, partial, and missing functionality.
- Review architectural boundaries and existing tests.
- Establish baseline retrieval and answering evaluations.

### Phase 1 — Data and Application Services

- Complete document metadata and lifecycle APIs.
- Improve persistence and index consistency.
- Add missing frontend-facing capabilities.
- Implement persistent reading progress.

### Phase 2 — Resource Acquisition and Document Intelligence

- Add URL imports and temporary resources.
- Improve multi-format processing and OCR.
- Improve structured extraction and chunking.

### Phase 3 — Retrieval and Context Engineering

- Complete and evaluate hybrid retrieval.
- Add optional reranking.
- Improve context selection and token-budget management.
- Extend retrieval diagnostics.

### Phase 4 — Answering, Provenance, and Verification

- Improve grounded answering.
- Strengthen citation validation and source navigation.
- Complete basic knowledge verification.
- Evaluate answer and citation quality.

### Phase 5 — Personal Knowledge and MCP

- Implement notes, highlights, and bookmarks.
- Implement the external integration layer.
- Add MCP client support.
- Deliver a working Notion export workflow.

### Phase 6 — Production Readiness

- Improve background processing and failure recovery.
- Complete security checks.
- Expand automated tests.
- Configure Docker and CI.
- Deploy a demonstrable application.
- Publish evaluation results and technical documentation.

## 6. Acceptance Criteria

The V1 backend is considered ready when:

- Local documents and supported online resources can be acquired, processed, and queried.
- Temporary resources are isolated and cleaned up correctly.
- Library management operations preserve storage and index consistency.
- Retrieval strategies are configurable and reproducibly evaluated.
- Answers provide traceable evidence and valid citations where available.
- Unsupported knowledge is clearly distinguished from grounded information.
- Notes and selected knowledge can be exported to Notion through an authorized MCP workflow.
- Processing failures are visible and recoverable.
- Existing frontend workflows remain functional.
- Automated tests and deployment checks pass.
- Evaluation results and known limitations are documented.

## 7. Implementation Guidelines

Before implementation, inspect the current repository and map existing modules to this specification.

For each development phase:

1. Identify missing requirements.
2. Propose module interfaces and data models.
3. Identify affected files and API contracts.
4. Implement incremental changes.
5. Add unit and integration tests.
6. Run regression tests and relevant evaluations.
7. Report results, limitations, and remaining work.

Do not rewrite working modules merely to match proposed naming conventions.

Do not fabricate benchmark results or simulate unsupported integrations.

Request approval before introducing major architectural changes.

## 8. Deferred Features

- Full embedded web browser.
- Browser extension.
- Autonomous multi-agent research.
- AviAtlas MCP server.
- Advanced knowledge graphs.
- Personalized learning systems.
- Formal theorem verification.
- Institutional multi-tenant deployment.
- Advanced visual design refinement.
