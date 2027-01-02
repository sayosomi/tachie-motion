"""Verified v5 MOV references in a stable project folder."""
import hashlib
import json
import os
from pathlib import Path
import stat

from tachie_motion.lipsync.open_mouth import OPEN_REVISION
from tachie_motion.psd.pose_cache import PoseCache
from .png_folder import folder_digest
from .production_publish import ProductionPublication
from .selective_attestation import authenticated_timeline, sign_timeline
from .selective_recipe import digest_regular_file

_HISTORY = "tachie_production_v5"
_REVISION = "prores-cast-blink-1"


def read_signed_timeline(path):
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 128 * 1024 * 1024:
            return {}
        data = stream.read(info.st_size)
    doc = json.loads(data)
    if authenticated_timeline(doc):
        return doc
    return {}


def _source_digest(path):
    return folder_digest(path) if path.is_dir() else digest_regular_file(path)


def _recipe_key(recipe):
    data = json.dumps([_REVISION, recipe], sort_keys=True, default=str, allow_nan=False)
    return hashlib.sha256(data.encode()).hexdigest()


class ProductionHistory:
    def __init__(self, stage, destination, title, reuse, actor, progress, *,
                 link=None, check_only=False, exact=False):
        self.poses = PoseCache()
        self.stage = stage
        self.destination = destination
        self.records = {}
        self.candidates = {}
        self.sources = {}
        self.checked = {}
        self.reused = 0
        self.publication = ProductionPublication(destination, title, actor, read_signed_timeline)
        self.link = link
        self.check_only = check_only
        self.exact = exact
        self.progress = progress
        if reuse:
            self.candidates = self.publication.candidates

    def source(self, path):
        path = Path(path)
        if path not in self.sources:
            self.sources[path] = _source_digest(path)
        return self.sources[path].sha256

    def open_revision(self, recipe):
        # Only explicit archive/restore can require the original two-pose MOV.
        # Normal export and linked edits always upgrade the affected speakers.
        if self.exact and self.link and _recipe_key(recipe) in self.link.records:
            return None
        return OPEN_REVISION

    def reserve(self, recipe):
        # Another wait may need this MOV after its former slot changes duration.
        if self.link is not None:
            return  # Dedicated exports bind every wait to its original slot.
        self.publication.protected.update(self.candidates.get(_recipe_key(recipe), {}))

    def materialize(self, name, recipe, render, slot):
        slot = hashlib.sha256(json.dumps(slot).encode()).hexdigest()
        key = _recipe_key(recipe)
        if key in self.records:
            return self.records[key][0]
        for previous in self.candidates.get(key, {}).values():
            if self.link and previous["slot"] != slot:
                continue
            path = Path(previous["path"])
            try:
                if (path.name not in self.publication.original and path.parent == self.destination and not path.parent.is_symlink()
                        and path.suffix == ".mov" and path.resolve(strict=True) == path):
                    digest = digest_regular_file(path)
                    if digest.sha256 == previous["sha256"]:
                        self.checked[path] = digest
                        self.publication.protected.add(path)
                        self.records[key] = (path, dict(previous, slot=slot))
                        self.reused += 1
                        return path
            except (OSError, ValueError):
                pass
        if self.check_only:
            raise ValueError("MOVが未生成か、素材・描画条件が変わりました。収納できません。")
        name = self.publication.allocate(name, slot)
        path = self.stage / name
        with self.poses.for_source(recipe["psd"]):
            render(path)
        digest = digest_regular_file(path)
        self.checked[path] = digest
        self.records[key] = (path, dict(slot=slot, path=str(self.destination / name), sha256=digest.sha256))
        return path

    def attach(self, doc):
        doc["metadata"][_HISTORY] = {key: record for key, (_, record) in self.records.items()}
        doc["metadata"]["tachie_scope"] = self.publication.scope
        sign_timeline(doc)

    def verify(self):
        for path, expected in self.sources.items():
            if _source_digest(path) != expected:
                raise ValueError("書き出し中に素材が変更されました。")
        for path, expected in self.checked.items():
            if digest_regular_file(path) != expected:
                raise ValueError("書き出し中に素材またはMOVが変更されました。")
