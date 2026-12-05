# AviAtlas — UI/UX Design Specification

**Version:** 0.1  
**Status:** Proposed  
**Scope:** Core frontend workspace

## 1. Design Objective

AviAtlas is an AI-powered personal knowledge library and scientific exploration workspace.

The interface should provide a clean, intuitive, and professional environment for organizing documents, reading scientific materials, discovering knowledge, and interacting with AI.

The design should emphasize readability, efficient navigation, visual consistency, and long-term usability.

## 2. Visual Identity

### 2.1 Design Style

**Modern Scientific Minimalism**

- Modern, minimal, and technology-oriented.
- Compact but uncluttered workspace.
- Neutral ivory backgrounds with subtle gray undertones.
- Deep ocean blue and ice blue accents.
- Thin borders, subtle shadows, and restrained animations.
- Modular panels with consistent spacing.
- Avoid excessive gradients, decorative elements, neon effects, and oversized typography.

### 2.2 Color Palette

Support two themes: Arctic Ivory and Deep Space.

| Token | Arctic Ivory (Light) | Deep Space (Dark) |
|---|---|---|
| Background | #F5F5F1 | #080F1C |
| Sidebar | #EEEFEA | #0C1625 |
| Surface | #FCFCFA | #111E30 |
| Border | #DFE3E5 | #263D56 |
| Primary | #284B63 | #68C4F8 |
| Accent | #4B91C4 | #68C4F8 |
| Text | #243340 | #DCE9F5 |
| Muted Text | #788692 | #8B9FB6 |
| Selected Surface | #E5EDF3 | #19334B |

Arctic Ivory should be the default theme. Avoid pure white application backgrounds and strongly yellowish cream colors.

### 2.3 Typography and Components

| Property | Specification |
|---|---|
| UI Font | Geist or Inter |
| Monospace Font | JetBrains Mono |
| Icons | Lucide |
| Border Radius | 6–10 px |
| Border Width | 1 px |
| Spacing | 4, 8, 12, 16, 24, 32 px |
| Animation | 150–250 ms |
| Theme | Light / Dark / System |

Use shared design tokens and reusable components rather than page-specific hardcoded styles.

## 3. Information Architecture

| Page | Route | Purpose | Priority |
|---|---|---|---|
| Home | `/` | Personal knowledge dashboard | P0 |
| Library | `/library` | Document and collection management | P0 |
| Document Reader | `/reader/:documentId` | Document reading and exploration | P0 |
| Discover | `/discover` | Knowledge retrieval and discovery | P0 |
| Assistant | `/assistant` | AI-powered knowledge interaction | P0 |
| Settings | `/settings` | Application configuration | P0 |
| Notebook | `/notebook` | Personal knowledge accumulation | Future |
| Connections | `/connections` | Knowledge relationships | Future |
| Learning | `/learning` | Structured learning workspace | Future |

The Document Reader is a shared destination accessible from other pages rather than a standalone global navigation item.

Knowledge verification should be integrated into the Reader and Assistant instead of becoming a separate top-level page.

## 4. Global Application Layout

### 4.1 Global Sidebar

Provide a persistent, collapsible navigation sidebar.

Primary navigation:

- Home
- Library
- Discover
- Assistant
- Notebook (Future)
- Connections (Future)
- Learning (Future)

Bottom navigation:

- Settings
- User profile, when account functionality is available.

The sidebar should support:

- Expanded mode with icons and labels.
- Collapsed mode with icons and tooltips.
- Clear active-page indicators.
- Persistent navigation state.
- Consistent placement across pages.

Future navigation items should be hidden or clearly marked as unavailable until implemented.

### 4.2 Global Header

The header should contain:

- AviAtlas branding.
- Sidebar toggle.
- Global search.
- AI Assistant shortcut.
- Context-dependent primary actions.
- Theme switching.

The global search should support keyboard activation through Cmd/Ctrl + K.

### 4.3 Main Workspace

- Use the remaining viewport space efficiently.
- Support page-specific layouts.
- Maintain consistent page titles, spacing, and component styles.
- Allow independent scrolling where appropriate.
- Prioritize desktop usability while supporting responsive layouts.

