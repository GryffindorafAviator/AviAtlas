"""One model on the Apple GPU at a time.

Two models running on the GPU (MPS) from different threads at once abort the process with a
Metal command-buffer assertion. Docling's conversions and any GPU-placed retrieval model take
this lock; retrieval never waits for a conversion (minutes) and falls back instead.
"""
from threading import Lock

GPU_LOCK = Lock()


def uses_gpu(device: str) -> bool:
    return device != "cpu"
