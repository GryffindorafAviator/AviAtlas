"""Configurable chunk size and overlap, the coverage check, and recorded extraction limits."""
import uuid

import pytest

from aviatlas.api.dependencies import create_chunker
from aviatlas.chunking.coverage import incomplete_blocks
from aviatlas.chunking.structured_chunker import StructuredChunker
from aviatlas.parsing.docling_parser import extraction_notes
from aviatlas.parsing.models import Block, BlockType


def blocks(*items):
    return [Block(id=uuid.uuid4(), type=kind, content=text, order=i) for i, (kind, text) in enumerate(items)]


H, P, T, E, F = BlockType.HEADING, BlockType.PARAGRAPH, BlockType.TABLE, BlockType.EQUATION, BlockType.PICTURE
SENTENCES = ' '.join(f'Sentence number {n} explains one idea.' for n in range(40))


def test_overlap_repeats_whole_sentences_within_a_section_only():
    source = blocks((H, 'Intro'), (P, SENTENCES), (H, 'Method'), (P, 'Short method text. ' * 20))
    chunks = StructuredChunker(max_chars=300, min_chars=50, overlap_chars=100).chunk(source)
    intro = [c for c in chunks if c.section_title == 'Intro']
    assert len(intro) > 2
    assert 'overlap_chars' not in intro[0].metadata
    for before, after in zip(intro, intro[1:]):
        lead = after.content[:after.metadata['overlap_chars']].strip()
        assert 0 < len(lead) <= 100 and before.content.endswith(lead)
        assert lead.startswith('Sentence number') and lead.endswith('.')
    method = next(c for c in chunks if c.section_title == 'Method')
    assert method.content.startswith('Method') and 'overlap_chars' not in method.metadata
    assert incomplete_blocks(source, chunks) == []


def test_overlap_skips_tables_and_oversized_equations():
    source = blocks((P, 'Opening text. ' * 30), (T, '|a|b|\n|---|---|\n|1|2|'), (P, 'After the table. ' * 30),
                    (E, 'E = mc^2 ' * 20), (P, 'Closing words. ' * 30))
    chunks = StructuredChunker(max_chars=400, min_chars=50, overlap_chars=60).chunk(source)
    after_table = next(i for i, c in enumerate(chunks) if c.metadata['kind'] == 'table') + 1
    assert 'overlap_chars' not in chunks[after_table].metadata
    assert all('E = mc^2' not in c.content[:c.metadata.get('overlap_chars', 0)] for c in chunks)
    assert incomplete_blocks(source, chunks) == []


def test_default_chunking_is_unchanged_and_config_is_validated():
    source = blocks((H, 'A'), (P, SENTENCES))
    assert all('overlap_chars' not in c.metadata for c in StructuredChunker().chunk(source))
    assert StructuredChunker().config == {'max_chars': 1000, 'min_chars': 200, 'slack': 1.5, 'overlap_chars': 0}
    for bad in ({'overlap_chars': 600}, {'overlap_chars': -1}, {'min_chars': 2000}, {'max_chars': 0}, {'slack': 0.5}):
        with pytest.raises(ValueError):
            StructuredChunker(**bad)


def test_chunker_settings_come_from_the_environment(monkeypatch):
    monkeypatch.setenv('AVIATLAS_CHUNK_MAX_CHARS', '800')
    monkeypatch.setenv('AVIATLAS_CHUNK_OVERLAP_CHARS', '120')
    assert create_chunker().config == {'max_chars': 800, 'min_chars': 200, 'slack': 1.5, 'overlap_chars': 120}
    monkeypatch.setenv('AVIATLAS_CHUNK_MAX_CHARS', 'large')
    with pytest.raises(ValueError, match='AVIATLAS_CHUNK_MAX_CHARS'):
        create_chunker()


def test_coverage_finds_lost_text_and_accepts_split_tables():
    table = '|h1|h2|\n|---|---|\n' + '\n'.join(f'|row {n}|value {n}|' for n in range(200))
    source = blocks((P, 'Kept paragraph.'), (T, table), (P, 'Dropped paragraph.'), (F, ''))
    chunks = StructuredChunker(max_chars=300).chunk(source)
    assert sum(c.metadata['kind'] == 'table' for c in chunks) > 1
    assert incomplete_blocks(source, chunks) == []
    lost = [c for c in chunks if 'Dropped' not in c.content]
    assert incomplete_blocks(source, lost) == [source[2].id]
    truncated = [c.model_copy(update={'content': c.content.replace('row 150|', '')}) for c in chunks]
    assert incomplete_blocks(source, truncated) == [source[1].id]


def test_extraction_notes_record_ocr_equations_and_figures():
    source = blocks((P, 'Text'), (E, 'a = b'), (F, ''), (F, ''), (F, 'chart label'))
    notes = extraction_notes(source, 'mixed', [3, 7])
    assert notes == ['2 pages had no text layer and were read with OCR (pages 3, 7).',
                     "Equations keep the PDF's text layer; their LaTeX is not reconstructed.",
                     '2 figures are images; only their captions are searchable.']
    assert extraction_notes(blocks((P, 'x')), 'scanned', [1])[0].startswith('Scanned PDF')
    assert extraction_notes(blocks((P, 'x')), 'native', []) == []
    assert extraction_notes([], None, []) == ['No text was extracted.']
