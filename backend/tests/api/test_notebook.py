"""Notebook items (highlights, notes, bookmarks, saved answers) and their export to Notion
through the MCP workflow, against a local fake Notion server."""
import json
import sys
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace as N
from uuid import UUID, uuid4

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.main import app
from aviatlas.chunking.greedy_chunker import GreedyChunker
from aviatlas.integrations.config import ServerConfig
from aviatlas.integrations.notion import Notion
from aviatlas.integrations.tools import ToolRunner
from aviatlas.parsing.models import Block, BlockType, BoundingBox, DocumentMetadata, ParsedDocument, ProvenanceItem
from aviatlas.retrieval.dense import DenseRetriever
from aviatlas.retrieval.embedding import SentenceTransformerEmbedder
from aviatlas.retrieval.hybrid import HybridRetriever
from aviatlas.retrieval.keyword import KeywordRetriever
from aviatlas.services.collections import CollectionService
from aviatlas.services.conversations import ConversationService
from aviatlas.services.documents import DocumentService
from aviatlas.services.exports import ExportService
from aviatlas.services.notes import NoteService
from aviatlas.services.qa import QuestionAnsweringService, SearchService
from aviatlas.services.scope import ScopeResolver
from aviatlas.services.verification import VerificationService
from aviatlas.storage.collection_repository import SQLiteCollectionRepository
from aviatlas.storage.conversation_repository import SQLiteConversationRepository
from aviatlas.storage.integration_repository import SQLiteIntegrationRepository
from aviatlas.storage.keyword_index import SQLiteKeywordIndex
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex
from aviatlas.storage.note_repository import SQLiteNoteRepository
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
from aviatlas.storage.verification_repository import SQLiteVerificationRepository

FAKE_SERVER = Path(__file__).parents[1] / "integrations" / "fake_notion_server.py"
TEXT = ("Attention is all you need.\n\nThe big Transformer reaches a BLEU score of 28.4 on WMT 2014 "
        "English-to-German.\n\nTraining took 3.5 days on eight GPUs.")
PAGE = "1c2f0e3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a"


class Encoder:
    def encode(self, texts, **kwargs):
        rows = [[float('bleu' in t.lower()), .1] for t in texts]
        return np.array([np.array(r) / np.linalg.norm(r) for r in rows])


class Answerer:
    reply = 'The big Transformer reaches 28.4 BLEU [1].\n\n- Trained for **3.5 days** [1].'

    def model_label(self):
        return 'test/model'

    def generate(self, question, sources, **kwargs):
        return self.reply

    def stream(self, question, sources, **kwargs):
        yield self.reply

    def condense(self, question, history):
        return question

    def judge(self, instructions, payload):
        return json.dumps({'results': [{'claim': 1, 'verdict': 'supported',
                                        'evidence': [{'citation': 1, 'quote': 'BLEU score of 28.4'}]}]})


def parse_file(path):
    """One block per paragraph, paragraph n on page n."""
    return ParsedDocument(metadata=DocumentMetadata(page_count=3), blocks=[
        Block(id=uuid4(), type=BlockType.PARAGRAPH, order=i, content=text,
              provenance=[ProvenanceItem(page_number=i + 1, bbox=BoundingBox(x0=.1, y0=.2, x1=.9, y1=.3))])
        for i, text in enumerate(path.read_text().split('\n\n'))])