## 5. Page Specifications

### 5.1 Home

**Purpose:** Provide a central entry point for reading, organizing, and exploring knowledge.

**Layout:** Modular dashboard using a responsive grid.

| Section | Content |
|---|---|
| Overview | Document, collection, and note counts |
| Knowledge Assistant | Quick question input with knowledge scope selection |
| Continue Reading | Recently opened documents and reading progress |
| Recently Added | Recently uploaded documents |
| Collections | Collection names and document counts |
| Quick Actions | Upload document, create collection, create note |
| Recent Activity | Recent reading, notes, and AI conversations |

**Primary interactions:**

- Open a document and resume reading.
- Navigate to a collection.
- Upload a new document.
- Submit a question to the Assistant.
- Access recently used resources.

The homepage should prioritize actionable content over decorative statistics.

### 5.2 Library

**Purpose:** Organize and manage personal knowledge resources.

**Layout:**

- Page header and upload action.
- Collection navigation.
- Search, filtering, and sorting toolbar.
- Document list or grid.
- Optional document details panel.

**Document information:**

- Title
- Author, when available
- Document type
- Collection and tags
- Date added
- Reading progress
- Processing status

**Primary interactions:**

- Upload documents.
- Open documents in the Reader.
- Create and manage collections.
- Search document metadata.
- Filter and sort documents.
- Edit document metadata.
- Delete documents.
- Retry failed processing or reindex documents when supported.
- Switch between list and grid views.

Processing states must be clearly distinguishable, including pending, processing, ready, and failed.

### 5.3 Document Reader

**Purpose:** Enable focused reading and contextual knowledge exploration.

**Layout:**

| Region | Responsibility |
|---|---|
| Global Sidebar | Application navigation |
| Reader Toolbar | Document title, navigation, zoom, and reading controls |
| Left Panel | Table of contents, thumbnails, and document search |
| Center Panel | Original document viewer |
| Right Panel | AI Assistant, Notes, Highlights, and Sources |

Both auxiliary panels should be collapsible and resizable.

**Reading capabilities:**

- Render the original PDF.
- Navigate between pages.
- Zoom in and out.
- Fit page or width.
- Search document content.
- Select text.
- Restore the last reading position.
- Enter distraction-free reading mode.

**AI capabilities:**

- Ask questions about the current document.
- Ask questions about selected text.
- Explain concepts, equations, and passages.
- Display source citations.
- Navigate from citations to the corresponding document page.
- Highlight cited regions when bounding-box information is available.

**Annotation capabilities:**

- Highlight selected text.
- Create notes.
- Bookmark pages.
- Navigate to existing annotations.

The document itself must remain the visual focus. AI and annotation panels should support reading rather than interrupt it.

### 5.4 Discover

**Purpose:** Retrieve relevant knowledge across the library.

Unlike Library search, Discover searches document content rather than only document metadata.

**Layout:**

- Search input.
- Search scope and filters.
- Search results.
- Optional result preview.

**Search capabilities:**

- Keyword search.
- Semantic search.
- Hybrid search when supported.
- Search across documents and collections.
- Filter by document type, collection, and available metadata.

**Result information:**

- Relevant text passage.
- Source document.
- Page number.
- Section title, when available.
- Matching text highlights.

**Primary interactions:**

- Open the source document at the matching location.
- Ask the Assistant about a result.
- Refine the search scope.
- Preview retrieved content.

Retrieval scores and internal ranking details should be available through developer diagnostics rather than displayed by default.

### 5.5 Assistant

**Purpose:** Provide an independent workspace for AI-powered knowledge exploration.

**Layout:**

- Conversation history panel.
- Main conversation area.
- Knowledge scope selector.
- Message composer.
- Optional evidence and sources panel.

**Knowledge modes:**

| Mode | Scope |
|---|---|
| Document | Selected document |
| Library | Selected documents, collections, or entire library |
| Open Knowledge | Library and model knowledge |
| Research | External sources and tools — Future |

**Capabilities:**

