"""HTML article extraction keeps source structure without executing content."""
import pytest

from aviatlas.parsing.formats import UnsupportedFormat
from aviatlas.parsing.html_parser import extract_html, safe_link
from aviatlas.parsing.models import BlockType

TEXT = 'Quantum evidence describes how particles exchange energy in measured experiments. ' * 3


def test_semantic_article_metadata_structure_links_and_noise():
    source = f'''<!doctype html><html><head><title>Site title</title>
    <meta name="author" content="Ada"><meta name="author" content="Grace"></head><body>
    <header>GLOBAL HEADER</header><nav>NAVIGATION</nav><main><article>
    <header><h1 id="title">Quantum Notes</h1></header><p>{TEXT}</p>
    <h2 id="setup">Setup</h2><p>Read <a href="../reference#energy">the reference</a>.</p>
    <ul><li>First condition<ul><li>Nested condition</li></ul></li><li>Second condition</li></ul>
    <pre><code>def energy(x):\n    return x * 2\n</code></pre>
    <table><caption>Measurements</caption><tr><th>State</th><th>Energy</th></tr><tr><td>A</td><td>2</td></tr></table>
    <aside>SIDEBAR</aside><div class="ads">ADVERTISEMENT</div><p hidden>HIDDEN</p>
    <script>fetch('http://127.0.0.1/private')</script><style>STYLE</style>
    <footer><a rel="author" href="/people/lin">Lin</a></footer></article></main>
    <footer>GLOBAL FOOTER</footer></body></html>'''
    parsed = extract_html(source.encode(), base_url='https://papers.example/posts/notes')
    assert parsed.metadata.title == 'Quantum Notes'
    assert parsed.metadata.authors == ['Ada', 'Grace', 'Lin']
    assert parsed.metadata.source_format == 'html'
    assert parsed.metadata.extraction_strategy == 'semantic-html-v1'
    assert parsed.metadata.extraction_warnings == []
    contents = '\n'.join(b.content for b in parsed.blocks)
    for noise in ['GLOBAL HEADER', 'NAVIGATION', 'SIDEBAR', 'ADVERTISEMENT', 'HIDDEN', 'fetch(', 'STYLE', 'GLOBAL FOOTER']:
        assert noise not in contents
    headings = [b for b in parsed.blocks if b.type == BlockType.HEADING]
    assert [(b.heading_level, b.source_anchor) for b in headings] == [(1, 'title'), (2, 'setup')]
    code = next(b for b in parsed.blocks if b.type == BlockType.CODE)
    assert code.content == 'def energy(x):\n    return x * 2\n'
    items = [b.content for b in parsed.blocks if b.type == BlockType.LIST_ITEM]
    assert items == ['First condition', 'Nested condition', 'Second condition']
    assert next(b for b in parsed.blocks if b.type == BlockType.TABLE).content == '| State | Energy |\n| --- | --- |\n| A | 2 |'
    linked = next(b for b in parsed.blocks if b.links and b.links[0].text == 'the reference')
    assert linked.links[0].url == 'https://papers.example/reference#energy'
    assert [b.order for b in parsed.blocks] == list(range(len(parsed.blocks)))


def test_fallback_main_and_malformed_optional_tags():
    parsed = extract_html(f'<main><article></article><h1>Docs</h1><p>{TEXT}<p>Next paragraph'.encode())
    assert parsed.metadata.title == 'Docs'
    assert 'Next paragraph' in [b.content for b in parsed.blocks]
    assert parsed.metadata.extraction_warnings
    fallback = extract_html(f'<html><body><nav>MENU</nav><p>{TEXT}</p></body></html>'.encode())
    assert 'body extraction is heuristic' in fallback.metadata.extraction_warnings[0]
    assert 'MENU' not in ''.join(b.content for b in fallback.blocks)


@pytest.mark.parametrize('href', ['javascript:alert(1)', 'data:text/html,bad', 'vbscript:bad',
                                  'file:///secret', 'https://user:pass@site.example/a', 'java\nscript:bad', '\\evil'])
def test_unsafe_links_are_removed(href):
    assert safe_link(href, 'https://papers.example/article') is None