@pytest.fixture
def lib(tmp_path, monkeypatch):
    monkeypatch.setenv("TEST_NOTION_TOKEN", "secret-token")
    monkeypatch.setenv("FAKE_NOTION_STATE", str(tmp_path / "notion.json"))
    repo = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    collections = CollectionService(SQLiteCollectionRepository(repo))
    vectors, embedder, keywords = InMemoryVectorIndex(), SentenceTransformerEmbedder('test', Encoder()), SQLiteKeywordIndex(repo)
    docs = DocumentService(repo, vectors, tmp_path / 'uploads', lambda: N(parse=parse_file), GreedyChunker(), embedder, keywords)
    retriever = HybridRetriever(DenseRetriever(repo, embedder, vectors), KeywordRetriever(repo, keywords))
    resolver = ScopeResolver(repo, collections)
    answerer = Answerer()
    conversations = ConversationService(SQLiteConversationRepository(repo), retriever, answerer, resolver)
    verification = VerificationService(conversations, SQLiteVerificationRepository(repo), answerer)
    notes = NoteService(SQLiteNoteRepository(repo), repo, conversations, verification)
    records = SQLiteIntegrationRepository(repo)
    config = ServerConfig(name="notion", label="Notion", command=sys.executable, args=(str(FAKE_SERVER),),
                          env_refs={"NOTION_TOKEN": "TEST_NOTION_TOKEN", "FAKE_NOTION_STATE": "FAKE_NOTION_STATE"},
                          allowed_tools=frozenset({"API-get-self", "API-post-search", "API-post-page", "API-patch-block-children"}),
                          write_tools=frozenset({"API-post-page", "API-patch-block-children"}), timeout_seconds=10)
    runner = ToolRunner({"notion": config}, records)
    services = Services(docs, QuestionAnsweringService(repo, retriever, answerer, resolver), collections,
                        SearchService(retriever, resolver), conversations, verification=verification,
                        notes=notes, integrations=runner, exports=ExportService(notes, Notion(runner), records))
    app.dependency_overrides[get_services] = lambda: services
    with TestClient(app) as http:
        record = docs.upload('paper.pdf', BytesIO(TEXT.encode()))
        docs.parse(record.id)
        yield N(http=http, docs=docs, repo=repo, doc=str(record.id), state=tmp_path / "notion.json")
    app.dependency_overrides.pop(get_services, None)


def add(lib, **body):
    response = lib.http.post('/api/v1/notes', json=body)
    assert response.status_code == 201, response.text
    return response.json()


def saved_answer(lib):
    cid = lib.http.post('/api/v1/conversations', json={}).json()['conversation_id']
    body = lib.http.post(f'/api/v1/conversations/{cid}/messages', json={'question': 'What BLEU score?'}).text
    message = json.loads(body.strip().split('\n\n')[-1].split('\n', 1)[1].removeprefix('data: '))['message']
    lib.http.post(f"/api/v1/conversations/{cid}/messages/{message['message_id']}/verification")
    return cid, message


def test_highlight_is_anchored_across_blocks_and_follows_reprocessing(lib):
    # A PDF selection: different whitespace, a hyphenated line break, across two paragraphs.
    note = add(lib, kind='highlight', document_id=lib.doc, page_number=1,
               text='all you need. The big Trans-\nformer reaches', comment='Key claim')
    assert note['source_status'] == 'current' and len(note['block_ids']) == 2
    assert note['page_range'] == [1, 2] and note['provenance'][0]['bbox']['x0'] == .1
    assert note['document_name'] == 'paper.pdf' and note['comment'] == 'Key claim'
    lib.docs.parse(UUID(lib.doc))
    moved = lib.http.get(f"/api/v1/notes/{note['id']}").json()
    assert moved['source_status'] == 'relocated' and moved['block_ids'] != note['block_ids']
    lib.repo.get(UUID(lib.doc)).filepath.write_text('Different text.\n\nNothing here.')
    lib.docs.parse(UUID(lib.doc))
    gone = lib.http.get(f"/api/v1/notes/{note['id']}").json()
    assert gone['source_status'] == 'outdated' and gone['text'] == note['text'] and gone['page_number'] == 1
    lib.http.delete(f'/api/v1/documents/{lib.doc}')
    kept = lib.http.get(f"/api/v1/notes/{note['id']}").json()
    assert kept['source_status'] == 'missing' and kept['document_name'] == 'paper.pdf'