- Create and manage conversations.
- Ask follow-up questions.
- Select knowledge scope.
- Display Markdown, code, tables, and mathematical equations.
- Stream responses when supported.
- Display source citations and evidence.
- Open cited documents in the Reader.
- Save useful answers to Notebook when available.
- Request knowledge verification when supported.

Clearly distinguish document-grounded information, model-generated explanations, external evidence, and computational results.

Never present unsupported information as verified knowledge.

### 5.6 Settings

**Purpose:** Manage application preferences and system configuration.

| Section | Content |
|---|---|
| Appearance | Theme, typography, and display preferences |
| Reading | Default reader settings |
| AI Models | Available providers and model configuration |
| Retrieval | Supported retrieval settings |
| Storage | Document storage and index management |
| Developer Tools | Retrieval Inspector, diagnostics, and system information |

Only expose configuration options supported by the backend.

Sensitive credentials must not be stored in frontend source code or exposed through client-side configuration.

## 6. Future Pages

### 6.1 Notebook

A personal knowledge workspace containing notes, highlights, bookmarks, and saved AI answers.

Preserve links to original documents and source locations.

### 6.2 Connections

A knowledge exploration workspace for concepts, relationships, related documents, and cross-disciplinary connections.

### 6.3 Learning

A structured learning workspace for learning goals, prerequisite knowledge, learning paths, exercises, and progress tracking.

These pages are outside the initial implementation scope.

## 7. Core User Flows

### Upload and Read

Home / Library → Upload Document → Processing → Open Reader → Read Document

### Contextual Question Answering

Reader → Select Text or Enter Question → AI Response → View Citation → Navigate to Source

### Knowledge Discovery

Discover → Enter Query → Select Scope → Review Results → Open Source Document

### Cross-Document Exploration

Home / Assistant → Select Knowledge Scope → Ask Question → Review Answer and Evidence → Open Cited Documents

### Knowledge Accumulation — Future

Reader / Assistant → Save Note or Highlight → Notebook → Revisit Original Source

## 8. Shared UI Components

Create reusable components for:

- Application shell and navigation
- Page headers and toolbars
- Cards and dashboard panels
- Document cards and document tables
- Collection selectors
- Search inputs and filters
- Processing status indicators
- Conversation messages and composers
- Citation and evidence displays
- Resizable panels
- Dialogs, dropdowns, and tooltips
- Empty states, loading states, and error states

Use a consistent component system throughout the application.

## 9. Interaction and Accessibility Requirements

- Provide clear hover, focus, selected, and disabled states.
- Support keyboard navigation.
- Maintain accessible text contrast.
- Provide loading feedback for asynchronous operations.
- Display meaningful empty states and actionable error messages.
- Confirm destructive operations.
- Preserve reading and navigation context where possible.
- Avoid unnecessary animations and layout shifts.
- Do not rely on color alone to communicate status.

## 10. Implementation Guidelines

- Review the existing frontend architecture before making changes.
- Preserve existing backend integration and working functionality.
- Reuse existing components where appropriate.
- Implement centralized theme tokens.
- Separate reusable components from page-specific components.
- Maintain clear routing and component boundaries.
- Avoid unnecessary dependencies and abstractions.
- Use actual backend data whenever available.
- Do not present mock data as real user data.
- Clearly identify functionality requiring additional backend support.
- Do not introduce unrelated backend changes without approval.

## 11. Implementation Order

| Phase | Scope |
|---|---|
| 1 | Design tokens, themes, global layout, navigation |
| 2 | Home dashboard |
| 3 | Library |
| 4 | Document Reader |
| 5 | Discover |
| 6 | Assistant |
| 7 | Settings |
| 8 | Accessibility, responsiveness, testing, and refinement |

Each phase should preserve the functionality implemented in previous phases.

## 12. Acceptance Criteria

The initial frontend implementation is complete when:

- All core pages share a consistent visual identity.
- Light and dark themes work across the application.
- Global navigation and page routing function correctly.
- Existing document upload, reading, retrieval, and question-answering workflows remain functional.
- Documents can be opened from relevant pages.
- Supported citations navigate to their source locations.
- Loading, empty, processing, and error states are handled.
- Unsupported features are clearly identified rather than simulated as functional.
- The interface is responsive, accessible, and maintainable.

