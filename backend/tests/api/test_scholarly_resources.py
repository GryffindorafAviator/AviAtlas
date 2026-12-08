"""DOI/arXiv references, citation-metadata landing pages, and Markdown/text URL imports."""
from contextlib import contextmanager
from io import BytesIO
from types import SimpleNamespace
from uuid import UUID

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aviatlas.acquisition.pdf import DownloadPolicy, PublicResourceDownloader
from aviatlas.acquisition.scholarly import citation_metadata, resolve_reference
from aviatlas.api.dependencies import Services, get_services
from aviatlas.api.main import app
from aviatlas.chunking.structured_chunker import StructuredChunker
from aviatlas.parsing.models import DocumentMetadata, ParsedDocument
from aviatlas.parsing.router import FormatRouter
from aviatlas.parsing.text_parser import parse_text
from aviatlas.services.documents import DocumentService
from aviatlas.services.qa import QuestionAnsweringService
from aviatlas.services.resources import ResourceService
from aviatlas.services.tasks import TaskService
from aviatlas.storage.keyword_index import SQLiteKeywordIndex
from aviatlas.storage.memory_vector_index import InMemoryVectorIndex
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository
from aviatlas.storage.task_repository import SQLiteTaskRepository

ABSTRACT = 'We study attention mechanisms for sequence transduction and report reproducible results. ' * 3
LANDING = f'''<!doctype html><html><head><title>Paper page</title>
<meta name="citation_title" content="  Attention   Is All You Need ">
<meta name="citation_author" content="Vaswani, Ashish"><meta name="citation_author" content="Shazeer, Noam">
<meta name="citation_author" content="Vaswani, Ashish">
<meta name="citation_doi" content="https://doi.org/10.48550/arXiv.1706.03762">
<meta name="citation_arxiv_id" content="1706.03762"><meta name="citation_date" content="2017/06/12">
<meta name="citation_conference_title" content="NeurIPS">
<meta name="citation_pdf_url" content="/pdf/1706.03762v7"></head>
<body><main><h1>Attention Is All You Need</h1><blockquote>{ABSTRACT}</blockquote></main></body></html>'''.encode()
PDF = b'%PDF-1.7\nfull text of the paper\n%%EOF'
PDF_TEXT = 'The Transformer relies entirely on attention. ' * 8


class FakePDFParser:
    """Stands in for Docling: the PDF's own extraction finds a different title and no authors."""
    def parse(self, path):
        parsed = parse_text(PDF_TEXT)
        parsed.metadata = DocumentMetadata(title='arXiv:1706.03762v7 [cs.CL]', source_format='pdf', page_count=1)
        return parsed


@pytest.fixture
def library(tmp_path, monkeypatch):
    repo = SQLiteDocumentRepository(tmp_path / 'documents.sqlite3')
    vectors, keywords = InMemoryVectorIndex(), SQLiteKeywordIndex(repo)
    router = FormatRouter(FakePDFParser)
    embedder = SimpleNamespace(model_name='test', encode=lambda texts: np.array([[1., 0.] for _ in texts]))
    docs = DocumentService(repo, vectors, tmp_path / 'uploads', lambda: router, StructuredChunker(), embedder, keywords)
    tasks = TaskService(docs, SQLiteTaskRepository(repo), max_attempts=1)
    monkeypatch.setattr(tasks, 'start', lambda: None)
    # url -> (status, content type, body, extra headers)
    pages = {}
    calls = []

    class Transport:
        @contextmanager
        def open(self, target, address, **kwargs):
            calls.append(target.url)
            status, mime, body, headers = pages.get(target.url, (404, 'text/html', b'', {}))
            stream = BytesIO(body)
            headers = {'Content-Type': mime, **headers}
            yield SimpleNamespace(status=status, getheader=headers.get, read1=stream.read)

    resources = ResourceService(docs, PublicResourceDownloader(DownloadPolicy(), resolver=lambda *a: ['93.184.216.34'],
                                                                transport=Transport()))
    qa = QuestionAnsweringService(repo, None, None)
    services = Services(docs, qa, tasks=tasks, resources=resources)
    app.dependency_overrides[get_services] = lambda: services
    try:
        with TestClient(app) as http:
            yield SimpleNamespace(http=http, docs=docs, tasks=tasks, pages=pages, calls=calls)
    finally:
        app.dependency_overrides.pop(get_services, None)


