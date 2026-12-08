"""Bounded, non-rendering HTML article extraction using the standard library."""
from __future__ import annotations
from dataclasses import dataclass, field
from html.parser import HTMLParser
import codecs
from pathlib import Path
import re
from urllib.parse import urljoin, urlsplit
from uuid import uuid4

from aviatlas.parsing.formats import UnsupportedFormat
from aviatlas.parsing.models import Block, BlockType, DocumentLink, DocumentMetadata, ParsedDocument

HTML_MAX_BYTES = 2 * 1024 * 1024
HTML_EXTRACTOR_VERSION = 'semantic-html-v1'
_VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'}
_SKIP = {'script', 'style', 'noscript', 'template', 'nav', 'aside', 'form', 'iframe', 'object',
         'embed', 'svg', 'canvas', 'dialog', 'button', 'input', 'select', 'textarea'}
_NOISE = {'advertisement', 'advertising', 'ads', 'ad', 'cookie', 'cookies', 'consent', 'sidebar', 'social',
          'share', 'sharing', 'related', 'recommendations', 'menu', 'toc', 'comments', 'promo', 'banner',
          'site-header', 'site-footer', 'site-nav', 'ad-container', 'ad-banner', 'cookie-banner',
          'cookie-notice', 'social-share', 'related-posts', 'newsletter-signup', 'breadcrumbs', 'headerlink', 'anchor-link'}
_ROLES = {'navigation', 'banner', 'contentinfo', 'complementary', 'dialog', 'alertdialog'}
_CHARSET = re.compile(r'charset\s*=\s*[\"\']?([a-zA-Z0-9_-]+)', re.I)
_ENCODINGS = {'utf-8', 'utf-16', 'utf-16-le', 'utf-16-be', 'cp1252', 'iso8859-1', 'gb18030', 'gbk',
              'big5', 'shift_jis', 'euc_jp', 'ascii'}


@dataclass
class Node:
    tag: str
    attrs: dict[str, str] = field(default_factory=dict)
    children: list[Node | str] = field(default_factory=list)
    parent: Node | None = field(default=None, repr=False)
    excluded: bool = False


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node('document')
        self.stack, self.nodes = [self.root], 0

    def handle_starttag(self, tag, attrs):
        self.nodes += 1
        if self.nodes > 30000 or len(self.stack) >= 128:
            raise UnsupportedFormat('HTML document exceeds extraction complexity limits.')
        # Common optional closing tags must not swallow adjacent paragraphs/items.
        if tag in {'p', 'li', 'dt', 'dd', 'tr', 'td', 'th'} and self.stack[-1].tag == tag:
            self.stack.pop()
        attrs = {key: value or '' for key, value in attrs}
        tokens = set(re.split(r'\s+', attrs.get('class', '').lower())) | {attrs.get('id', '').lower()}
        style = re.sub(r'\s+', '', attrs.get('style', '').lower())
        excluded = (self.stack[-1].excluded or tag in _SKIP or bool(tokens & _NOISE)
                    or (tag == 'footer' and not any(parent.tag == 'article' for parent in self.stack))
                    or 'hidden' in attrs or attrs.get('aria-hidden', '').lower() == 'true'
                    or attrs.get('role', '').lower() in _ROLES
                    or 'display:none' in style or 'visibility:hidden' in style)
        node = Node(tag, attrs, parent=self.stack[-1], excluded=excluded)
        self.stack[-1].children.append(node)
        if tag not in _VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in _VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                break

    def handle_data(self, data):
        self.nodes += 1
        if self.nodes > 30000:
            raise UnsupportedFormat('HTML document exceeds extraction complexity limits.')
        self.stack[-1].children.append(data)


def safe_link(value: str, base_url: str | None = None) -> str | None:
    if not value or len(value) > 4096 or '\\' in value or any(ord(c) < 32 or ord(c) == 127 for c in value):
        return None
    value = value.strip()
    try:
        target = urljoin(base_url, value) if base_url else value
        if len(target) > 4096:
            return None
        parts = urlsplit(target)
        if parts.scheme not in {'', 'http', 'https'} or parts.username is not None or parts.password is not None:
            return None
        _ = parts.port  # malformed explicit ports must not become navigation links
        if parts.scheme and not parts.hostname:
            return None
        return target
    except ValueError:
        return None


