"""Imported HTML snapshots traverse real parsing, chunking, indexing and citations."""
from contextlib import contextmanager
from hashlib import sha256
from io import BytesIO
from types import SimpleNamespace
from uuid import UUID

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aviatlas.acquisition.pdf import DownloadPolicy, PublicResourceDownloader
from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.main import app
from aviatlas.chunking.structured_chunker import StructuredChunker
from aviatlas.parsing.router import FormatRouter
from aviatlas.retrieval.dense import DenseRetriever
from aviatlas.retrieval.hybrid import HybridRetriever
from aviatlas.retrieval.keyword import KeywordRetriever
from aviatlas.services.documents import DocumentService
from aviatlas.services.qa import QuestionAnsweringService, SearchService
from aviatlas.services.resources import ResourceService
from aviatlas.services.tasks import TaskService
from aviatlas.storage.keyword_index import SQLiteKeywordIndex
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
from aviatlas.storage.task_repository import SQLiteTaskRepository

TEXT = 'Quantum energy is measured by experiments and provides reproducible physical evidence. ' * 6
URL = 'https://papers.example/posts/quantum'
HTML = f'''<!doctype html><html><head><meta name="author" content="Ada"></head><body>
<nav>UNRELATED NAVIGATION</nav><article><h1 id="quantum">Quantum article</h1>
<h2 id="energy">Energy evidence</h2><p>{TEXT}<a href="../references">References</a></p>
<ul><li>First experiment</li><li>Second experiment</li></ul><pre>energy = 2\nprint(energy)</pre>
<div class="ad-container">BUY AN ADVERTISEMENT</div><img src="http://127.0.0.1/tracker">
<script src="http://127.0.0.1/run.js">BAD SCRIPT</script></article></body></html>'''.encode()


@pytest.fixture
def library(tmp_path, monkeypatch):
    repo = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    vectors, keywords = InMemoryVectorIndex(), SQLiteKeywordIndex(repo)
    router = FormatRouter(lambda: pytest.fail('HTML must not instantiate Docling'))
    embedder = SimpleNamespace(model_name='test', encode=lambda texts: np.array([[1., 0.] for _ in texts]))
    docs = DocumentService(repo, vectors, tmp_path / 'uploads', lambda: router,
                           StructuredChunker(), embedder, keywords)
    tasks = TaskService(docs, SQLiteTaskRepository(repo), max_attempts=1)
    monkeypatch.setattr(tasks, 'start', lambda: None)
    network = SimpleNamespace(calls=[], body=HTML, mime='text/html; charset=utf-8', status=200, headers={})
    class Transport:
        @contextmanager
        def open(self, target, address, **kwargs):
            network.calls.append(target.url)
            stream = BytesIO(network.body)
            headers = {'Content-Type': network.mime, **network.headers}
            try:
                yield SimpleNamespace(status=network.status, getheader=headers.get, read1=stream.read)
            finally:
                stream.close()
    resources = ResourceService(docs, PublicResourceDownloader(DownloadPolicy(),
                                resolver=lambda *args: ['93.184.216.34'], transport=Transport()))
    retrieval = HybridRetriever(DenseRetriever(repo, embedder, vectors), KeywordRetriever(repo, keywords))
    qa = QuestionAnsweringService(repo, retrieval, SimpleNamespace(generate=lambda *args, **kwargs: 'Quantum evidence [1].'))
    services = Services(docs, qa, search=SearchService(retrieval, qa.resolver), tasks=tasks, resources=resources)
    app.dependency_overrides[get_services] = lambda: services
    try:
        with TestClient(app) as http:
            yield SimpleNamespace(http=http, docs=docs, tasks=tasks, network=network, repo=repo)
    finally:
        app.dependency_overrides.pop(get_services, None)


def acquire(s):
    response = s.http.post('/api/v1/resources/import', json={'url': URL})
    assert response.status_code == 202, response.text
    return response.json()


