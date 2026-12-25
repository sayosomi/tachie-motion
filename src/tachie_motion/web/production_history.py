"""Verified v5 MOV references across immutable export folders."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from .selective_attestation import authenticated_timeline, sign_timeline
from .selective_recipe import digest_regular_file

_HISTORY = "tachie_production_v5"
_REVISION = "prores-cast-blink-1"


def _read(path):
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 128 * 1024 * 1024:
            return {}
        data = stream.read(info.st_size)
    doc = json.loads(data)
    if authenticated_timeline(doc):
        return doc["metadata"].get(_HISTORY, {})
    return {}


class ProductionHistory:
    def __init__(self, stage, destination, title, reuse):
        self.stage = stage
        self.destination = destination
        self.records = {}
        self.candidates = {}
        self.sources = {}
        self.checked = {}
        self.reused = 0
        if not reuse:
            return
        folder = destination.parent
        pattern = re.compile(re.escape(title) + r"_[0-9a-f]{10}")
        paths = []
        for directory in folder.iterdir():
            if not pattern.fullmatch(directory.name) or directory.is_symlink():
                continue
            path = directory / (title + ".otio")
            try:
                if stat.S_ISREG(path.lstat().st_mode):
                    paths.append((path.lstat().st_mtime_ns, path))
            except OSError:
                continue
        for _, path in sorted(paths, reverse=True):
            try:
                for recipe, record in _read(path).items():
                    self.candidates.setdefault(recipe, {}).setdefault(record["path"], record)
            except (OSError, ValueError, AttributeError, RecursionError, TypeError, KeyError):
                continue

    def source(self, path):
        path = Path(path)
        if path not in self.sources:
            self.sources[path] = digest_regular_file(path)
        return self.sources[path].sha256

    def materialize(self, name, recipe, render):
        data = json.dumps([_REVISION, recipe], sort_keys=True, default=str, allow_nan=False)
        key = hashlib.sha256(data.encode()).hexdigest()
        if key in self.records:
            return self.records[key][0]
        for previous in self.candidates.get(key, {}).values():
            path = Path(previous["path"])
            try:
                if (path.parent.parent == self.destination.parent and not path.parent.is_symlink()
                        and path.suffix == ".mov" and path.resolve(strict=True) == path):
                    digest = digest_regular_file(path)
                    if digest.sha256 == previous["sha256"]:
                        self.checked[path] = digest
                        self.records[key] = (path, previous)
                        self.reused += 1
                        return path
            except (OSError, ValueError):
                pass
        path = self.stage / name
        render(path)
        digest = digest_regular_file(path)
        self.checked[path] = digest
        self.records[key] = (path, dict(path=str(self.destination / name), sha256=digest.sha256))
        return path

    def attach(self, doc):
        doc["metadata"][_HISTORY] = {key: record for key, (_, record) in self.records.items()}
        sign_timeline(doc)

    def verify(self):
        for path, expected in (*self.sources.items(), *self.checked.items()):
            if digest_regular_file(path) != expected:
                raise ValueError("書き出し中に素材またはMOVが変更されました。")