def imported(s, url, **body):
    response = s.http.post('/api/v1/resources/import', json={'url': url, **body})
    assert response.status_code == 202, response.text
    document = response.json()['document_id']
    assert s.tasks.run_document(UUID(document))
    return s.http.get(f'/api/v1/documents/{document}').json()


def test_reference_shorthands_resolve_to_landing_pages():
    assert resolve_reference(' doi:10.1145/3442188.3445922 ') == 'https://doi.org/10.1145/3442188.3445922'
    assert resolve_reference('10.1000/xyz<1>') == 'https://doi.org/10.1000/xyz%3C1%3E'
    assert resolve_reference('arXiv:1706.03762v7') == 'https://arxiv.org/abs/1706.03762v7'
    assert resolve_reference('https://arxiv.org/pdf/1706.03762.pdf') == 'https://arxiv.org/abs/1706.03762'
    assert resolve_reference('https://arxiv.org/abs/hep-th/9901001') == 'https://arxiv.org/abs/hep-th/9901001'
    assert resolve_reference('https://example.org/10.1000/x') == 'https://example.org/10.1000/x'


def test_citation_metadata_reads_highwire_tags_only_from_scholarly_pages():
    citation = citation_metadata(LANDING, base_url='https://arxiv.org/abs/1706.03762')
    assert citation.title == 'Attention Is All You Need'
    assert citation.authors == ['Vaswani, Ashish', 'Shazeer, Noam']
    assert citation.doi == '10.48550/arXiv.1706.03762' and citation.arxiv_id == '1706.03762'
    assert citation.published == '2017/06/12' and citation.venue == 'NeurIPS'
    assert citation.pdf_url == 'https://arxiv.org/pdf/1706.03762v7'
    assert citation_metadata(b'<html><head><title>Blog</title></head><body>x</body></html>', base_url='https://a.example/') is None
    unsafe = citation_metadata(b'<meta name="citation_title" content="T"><meta name="citation_pdf_url" content="javascript:alert(1)">',
                               base_url='https://a.example/')
    assert unsafe.title == 'T' and unsafe.pdf_url is None


def test_arxiv_reference_imports_the_pdf_with_publisher_metadata(library):
    s = library
    s.pages['https://arxiv.org/abs/1706.03762'] = (200, 'text/html; charset=utf-8', LANDING, {})
    s.pages['https://arxiv.org/pdf/1706.03762v7'] = (200, 'application/pdf', PDF, {})
    doc = imported(s, 'arXiv:1706.03762')
    assert s.calls == ['https://arxiv.org/abs/1706.03762', 'https://arxiv.org/pdf/1706.03762v7']
    assert doc['status'] == 'indexed' and doc['source_format'] == 'pdf'
    # Publisher metadata wins over the PDF's own guess; the user's edits win over both.
    assert doc['title'] == 'Attention Is All You Need'
    assert doc['authors'] == ['Vaswani, Ashish', 'Shazeer, Noam']
    assert doc['source_url'] == 'https://arxiv.org/abs/1706.03762'
    assert doc['landing_url'] == 'https://arxiv.org/abs/1706.03762'
    assert doc['resolved_url'] == 'https://arxiv.org/pdf/1706.03762v7'
    assert doc['publication'] == {'doi': '10.48550/arXiv.1706.03762', 'arxiv_id': '1706.03762', 'published': '2017/06/12',
                                  'venue': 'NeurIPS', 'landing_url': 'https://arxiv.org/abs/1706.03762',
                                  'pdf_url': 'https://arxiv.org/pdf/1706.03762v7'}
    s.http.patch(f"/api/v1/documents/{doc['document_id']}", json={'title': 'My notes on attention'})
    assert s.http.post(f"/api/v1/documents/{doc['document_id']}/process").status_code == 202
    assert s.tasks.run_document(UUID(doc['document_id']))
    again = s.http.get(f"/api/v1/documents/{doc['document_id']}").json()
    assert again['title'] == 'My notes on attention' and again['authors'] == ['Vaswani, Ashish', 'Shazeer, Noam']
    # The same paper through its PDF link or landing page is a duplicate.
    for alias in ('https://arxiv.org/pdf/1706.03762', 'https://arxiv.org/abs/1706.03762'):
        assert s.http.post('/api/v1/resources/import', json={'url': alias}).status_code == 409