def decode_html(data: bytes, content_type: str = '') -> tuple[str, list[str]]:
    if len(data) > HTML_MAX_BYTES:
        raise UnsupportedFormat('HTML document exceeds the 2 MiB extraction limit.')
    if data.startswith(b'\xef\xbb\xbf'):
        return data.decode('utf-8-sig'), []
    if data.startswith((b'\xff\xfe', b'\xfe\xff')):
        return data.decode('utf-16'), []
    hint = _CHARSET.search(content_type)
    if hint is None:
        # Inspect meta tags only; ordinary article text must not choose the decoder.
        meta = re.findall(br'<meta\b[^>]{0,2048}>', data[:8192], re.I)
        hint = _CHARSET.search(b' '.join(meta).decode('ascii', errors='ignore'))
    if hint:
        try:
            encoding = codecs.lookup(hint.group(1)).name
            if encoding not in _ENCODINGS:
                raise LookupError()
            return data.decode(encoding), []
        except (LookupError, UnicodeError) as exc:
            raise UnsupportedFormat('HTML declares an unsupported or invalid character encoding.') from exc
    try:
        return data.decode('utf-8'), []
    except UnicodeError:
        try:
            return data.decode('cp1252'), ['No character encoding was declared; Windows-1252 was inferred.']
        except UnicodeError as exc:
            raise UnsupportedFormat('HTML text encoding could not be decoded.') from exc


def walk(node):
    yield node
    for child in node.children:
        if isinstance(child, Node):
            yield from walk(child)