def test_html_snapshot_processing_reader_links_and_source_aware_answers(library):
    s = library
    imported = acquire(s)
    doc, task = imported['document_id'], UUID(imported['task_id'])
    assert s.tasks.run(task)
    detail = s.http.get(f'/api/v1/documents/{doc}').json()
    assert detail['status'] == 'indexed' and detail['source_format'] == 'html'
    assert detail['title'] == 'Quantum article' and detail['authors'] == ['Ada']
    assert detail['source_url'] == detail['resolved_url'] == URL
    assert detail['sha256'] == sha256(HTML).hexdigest()
    assert detail['extraction_strategy'] == 'semantic-html-v1'
    assert detail['extraction_warnings'] == []
    original = s.http.get(f'/api/v1/documents/{doc}/file')
    assert original.content == HTML
    assert original.headers['content-type'] == 'application/octet-stream'
    assert original.headers['content-disposition'].startswith('attachment;')
    assert original.headers['x-content-type-options'] == 'nosniff'
    content = s.http.get(f'/api/v1/documents/{doc}/content').json()['blocks']
    assert [b['heading_level'] for b in content if b['type'] == 'heading'] == [1, 2]
    prose = next(b for b in content if b['content'].startswith('Quantum energy'))
    assert prose['source_anchor'] == 'energy'
    assert prose['links'] == [{'text': 'References', 'url': 'https://papers.example/references'}]
    assert any(b['type'] == 'code' and b['content'] == 'energy = 2\nprint(energy)' for b in content)
    assert any(b['type'] == 'list_item' for b in content)
    all_text = '\n'.join(b['content'] for b in content)
    assert 'NAVIGATION' not in all_text and 'ADVERTISEMENT' not in all_text and 'BAD SCRIPT' not in all_text
    assert s.network.calls == [URL]  # no scripts/images/links were fetched
    result = s.http.post('/api/v1/documents/ask', json={'document_id': doc, 'question': 'What is quantum energy?'}).json()
    assert result['sources'] and result['sources'][0]['source_url'] == URL
    assert 'energy' in result['sources'][0]['source_anchors']
    assert result['sources'][0]['block_ids']
    assert s.http.get('/api/v1/documents', params={'source_format': 'html'}).json()['total'] == 1
    reopened = SQLiteDocumentRepository(s.repo.database_path).get(doc)
    assert reopened.metadata['extraction_strategy'] == 'semantic-html-v1'
    assert any(b.links and b.source_anchor == 'energy' for b in reopened.blocks)


def test_reprocess_preserves_snapshot_encoding_user_metadata_and_provenance(library):
    s = library
    text = '中文知识保持字符和段落，来源链接不能丢失。' * 12
    s.network.body = f'<article><h1>中文知识</h1><p id="evidence">{text}</p></article>'.encode('gb18030')
    s.network.mime = 'text/html; charset=gb18030'
    imported = acquire(s)
    doc = UUID(imported['document_id'])
    s.tasks.run(UUID(imported['task_id']))
    assert s.docs.get(doc).title == '中文知识'
    s.docs.update_metadata(doc, {'title': 'My title', 'authors': ['Reader']})
    s.docs.parse(doc)
    kept = s.docs.get(doc)
    assert kept.title == 'My title' and kept.metadata['authors'] == ['Reader']
    assert text in '\n'.join(b.content for b in kept.blocks)
    assert kept.metadata['source_url'] == URL
    assert kept.filepath.read_bytes() == s.network.body
    assert kept.processing_version == 2


@pytest.mark.parametrize('body', [b'<html><head><title>Login</title></head><body><form>Sign in</form></body></html>',
                                 b'<html><body><div id="app"></div><script>render()</script></body></html>',
                                 b'<html><body><nav>menu</nav></body></html>'])
def test_non_articles_do_not_create_documents_or_tasks(library, body):
    s = library
    s.network.body = body
    assert s.http.post('/api/v1/resources/import', json={'url': URL}).status_code == 400
    assert s.repo.all_records() == [] and s.tasks.repository.list()[1] == 0


def test_html_download_limit_applies_before_persistence(library):
    s = library
    s.network.headers['Content-Length'] = str(2 * 1024 * 1024 + 1)
    assert s.http.post('/api/v1/resources/import', json={'url': URL}).status_code == 413
    assert s.repo.all_records() == [] and s.tasks.repository.list()[1] == 0


def test_local_html_upload_uses_safe_file_response_and_parser(library):
    s = library
    response = s.http.post('/api/v1/documents/upload', files={'file': ('notes.html', HTML)})
    assert response.status_code == 200, response.text
    imported = response.json()
    s.tasks.run(UUID(imported['task_id']))
    record = s.docs.get(UUID(imported['document_id']))
    assert record.status == 'indexed' and record.title == 'Quantum article'
    assert record.metadata['source_format'] == 'html'
    assert s.network.calls == []


def test_html_redirect_to_private_address_is_blocked(library):
    s = library
    s.network.status = 302
    s.network.headers['Location'] = 'https://127.0.0.1/private'
    response = s.http.post('/api/v1/resources/import', json={'url': URL})
    assert response.status_code == 400
    assert s.network.calls == [URL]
    assert s.repo.all_records() == []


def test_html_without_mime_is_detected_and_keeps_original_bytes(library):
    s = library
    s.network.mime = ''
    imported = acquire(s)
    assert s.docs.get(UUID(imported['document_id'])).metadata['source_format'] == 'html'
    assert s.docs.get(UUID(imported['document_id'])).filepath.read_bytes() == HTML


def test_fallback_extraction_warning_is_visible_in_document_summary(library):
    s = library
    s.network.body = f'<html><head><title>Fallback article</title></head><body><p>{TEXT}</p></body></html>'.encode()
    imported = acquire(s)
    s.tasks.run(UUID(imported['task_id']))
    detail = s.http.get('/api/v1/documents/' + imported['document_id']).json()
    assert detail['status'] == 'indexed'
    assert any('heuristic' in warning for warning in detail['extraction_warnings'])
