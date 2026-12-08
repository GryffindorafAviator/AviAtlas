"""Scholarly references: DOI/arXiv shorthand and publisher landing-page citation metadata.

Landing pages of most publishers, preprint servers and repositories (arXiv, ACL Anthology,
PubMed Central, OpenReview, Springer, ...) carry Highwire Press `citation_*` meta tags,
the tags Google Scholar indexes. They name the full-text PDF and the publication metadata,
so one generic reader covers them without per-site scrapers or third-party APIs.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
import re
from urllib.parse import quote, urlsplit

from aviatlas.parsing.formats import UnsupportedFormat
from aviatlas.parsing.html_parser import Tree, decode_html, safe_link, walk

_DOI = re.compile(r'(10\.\d{4,9}/\S+)', re.I)
_DOI_REFERENCE = re.compile(r'^(?:doi:\s*)?(10\.\d{4,9}/\S+)$', re.I)
_ARXIV_ID = r'(?:\d{4}\.\d{4,5}|[a-z][a-z.-]*/\d{7})(?:v\d+)?'
_ARXIV_REFERENCE = re.compile(rf'^arxiv:\s*({_ARXIV_ID})$', re.I)
_ARXIV_URL = re.compile(rf'^https?://(?:www\.|export\.)?arxiv\.org/(?:abs|pdf)/({_ARXIV_ID})(?:\.pdf)?/?$', re.I)
_DATE_NAMES = ('citation_publication_date', 'citation_date', 'citation_online_date', 'citation_cover_date')
_VENUE_NAMES = ('citation_journal_title', 'citation_conference_title', 'citation_inbook_title', 'citation_publisher')


def resolve_reference(value: str) -> str:
    """Turn `doi:10.x/y`, a bare DOI, `arXiv:2101.00001` or an arXiv PDF link into a landing-page URL.

    arXiv PDF links are redirected to the abstract page so the import also gets publication metadata.
    Anything else is returned unchanged for normal URL validation.
    """
    text = value.strip()
    if match := _ARXIV_REFERENCE.match(text) or _ARXIV_URL.match(text):
        return f'https://arxiv.org/abs/{match.group(1)}'
    if match := _DOI_REFERENCE.match(text):
        return 'https://doi.org/' + quote(match.group(1), safe="/:;()._-+")
    return text


def _clean(value: str, limit: int) -> str | None:
    value = ' '.join(value.split())
    return value[:limit] if value else None


def _doi(value: str | None) -> str | None:
    match = _DOI.search(value or '')
    return match.group(1).rstrip('.')[:256] if match else None


@dataclass
class Citation:
    title: str | None = None
    authors: list[str] = field(default_factory=list)
    doi: str | None = None
    arxiv_id: str | None = None
    published: str | None = None
    venue: str | None = None
    pdf_url: str | None = None

    def as_metadata(self, landing_url: str) -> dict:
        return {key: value for key, value in {**asdict(self), 'landing_url': landing_url}.items() if value}


def citation_metadata(data: bytes, *, base_url: str, content_type: str = '') -> Citation | None:
    """Read `citation_*` meta tags; None when the page is not a scholarly landing page."""
    try:
        source, _ = decode_html(data, content_type)
        tree = Tree()
        tree.feed(source)
        tree.close()
    except (UnsupportedFormat, UnicodeError):
        return None
    values: dict[str, list[str]] = {}
    for node in walk(tree.root):
        if node.tag == 'meta':
            name = node.attrs.get('name', '').strip().lower()
            if name.startswith(('citation_', 'dc.identifier')) and node.attrs.get('content', '').strip():
                values.setdefault(name, []).append(node.attrs['content'])
    first = lambda *names: next((values[name][0] for name in names if name in values), '')
    pdf_url = safe_link(first('citation_pdf_url'), base_url)
    citation = Citation(
        title=_clean(first('citation_title'), 500),
        authors=list(dict.fromkeys(filter(None, (_clean(a, 200) for a in values.get('citation_author', [])))))[:100],
        doi=_doi(first('citation_doi')) or _doi(first('dc.identifier')),
        arxiv_id=_clean(first('citation_arxiv_id'), 64),
        published=_clean(first(*_DATE_NAMES), 32),
        venue=_clean(first(*_VENUE_NAMES), 300),
        pdf_url=pdf_url if pdf_url and urlsplit(pdf_url).scheme in {'http', 'https'} else None,
    )
    return citation if citation.title or citation.pdf_url else None