def test_note_validation_and_editing(lib):
    unanchored = add(lib, kind='highlight', document_id=lib.doc, text='Text that is not in the document')
    assert unanchored['source_status'] == 'unanchored' and unanchored['block_ids'] == []
    for body in [{'kind': 'highlight', 'document_id': lib.doc}, {'kind': 'note'},
                 {'kind': 'bookmark', 'document_id': lib.doc}, {'kind': 'bookmark', 'document_id': lib.doc, 'page_number': 9},
                 {'kind': 'answer'}, {'kind': 'note', 'comment': 'x', 'tags': ['t' * 51]}]:
        assert lib.http.post('/api/v1/notes', json=body).status_code == 400, body
    assert lib.http.post('/api/v1/notes', json={'kind': 'bookmark', 'document_id': str(uuid4()), 'page_number': 1}).status_code == 404
    mark = add(lib, kind='bookmark', document_id=lib.doc, page_number=3, position=.5, comment='Results')
    free = add(lib, kind='note', comment='Read the appendix', tags=['todo', 'todo', ' later '])
    assert free['tags'] == ['todo', 'later'] and free['document_id'] is None
    edited = lib.http.patch(f"/api/v1/notes/{free['id']}", json={'tags': ['done']}).json()
    assert edited['tags'] == ['done'] and edited['comment'] == 'Read the appendix'
    assert lib.http.patch(f"/api/v1/notes/{free['id']}", json={'comment': None}).status_code == 400
    assert lib.http.patch(f"/api/v1/notes/{free['id']}", json={}).status_code == 422
    listed = lib.http.get('/api/v1/notes', params={'kind': 'bookmark'}).json()
    assert listed['total'] == 1 and listed['items'][0]['id'] == mark['id']
    assert lib.http.get('/api/v1/notes', params={'document_id': lib.doc}).json()['total'] == 2
    assert lib.http.delete(f"/api/v1/notes/{mark['id']}").status_code == 204
    assert lib.http.delete(f"/api/v1/notes/{mark['id']}").status_code == 404


def test_saved_answer_keeps_a_snapshot_and_the_newest_verification(lib):
    cid, message = saved_answer(lib)
    body = {'kind': 'answer', 'conversation_id': cid, 'message_id': message['message_id']}
    saved = add(lib, **body)
    assert saved['answer']['question'] == 'What BLEU score?' and saved['answer']['content'] == Answerer.reply
    assert saved['answer']['sources'][0]['citation'] == 1 and saved['answer']['verification']['claims']
    assert saved['document_id'] == lib.doc
    assert add(lib, **body)['id'] == saved['id']  # saved once
    user = lib.http.get(f'/api/v1/conversations/{cid}').json()['messages'][0]['message_id']
    assert lib.http.post('/api/v1/notes', json={**body, 'message_id': user}).status_code == 404
    lib.http.delete(f'/api/v1/conversations/{cid}')
    kept = lib.http.get(f"/api/v1/notes/{saved['id']}").json()
    assert kept['answer']['content'] == Answerer.reply and kept['answer']['verification']


