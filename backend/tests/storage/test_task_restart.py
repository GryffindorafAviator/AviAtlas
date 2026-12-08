"""Tasks survive real interpreter termination before and after publication."""
import os
import subprocess
import sys
from io import BytesIO
from pathlib import Path

import pytest

from aviatlas.services.tasks import TaskService
from aviatlas.storage.task_repository import SQLiteTaskRepository
from test_publication_recovery import service


@pytest.mark.parametrize('boundary', ['queued', 'running', 'published'])
def test_real_process_task_restart(tmp_path, boundary):
    docs = service(tmp_path)
    tasks = TaskService(docs, SQLiteTaskRepository(docs.repository))
    record = docs.upload('paper.pdf', BytesIO(b'evidence'))
    docs.enqueue(record.id)
    task = tasks.latest(record.id)
    script = tmp_path / 'task_crash.py'
    script.write_text('''
import os, sys
from pathlib import Path
from uuid import UUID
from test_publication_recovery import service
from aviatlas.services.tasks import TaskService
from aviatlas.storage.task_repository import SQLiteTaskRepository
root, task_id, boundary = Path(sys.argv[1]), UUID(sys.argv[2]), sys.argv[3]
docs = service(root)
tasks = TaskService(docs, SQLiteTaskRepository(docs.repository))
task = tasks.get(task_id)
if boundary == 'queued':
 os._exit(74)
if boundary == 'running':
 def crash(path):
  os._exit(74)
 docs.parser_factory = lambda: type('Parser', (), {'parse': staticmethod(crash)})()
else:
 transition = tasks.repository.transition
 def crash(task, **kwargs):
  if task.status == 'succeeded':
   os._exit(74)
  return transition(task, **kwargs)
 tasks.repository.transition = crash
tasks.run(task_id)
''')
    env = dict(os.environ)
    env['PYTHONPATH'] = os.pathsep.join([str(Path(__file__).parent.resolve()), env.get('PYTHONPATH', '')])
    result = subprocess.run([sys.executable, str(script), str(tmp_path), str(task.task_id), boundary],
                            env=env, capture_output=True, text=True, timeout=60)
    assert result.returncode == 74, result.stderr
    restarted = service(tmp_path)
    recovered = TaskService(restarted, SQLiteTaskRepository(restarted.repository))
    restarted.recover_interrupted()
    if boundary == 'published':
        assert recovered.get(task.task_id).status == 'succeeded'
        restarted.embedder.encode = lambda _: pytest.fail('published work must not be regenerated')
        assert not recovered.run(task.task_id)
    else:
        assert recovered.get(task.task_id).status == 'queued'
        assert recovered.run(task.task_id)
    done = recovered.get(task.task_id)
    assert done.status == 'succeeded'
    assert done.attempts == (2 if boundary == 'running' else 1)
    assert restarted.get(record.id).processing_version == 1
    assert restarted.get(record.id).generation_id == task.generation_id
