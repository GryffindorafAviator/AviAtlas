"""Chunk edits go through the publication journal: a crash at any write is completed on restart."""
import os
import subprocess
import sys
from io import BytesIO
from pathlib import Path

import pytest

from aviatlas.services.corrections import CorrectionService
from aviatlas.services.errors import DocumentProcessingFailed
from aviatlas.storage.correction_repository import SQLiteCorrectionRepository
from test_publication_recovery import service as base_service


def service(root):
    docs = base_service(root)
    docs.corrections = SQLiteCorrectionRepository(docs.repository)
    return docs, CorrectionService(docs, docs.corrections)


def indexed(root):
    docs, edits = service(root)
    record = docs.upload('paper.md', BytesIO(b'original evidence'))
    docs.parse(record.id)
    return docs, edits, record.id, docs.get(record.id).chunks[0].id


def assert_consistent(docs, doc_id, edited: bool):
    record = docs.get(doc_id)
    chunk = record.chunks[0]
    rows = docs.corrections.for_document(doc_id)
    assert docs.repository.pending_publications() == []
    assert (chunk.edited_text == 'corrected wording') is edited
    assert [(c.text, c.chunk_id, c.status) for c in rows] == ([('corrected wording', chunk.id, 'applied')] if edited else [])
    assert chunk.correction_id == (rows[0].correction_id if edited else None)
    ids = [c.id for c in record.indexed_chunks]
    docs.vectors.ensure_ready(doc_id, ids, model_name='recovery-test')
    docs.keywords.ensure_ready(doc_id, ids)
    assert bool(docs.keywords.search(['corrected'], 3, [doc_id])) is edited
    assert bool(docs.keywords.search(['original'], 3, [doc_id])) is not edited


@pytest.mark.parametrize('boundary', ['journal', 'vectors', 'keywords', 'corrections', 'snapshot', 'finished'])
def test_real_exit_during_an_edit_completes_it_on_restart(tmp_path, boundary):
    docs, _, doc_id, chunk_id = indexed(tmp_path)
    script = tmp_path / 'crash.py'
    script.write_text('''
import os, sys
from pathlib import Path
from uuid import UUID
from test_edit_recovery import service
root, doc_id, chunk_id, boundary = Path(sys.argv[1]), UUID(sys.argv[2]), UUID(sys.argv[3]), sys.argv[4]
docs, edits = service(root)
obj, method = {
 'journal': (docs.repository, 'stage_publication'),
 'vectors': (docs.vectors, 'replace'),
 'keywords': (docs.keywords, 'replace'),
 'corrections': (docs.corrections, 'replace_for_document'),
 'snapshot': (docs.repository, 'save'),
 'finished': (docs.repository, 'finish_publication'),
}[boundary]
original = getattr(obj, method)
def crash(*args, **kwargs):
 original(*args, **kwargs)
 os._exit(73)
setattr(obj, method, crash)
edits.update(doc_id, chunk_id, text='corrected wording')
''')
    env = dict(os.environ)
    env['PYTHONPATH'] = os.pathsep.join([str(Path(__file__).parent.resolve()), env.get('PYTHONPATH', '')])
    result = subprocess.run([sys.executable, str(script), str(tmp_path), str(doc_id), str(chunk_id), boundary],
                            env=env, capture_output=True, text=True, timeout=60)
    assert result.returncode == 73, result.stderr
    restarted, _ = service(tmp_path)
    restarted.embedder.encode = lambda _: pytest.fail('recovery must not re-embed')
    restarted.recover_interrupted()
    assert_consistent(restarted, doc_id, edited=True)


def test_a_handled_failure_rolls_back_every_store(tmp_path, monkeypatch):
    docs, edits, doc_id, chunk_id = indexed(tmp_path)
    replace = docs.corrections.replace_for_document
    calls = []

    def flaky(*args):
        calls.append(1)
        if len(calls) == 1:
            raise OSError('disk full')
        return replace(*args)
    monkeypatch.setattr(docs.corrections, 'replace_for_document', flaky)
    with pytest.raises(DocumentProcessingFailed):
        edits.update(doc_id, chunk_id, text='corrected wording')
    assert_consistent(docs, doc_id, edited=False)


def test_a_failed_rollback_is_completed_on_restart(tmp_path, monkeypatch):
    docs, edits, doc_id, chunk_id = indexed(tmp_path)
    monkeypatch.setattr(docs.keywords, 'replace', lambda *a: (_ for _ in ()).throw(OSError('unavailable')))
    with pytest.raises(DocumentProcessingFailed):
        edits.update(doc_id, chunk_id, text='corrected wording')
    assert len(docs.repository.pending_publications()) == 1
    restarted, _ = service(tmp_path)
    restarted.recover_interrupted()
    assert_consistent(restarted, doc_id, edited=False)  # matches the error the user saw


def test_reset_and_attach_are_journaled_too(tmp_path):
    docs, edits, doc_id, chunk_id = indexed(tmp_path)
    edits.update(doc_id, chunk_id, text='corrected wording')
    assert_consistent(docs, doc_id, edited=True)
    edits.update(doc_id, chunk_id, text=None)
    assert_consistent(docs, doc_id, edited=False)