def _raw_text(node, *, code=False):
    if node.excluded:
        return ''
    values = []
    for child in node.children:
        if isinstance(child, str):
            values.append(child)
        elif child.tag == 'br':
            values.append('\n' if code else ' ')
        else:
            value = _raw_text(child, code=code)
            if not code and child.tag in {'p', 'div', 'section', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'}:
                values.extend([' ', value, ' '])
            else:
                values.append(value)
    return ''.join(values)


def text_of(node, *, code=False):
    value = _raw_text(node, code=code)
    return value if code else ' '.join(value.split())


def extract_html(data: bytes, *, base_url: str | None = None, content_type: str = '') -> ParsedDocument:
    try:
        source, warnings = decode_html(data, content_type)
    except UnicodeError as exc:
        raise UnsupportedFormat('HTML text encoding could not be decoded.') from exc
    if '\x00' in source:
        raise UnsupportedFormat('HTML contains invalid binary content.')
    tree = Tree()
    tree.feed(source)
    tree.close()
    nodes = list(walk(tree.root))
    visible = [node for node in nodes if not node.excluded]
    articles = [node for node in visible if node.tag == 'article' and len(text_of(node)) >= 80]
    mains = [node for node in visible if node.tag == 'main' or node.attrs.get('role') == 'main']
    candidates = articles or mains
    if candidates:
        root = max(candidates, key=lambda node: len(text_of(node)))
    else:
        root = next((node for node in visible if node.tag == 'body'), tree.root)
        warnings.append('No article/main landmark found; body extraction is heuristic.')
    body_nodes = [node for node in walk(root) if not node.excluded]
    heading = next((text_of(node) for node in body_nodes if node.tag == 'h1' and text_of(node)), None)
    metadata = {node.attrs.get('name', node.attrs.get('property', '')).lower(): node.attrs.get('content', '')
                for node in nodes if node.tag == 'meta'}
    title = heading or metadata.get('og:title') or next((text_of(node) for node in nodes if node.tag == 'title'), None)
    authors = list(dict.fromkeys(filter(None, [
        *[node.attrs.get('content', '').strip()[:200] for node in nodes
          if node.tag == 'meta' and node.attrs.get('name', '').lower() == 'author'],
        *[text_of(node)[:200] for node in body_nodes if 'author' in node.attrs.get('rel', '').lower().split()
          or node.attrs.get('itemprop') == 'author' or 'author' in node.attrs.get('class', '').split()]])))[:100]
    declared_base = next((safe_link(node.attrs.get('href', ''), base_url) for node in nodes if node.tag == 'base'), None)
    link_base = declared_base or base_url
    if len(tree.stack) > 1:
        warnings.append('Unclosed HTML elements were tolerated during extraction.')
    blocks = []
    current_anchor = None
    heading_anchors = {}

    def anchor_of(node):
        value = node.attrs.get('id')
        if value and (len(value) > 512 or any(ord(c) < 32 for c in value)):
            warning = 'Oversized or invalid HTML anchor metadata was omitted.'
            if warning not in warnings:
                warnings.append(warning)
            return None
        return value

    def emit(node, kind, content=None, *, link_nodes=None):
        nonlocal current_anchor
        value = content if content is not None else text_of(node, code=kind == BlockType.CODE)
        if not value.strip():
            return
        anchor, parent = anchor_of(node), node.parent
        while parent is not None and parent is not root and not anchor:
            anchor, parent = anchor_of(parent), parent.parent
        if kind == BlockType.HEADING:
            level = int(node.tag[1])
            for depth in list(heading_anchors):
                if depth >= level:
                    del heading_anchors[depth]
            parent_anchor = heading_anchors[max(heading_anchors)] if heading_anchors else None
            anchor = anchor or parent_anchor or anchor_of(root)
            heading_anchors[level] = current_anchor = anchor
        else:
            anchor = anchor or current_anchor or anchor_of(root)
        links = []
        link_roots = [node] if link_nodes is None else link_nodes
        for child in (descendant for link_root in link_roots for descendant in walk(link_root)):
            if len(links) >= 128:
                warning = 'Link metadata was limited to 128 entries per block.'
                if warning not in warnings:
                    warnings.append(warning)
                break
            if child.tag == 'a' and not child.excluded:
                href = safe_link(child.attrs.get('href', ''), link_base)
                if href:
                    link = DocumentLink(text=text_of(child)[:512], url=href)
                    if link not in links:
                        links.append(link)
        blocks.append(Block(id=uuid4(), type=kind, content=value, order=len(blocks),
                            heading_level=int(node.tag[1]) if re.fullmatch(r'h[1-6]', node.tag) else None,
                            source_anchor=anchor, links=links))

    def visit_children(node):
        pending, inline_nodes = [], []
        def flush():
            if pending:
                emit(node, BlockType.PARAGRAPH, ' '.join(''.join(pending).split()), link_nodes=inline_nodes)
                pending.clear()
                inline_nodes.clear()
        for child in node.children:
            if isinstance(child, str):
                pending.append(child)
            elif child.tag in {'span', 'a', 'em', 'strong', 'b', 'i', 'code'}:
                pending.append(_raw_text(child))
                inline_nodes.append(child)
            else:
                flush()
                visit(child)
        flush()

    def visit(node):
        if node.excluded or node.tag == 'head' or (node.tag == 'header' and root.tag not in {'article', 'main'} and root.attrs.get('role') != 'main'):
            return
        if re.fullmatch(r'h[1-6]', node.tag):
            emit(node, BlockType.HEADING)
        elif node.tag == 'pre':
            emit(node, BlockType.CODE)
        elif node.tag == 'table':
            for child in node.children:
                if isinstance(child, Node) and child.tag == 'caption' and not child.excluded:
                    emit(child, BlockType.CAPTION)
            rows, has_header = [], False
            for row in walk(node):
                if row.tag == 'tr' and not row.excluded:
                    cells = [text_of(cell).replace('|', '\\|') for cell in row.children
                             if isinstance(cell, Node) and cell.tag in {'th', 'td'} and not cell.excluded]
                    if cells:
                        if not rows:
                            has_header = any(isinstance(cell, Node) and cell.tag == 'th' for cell in row.children)
                        rows.append(cells)
            if rows:
                width = max(map(len, rows))
                if width > 128 or len(rows) > 2000 or sum(map(len, rows)) > 10000:
                    raise UnsupportedFormat('HTML table exceeds extraction complexity limits.')
                if any(child.attrs.get('rowspan', '1') != '1' or child.attrs.get('colspan', '1') != '1' for child in walk(node)):
                    warnings.append('HTML table row/column spans were flattened.')
                padded = [cells + [''] * (width - len(cells)) for cells in rows]
                lines = ['| ' + ' | '.join(cells) + ' |' for cells in padded]
                separator = '| ' + ' | '.join(['---'] * width) + ' |'
                if has_header:
                    lines.insert(1, separator)
                else:
                    lines[:0] = ['| ' + ' | '.join([''] * width) + ' |', separator]
                emit(node, BlockType.TABLE, '\n'.join(lines))
        elif node.tag == 'li':
            # Child lists are emitted separately, without duplicating their text.
            direct = Node('li', children=[c for c in node.children if not isinstance(c, Node) or c.tag not in {'ul', 'ol'}])
            emit(node, BlockType.LIST_ITEM, text_of(direct),
                 link_nodes=[c for c in direct.children if isinstance(c, Node)])
            for child in node.children:
                if isinstance(child, Node) and child.tag in {'ul', 'ol'}:
                    visit(child)
        elif node.tag in {'p', 'blockquote', 'figcaption', 'dt', 'dd'}:
            if any(isinstance(child, Node) and child.tag in {'p', 'pre', 'ul', 'ol', 'table'} for child in node.children):
                visit_children(node)
            else:
                emit(node, BlockType.CAPTION if node.tag == 'figcaption' else BlockType.PARAGRAPH)
        else:
            visit_children(node)

    visit(root)
    body = [block for block in blocks if block.type != BlockType.HEADING]
    body_size = sum(len(block.content) for block in body)
    gated_title = re.search(r'\b(log[ -]?in|sign[ -]?in|access denied|just a moment|verify you are human)\b', title or '', re.I)
    password_form = any(node.tag == 'input' and node.attrs.get('type', '').lower() == 'password' for node in walk(root))
    if not body or body_size < 80 or (gated_title and body_size < 1000) or (password_form and body_size < 300):
        raise UnsupportedFormat('No substantial article content was found; login pages and script-only pages are not supported.')
    return ParsedDocument(metadata=DocumentMetadata(title=title, authors=authors, source_format='html',
                          extraction_strategy=HTML_EXTRACTOR_VERSION, extraction_warnings=warnings), blocks=blocks)


class HTMLDocumentParser:
    def parse(self, file_path: Path, *, base_url=None, content_type='') -> ParsedDocument:
        with Path(file_path).open('rb') as source:
            data = source.read(HTML_MAX_BYTES + 1)
        return extract_html(data, base_url=base_url, content_type=content_type)
