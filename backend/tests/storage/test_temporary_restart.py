"""Fresh interpreters preserve temporary isolation and purge expired crash journals."""
import json
import os
from pathlib import Path
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from io import BytesIO

import pytest

from aviatlas.services.tasks import TaskService
from aviatlas.storage.task_repository import SQLiteTaskRepository
from test_publication_recovery import service


@pytest.mark.parametrize('expired', [False, True])
def test_real_process_temporary_restart(tmp_path, expired):
    docs = service(tmp_path)
    record = docs.upload('paper.pdf', BytesIO(b'%PDF-1.7 public evidence'), resource_mode='temporary',
                         expires_at=datetime.now(timezone.utc) + timedelta(hours=1))
    docs.parse(record.id)
    tasks = TaskService(docs, SQLiteTaskRepository(docs.repository))
    task = None
    if expired:
        docs.enqueue(record.id)
        task = tasks.latest(record.id)
    script = tmp_path / 'temporary_worker.py'
    script.write_text('''
import json, os, sys
from datetime import timedelta
from pathlib import Path
from uuid import UUID
from test_publication_recovery import service
from aviatlas.services.tasks import TaskService
from aviatlas.services.scope import ScopeResolver
from aviatlas.services.models import ScopeRequest
from aviatlas.storage.task_repository import SQLiteTaskRepository
root, mode, document_id = Path(sys.argv[1]), sys.argv[2], UUID(sys.argv[3])
docs = service(root)
tasks = TaskService(docs, SQLiteTaskRepository(docs.repository))
record = docs.repository.get(document_id)
if mode == 'crash':
 stage = docs.repository.stage_publication
 def stop(*args):
  stage(*args)
  os._exit(75)
 docs.repository.stage_publication = stop
 tasks.run(UUID(sys.argv[4]))
else:
 if mode == 'expired':
  docs.clock = lambda: record.expires_at + timedelta(seconds=1)
  docs._publish = lambda *args: (_ for _ in ()).throw(AssertionError('Expired publication must not be replayed'))
 docs.embedder.encode = lambda *args: (_ for _ in ()).throw(AssertionError('Recovery must not re-embed'))
 docs.recover_interrupted()
 resolver = ScopeResolver(docs.repository, clock=docs.clock)
 stored = docs.repository.get(document_id)
 print(json.dumps({'exists':stored is not None, 'file_exists':record.filepath.exists(),
                   'library_ids':[str(value) for value in resolver.resolve(ScopeRequest()).document_ids],
                   'explicit_ids':[str(value) for value in resolver.resolve(ScopeRequest(document_ids=[document_id])).document_ids] if stored else [],
                   'vectors':docs.vectors.contains(document_id), 'keywords':docs.keywords.contains(document_id),
                   'publications':len(docs.repository.pending_publications()),
                   'tasks':len(tasks.repository.active()),
                   'expires_at':stored.expires_at.isoformat() if stored else None}))
''')
    env = dict(os.environ)
    env['PYTHONPATH'] = os.pathsep.join([str(Path(__file__).parent.resolve()), env.get('PYTHONPATH', '')])
    def run(mode, *args):
        return subprocess.run([sys.executable, str(script), str(tmp_path), mode, str(record.id), *args],
                              env=env, capture_output=True, text=True, timeout=60)
    if expired:
        crashed = run('crash', str(task.task_id))
        assert crashed.returncode == 75, crashed.stderr
        assert docs.repository.pending_publications()
    restored = run('expired' if expired else 'active')
    assert restored.returncode == 0, restored.stderr
    result = json.loads(restored.stdout.strip().splitlines()[-1])
    assert result['library_ids'] == []
    assert result['exists'] == result['file_exists'] == result['vectors'] == result['keywords'] == (not expired)
    assert result['publications'] == result['tasks'] == 0
    assert result['explicit_ids'] == ([] if expired else [str(record.id)])
    if not expired:
        assert result['expires_at'] == record.expires_at.isoformat()