def test_doi_follows_redirect_and_inaccessible_pdf_falls_back_to_landing_page(library):
    s = library
    s.pages['https://doi.org/10.1000/paper'] = (302, 'text/html', b'', {'Location': 'https://publisher.example/article/1'})
    landing = LANDING.replace(b'/pdf/1706.03762v7', b'/pdf/1').replace(b'citation_doi', b'citation_other')
    s.pages['https://publisher.example/article/1'] = (200, 'text/html', landing, {})
    s.pages['https://publisher.example/pdf/1'] = (403, 'text/html', b'Subscribe', {})
    doc = imported(s, '10.1000/paper')
    assert doc['status'] == 'indexed' and doc['source_format'] == 'html'
    assert doc['title'] == 'Attention Is All You Need' and doc['source_url'] == 'https://doi.org/10.1000/paper'
    assert doc['landing_url'] == 'https://publisher.example/article/1'
    assert doc['publication']['doi'] == '10.1000/paper'  # not on the page; imported by this DOI
    assert any('full-text PDF could not be downloaded (Remote resource returned HTTP 403' in w for w in doc['extraction_warnings'])
    assert s.http.get(f"/api/v1/documents/{doc['document_id']}/content").json()['blocks']


def test_inaccessible_pdf_and_no_article_text_is_rejected_without_a_record(library):
    s = library
    s.pages['https://publisher.example/a'] = (200, 'text/html', b'''<html><head>
        <meta name="citation_title" content="Paywalled"><meta name="citation_pdf_url" content="/a.pdf"></head>
        <body><p>Sign in</p></body></html>''', {})
    s.pages['https://publisher.example/a.pdf'] = (401, 'text/html', b'', {})
    response = s.http.post('/api/v1/resources/import', json={'url': 'https://publisher.example/a'})
    assert response.status_code == 400
    assert 'not publicly downloadable' in response.json()['detail']
    assert s.http.get('/api/v1/documents').json()['total'] == 0


def test_markdown_and_text_urls_import(library):
    s = library
    s.pages['https://raw.example/docs/guide.md'] = (200, 'text/plain; charset=utf-8',
                                                    '# Guide\n\nInstall the package and run the tests.\n\n```\npip install x\n```'.encode(), {})
    s.pages['https://raw.example/notes'] = (200, 'text/markdown', '# Notes\n\nA paragraph of notes.'.encode(), {})
    s.pages['https://raw.example/readme.txt'] = (200, 'application/octet-stream', '第一段。\n\n第二段。'.encode('gb18030'), {})
    s.pages['https://raw.example/blank.txt'] = (200, 'text/plain', b'\n  \n', {})
    s.pages['https://raw.example/binary.txt'] = (200, 'text/plain', b'\x00\x01', {})
    guide = imported(s, 'https://raw.example/docs/guide.md')
    assert guide['source_format'] == 'markdown' and guide['title'] == 'Guide' and guide['filename'] == 'guide.md'
    blocks = s.http.get(f"/api/v1/documents/{guide['document_id']}/content").json()['blocks']
    assert [b['type'] for b in blocks] == ['heading', 'paragraph', 'code']
    assert imported(s, 'https://raw.example/notes')['source_format'] == 'markdown'
    text = imported(s, 'https://raw.example/readme.txt')
    assert text['source_format'] == 'text' and text['status'] == 'indexed'
    for url, detail in (('https://raw.example/blank.txt', 'empty'), ('https://raw.example/binary.txt', 'not a text file')):
        response = s.http.post('/api/v1/resources/import', json={'url': url})
        assert response.status_code == 400 and detail in response.json()['detail']


def test_text_resources_have_their_own_size_limit(library):
    s = library
    s.pages['https://raw.example/big.txt'] = (200, 'text/plain', b'a' * (2 * 1024 * 1024 + 1), {})
    assert s.http.post('/api/v1/resources/import', json={'url': 'https://raw.example/big.txt'}).status_code == 413
