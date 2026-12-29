"""Lossless, export-local PNG reuse for PSD visibility and mouth poses."""
from collections import OrderedDict
from contextlib import contextmanager
from contextvars import ContextVar
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .crop import CropReport

_active = ContextVar("pose_cache", default=None)


class PoseCache:
    def __init__(self, max_bytes=32 * 1024 * 1024):
        self.max_bytes = max_bytes
        self._size = 0
        self._entries: OrderedDict[tuple, tuple[bytes, "CropReport"]] = OrderedDict()

    @contextmanager
    def for_source(self, digest: str):
        """Bind one synchronous movie render to its verified PSD content."""
        token = _active.set((self, digest))
        try:
            yield
        finally:
            _active.reset(token)

    def get(self, key):
        entry = self._entries.get(key)
        if entry is not None:
            self._entries.move_to_end(key)
        return entry

    def insert(self, key, png, report):
        if len(png) > self.max_bytes:
            return
        while len(self._entries) >= 16 or self._size + len(png) > self.max_bytes:
            _, (old, _) = self._entries.popitem(last=False)
            self._size -= len(old)
        self._entries[key] = (png, report)
        self._size += len(png)


def active_pose(psd, padding, half_open=()):
    binding = _active.get()
    if binding is None:
        return None
    cache, digest = binding
    # Traversal order and hierarchy are fixed by the PSD content digest.
    visibility = bytes(layer.visible for layer in psd.descendants())
    return cache, (digest, padding, visibility, half_open)