def test_export_previews_writes_and_does_not_duplicate(lib):
    status = lib.http.post('/api/v1/integrations/notion/check').json()
    assert status['state'] == 'connected' and status['account'] == 'AviAtlas test'
    assert lib.http.get('/api/v1/exports/notion/destinations', params={'query': 'reading'}).json()['items'][0]['id'] == PAGE
    highlight = add(lib, kind='highlight', document_id=lib.doc, text='BLEU score of 28.4', comment='Main result')
    mark = add(lib, kind='bookmark', document_id=lib.doc, page_number=3)
    cid, message = saved_answer(lib)
    answer = add(lib, kind='answer', conversation_id=cid, message_id=message['message_id'])
    ids = [highlight['id'], mark['id'], answer['id']]
    preview = lib.http.post('/api/v1/exports/notion/preview', json={'note_ids': ids, 'destination_id': PAGE}).json()
    md = preview['markdown']
    assert md.startswith('# Notes on paper.pdf\n') and '> BLEU score of 28.4\n\np. 2\n\nMain result' in md
    assert '- Bookmark: p. 3' in md and '## What BLEU score?' in md and '- Trained for 3.5 days [1].' in md
    assert '- [1] paper.pdf, pp. 1–3' in md and '2 claim(s) checked on ' in md and '- unverified: Trained for 3.5 days [1].' in md and preview['duplicate'] is None
    request = {'note_ids': ids, 'destination_id': PAGE, 'content_hash': preview['content_hash']}
    first = lib.http.post('/api/v1/exports/notion', json=request).json()
    assert first['written'] and first['export']['status'] == 'completed'
    pages = json.loads(lib.state.read_text())['pages']
    page = pages[first['export']['page_id']]
    assert page['parent'] == {'page_id': PAGE}
    assert page['properties']['title'][0]['text']['content'] == 'Notes on paper.pdf'
    assert len(page['children']) == preview['block_count'] == first['export']['total_blocks']
    assert {'type': 'text', 'text': {'content': 'BLEU score of 28.4'}} in page['children'][2]['quote']['rich_text']
    again = lib.http.post('/api/v1/exports/notion', json=request).json()
    assert not again['written'] and again['export']['id'] == first['export']['id'] and len(json.loads(lib.state.read_text())['pages']) == 1
    shown = lib.http.post('/api/v1/exports/notion/preview', json={'note_ids': ids, 'destination_id': PAGE}).json()
    assert shown['duplicate']['page_url'] == first['export']['page_url']
    assert lib.http.post('/api/v1/exports/notion', json={**request, 'allow_duplicate': True}).json()['written']
    lib.http.patch(f"/api/v1/notes/{highlight['id']}", json={'comment': 'Changed'})
    changed = lib.http.post('/api/v1/exports/notion', json=request)
    assert changed.status_code == 409 and 'Preview again' in changed.json()['detail']
    events = lib.http.get('/api/v1/integrations/audit/events').json()
    assert {e['tool'] for e in events['items']} >= {'API-get-self', 'API-post-search', 'API-post-page'}
    assert 'BLEU' not in json.dumps(events)  # the audit log keeps no content
    assert lib.http.get('/api/v1/exports').json()['total'] == 2


def test_long_export_resumes_after_a_failure(lib):
    ids = [add(lib, kind='note', comment=f'Note {i}')['id'] for i in range(150)]
    preview = lib.http.post('/api/v1/exports/notion/preview', json={'note_ids': ids}).json()
    assert preview['block_count'] == 152 and preview['title'] == 'AviAtlas notes'
    lib.state.write_text(json.dumps({'pages': {}, 'fail_append': 1}))
    request = {'note_ids': ids, 'destination_id': PAGE, 'content_hash': preview['content_hash']}
    failed = lib.http.post('/api/v1/exports/notion', json=request)
    assert failed.status_code == 502 and 'export again to finish' in failed.json()['detail']
    history = lib.http.get('/api/v1/exports').json()['items'][0]
    assert history['status'] == 'failed' and history['written_blocks'] == 100
    done = lib.http.post('/api/v1/exports/notion', json=request).json()
    assert done['written'] and done['export']['id'] == history['id'] and done['export']['status'] == 'completed'
    pages = json.loads(lib.state.read_text())['pages']
    assert len(pages) == 1 and len(next(iter(pages.values()))['children']) == 152


def test_export_input_is_checked(lib):
    note = add(lib, kind='note', comment='x')
    preview = lib.http.post('/api/v1/exports/notion/preview', json={'note_ids': [note['id']]}).json()
    bad = {'note_ids': [note['id']], 'content_hash': preview['content_hash']}
    assert lib.http.post('/api/v1/exports/notion', json={**bad, 'destination_id': 'javascript:alert(1)'}).status_code == 400
    assert lib.http.post('/api/v1/exports/notion/preview', json={'note_ids': [str(uuid4())]}).status_code == 404
    assert lib.http.post('/api/v1/exports/notion/preview', json={'note_ids': []}).status_code == 422
    assert lib.http.get('/api/v1/integrations/zotero/tools').status_code == 404