def test_declared_base_and_relative_links_do_not_trigger_fetches():
    parsed = extract_html(f'<html><head><base href="/docs/"></head><body><article><p>{TEXT}'
                          '<a href="guide#one">Guide</a><a href="javascript:bad">No</a></p></article></body></html>'.encode(),
                          base_url='https://papers.example/articles/a')
    assert [link.url for b in parsed.blocks for link in b.links] == ['https://papers.example/docs/guide#one']


def test_encoding_and_entities_preserve_chinese_and_inline_code():
    text = '中文科学资料保留段落和字符，不应成为乱码。' * 12
    source = f'<article><h1>中文</h1><p>{text} &amp; <code>x &lt; y</code></p></article>'
    parsed = extract_html(source.encode('gb18030'), content_type='text/html; charset=gb18030')
    assert parsed.metadata.title == '中文'
    assert text in parsed.blocks[1].content and '& x < y' in parsed.blocks[1].content
    parsed = extract_html(('<meta charset="utf-8">' + source).encode('utf-8'))
    assert parsed.metadata.title == '中文'


@pytest.mark.parametrize('source', [
    '<html><title>Login</title><body><p>' + TEXT + '</p><form><input type="password"></form></body></html>',
    '<html><body><div id="app"></div><script>' + TEXT + '</script></body></html>',
    '<html><body><nav>' + TEXT + '</nav></body></html>', '<article><h1>Only title</h1></article>',
    '<article><p>Short</p></article>',
])
def test_gated_empty_or_too_short_pages_are_not_articles(source):
    with pytest.raises(UnsupportedFormat):
        extract_html(source.encode())


def test_bounded_depth_size_nodes_and_invalid_encoding():
    for data in [(b'<div>' * 130) + TEXT.encode(), b'x' * (2 * 1024 * 1024 + 1),
                 b'<br>' * 30001, b'<meta charset="utf-7"><p>' + TEXT.encode(),
                 b'<meta charset="utf-8"><p>\xff' + TEXT.encode()]:
        with pytest.raises(UnsupportedFormat):
            extract_html(data)


def test_direct_text_nested_blocks_and_caption_content_are_not_lost():
    parsed = extract_html(f'<article><blockquote>Before<p>{TEXT}</p>After</blockquote>'
                          '<table><caption>Data caption</caption><tr><td>Only row</td></tr></table></article>'.encode())
    contents = [block.content for block in parsed.blocks]
    assert 'Before' in contents and 'After' in contents and 'Data caption' in contents
    assert 'Only row' in contents[-1]


def test_inline_element_boundaries_preserve_author_whitespace():
    parsed = extract_html(('<article><h1><span>5. </span>Data Structures</h1>'
                           '<p><span>Quantum </span><em>evidence </em>remains readable. ' + TEXT + '</p>'
                           '<div><span>Keep </span><a href="/guide">these </a>words separate.</div></article>').encode())
    assert parsed.metadata.title == '5. Data Structures'
    assert parsed.blocks[1].content.startswith('Quantum evidence remains readable.')
    assert parsed.blocks[-1].content == 'Keep these words separate.'


def test_oversized_anchor_metadata_cannot_multiply_snapshot_size():
    source = f'<article id="{"x" * 4096}"><h1>Title</h1><p>{TEXT}</p><p>Next paragraph</p></article>'
    parsed = extract_html(source.encode())
    assert all(block.source_anchor is None for block in parsed.blocks)
    assert any('anchor metadata' in warning for warning in parsed.metadata.extraction_warnings)


def test_extreme_table_dimensions_are_rejected_instead_of_expanding():
    source = '<article><p>' + TEXT + '</p><table><tr>' + '<td>value</td>' * 129 + '</tr></table></article>'
    with pytest.raises(UnsupportedFormat, match='table exceeds'):
        extract_html(source.encode())


def test_role_main_keeps_article_header_and_unanchored_siblings_use_parent():
    source = ('<div role="main"><header><h1 id="chapter">Chapter</h1></header>'
              '<h2 id="first">First</h2><p>' + TEXT + '</p><h2>Second</h2><p>Second paragraph</p></div>')
    parsed = extract_html(source.encode())
    assert parsed.blocks[0].content == 'Chapter' and parsed.blocks[0].heading_level == 1
    assert parsed.blocks[2].source_anchor == 'first'
    assert parsed.blocks[-1].source_anchor == 'chapter'
