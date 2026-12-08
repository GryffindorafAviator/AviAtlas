"""Abrupt process exits at publication boundaries must be recoverable without models."""
import os
import subprocess
import sys
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import numpy as np
import pytest

from aviatlas.chunking.greedy_chunker import GreedyChunker
from aviatlas.parsing.models import Block, BlockType, DocumentMetadata, ParsedDocument
from aviatlas.services.documents import DocumentService
from aviatlas.storage.chroma_vector_index import ChromaVectorIndex
from aviatlas.storage.keyword_index import SQLiteKeywordIndex
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository


class Embedder:
    model_name = 'recovery-test'
    def encode(self, texts):
        return np.array([[1., 0.] for _ in texts])


def service(root):
    repo = SQLiteDocumentRepository(root / 'documents.sqlite3')
    parser = SimpleNamespace(parse=lambda path: ParsedDocument(
        metadata=DocumentMetadata(title=path.read_text(), page_count=1), blocks=[
            Block(id=uuid4(), type=BlockType.PARAGRAPH, order=0, content=path.read_text())]))
    return DocumentService(repo, ChromaVectorIndex(repo, root / 'chroma'), root / 'uploads',
                           lambda: parser, GreedyChunker(), Embedder(), SQLiteKeywordIndex(repo))


@pytest.mark.parametrize('boundary', ['journal', 'vectors', 'keywords', 'snapshot', 'finished'])
def test_real_exit_and_restart_at_publication_boundaries(tmp_path, boundary):
    docs = service(tmp_path)
    record = docs.upload('paper.pdf', BytesIO(b'original evidence'))
    docs.parse(record.id)
    old = docs.get(record.id)
    assert old.processing_version == 1 and old.generation_id
    record.filepath.write_text('replacement evidence')
    script = tmp_path / 'crash.py'
    # Fresh interpreter with a fresh Chroma client; os._exit bypasses exception handlers.
    script.write_text('''
import os, sys
from pathlib import Path
from uuid import UUID
from test_publication_recovery import service
root, doc_id, boundary = Path(sys.argv[1]), UUID(sys.argv[2]), sys.argv[3]
docs = service(root)
obj, method = {
 'journal': (docs.repository, 'stage_publication'),
 'vectors': (docs.vectors, 'replace'),
 'keywords': (docs.keywords, 'replace'),
 'snapshot': (docs.repository, 'save'),
 'finished': (docs.repository, 'finish_publication'),
}[boundary]
original = getattr(obj, method)
def crash(*args, **kwargs):
 result = original(*args, **kwargs)
 if boundary != 'snapshot' or args[0].title == 'replacement evidence':
  os._exit(73)
 return result
setattr(obj, method, crash)
docs.parse(doc_id)
''')
    env = dict(os.environ)
    env['PYTHONPATH'] = os.pathsep.join([str(Path(__file__).parent.resolve()), env.get('PYTHONPATH', '')])
    result = subprocess.run([sys.executable, str(script), str(tmp_path), str(record.id), boundary],
                            env=env, capture_output=True, text=True, timeout=60)
    assert result.returncode == 73, result.stderr
    restarted = service(tmp_path)
    restarted.embedder.encode = lambda _: pytest.fail('recovery must not re-embed')
    restarted.recover_interrupted()
    recovered = restarted.get(record.id)
    assert recovered.status == 'indexed'
    assert recovered.title == 'replacement evidence'
    assert recovered.processing_version == 2
    assert recovered.generation_id != old.generation_id
    assert restarted.repository.pending_publications() == []
    ids = [c.id for c in recovered.indexed_chunks]
    restarted.vectors.ensure_ready(record.id, ids, model_name='recovery-test')
    restarted.keywords.ensure_ready(record.id, ids)
    assert restarted.keywords.search(['replacement'], 3, [record.id])
    assert not restarted.keywords.search(['original'], 3, [record.id])
    assert restarted.vectors.search([1., 0.], 1, [record.id])[0].chunk_id in ids
    restarted.recover_interrupted()
    assert restarted.get(record.id).generation_id == recovered.generation_id
    assert len(restarted.vectors.client.list_collections()) == 1


def test_recovery_failure_retains_journal_for_retry(tmp_path):
    docs = service(tmp_path)
    record = docs.upload('paper.pdf', BytesIO(b'evidence'))
    stage = docs.repository.stage_publication
    class Interrupted(BaseException):
        pass
    def stop(*args):
        stage(*args)
        raise Interrupted()
    docs.repository.stage_publication = stop
    with pytest.raises(Interrupted):
        docs.parse(record.id)
    restarted = service(tmp_path)
    replace = restarted.keywords.replace
    def unavailable(*args):
        raise OSError('temporarily unavailable')
    restarted.keywords.replace = unavailable
    with pytest.raises(OSError):
        restarted.recover_interrupted()
    assert len(restarted.repository.pending_publications()) == 1
    restarted.keywords.replace = replace
    restarted.recover_interrupted()
    assert restarted.get(record.id).processing_version == 1
    assert restarted.repository.pending_publications() == []


def test_delete_cascades_pending_publication(tmp_path):
    docs = service(tmp_path)
    record = docs.repository.register('paper.pdf')
    docs.repository.stage_publication(record.id, {'pending': True})
    docs.repository.delete(record.id)
    assert SQLiteDocumentRepository(tmp_path / 'documents.sqlite3').pending_publications() == []
