"""Publish only verified owned files. A different timeline may still use an old MOV."""
from contextlib import suppress
import hashlib
import os
from pathlib import Path
from uuid import uuid4

from .batch_publish import publish_batch, require_batch_recovery_clear
from .selective_recipe import digest_regular_file
from .solo_output import _identity, published_media_identity


SNAPSHOT = "tachie_resolve_project_v1"


def timeline_stem(title, actor):
    if actor is None:
        return title
    return "solo-" + hashlib.sha256(actor.encode()).hexdigest()[:16] + "-" + title[:48]


def _timelines(folder):
    return {p: published_media_identity(p) for p in folder.iterdir() if p.suffix.lower() == ".otio"}


class ProductionPublication:
    def __init__(self, folder, title, actor, read):
        self.folder = folder
        self.target = folder / (timeline_stem(title, actor) + ".otio")
        self.scope = [str(folder), title, actor]
        self.original = {self.target.name: None}
        self.hashes = {}
        self.replaceable = {}
        self.protected = set()
        self.candidates = {}
        self.linked = False
        self.before = {}
        if not folder.exists():
            return
        require_batch_recovery_clear(folder)
        self.before = _timelines(folder)
        unknown = False
        for path, identity in self.before.items():
            try:
                doc = read(path)
                scope = doc["metadata"]["tachie_scope"]
                records = doc["metadata"]["tachie_production_v5"]
                if (scope[:2] != self.scope[:2] or
                        path.stem != timeline_stem(title, scope[2]) or
                        published_media_identity(path) != identity):
                    raise ValueError("Different project")
            except (KeyError, ValueError, OSError, RecursionError, TypeError, IndexError):
                if path == self.target:
                    raise ValueError("既存のOTIOを照合できないため上書きしません。別の保存先を選んでください。")
                unknown = True
                continue
            if SNAPSHOT in doc["metadata"]:
                self.linked = True
            if path == self.target:
                self.hashes[path.name] = digest_regular_file(path).sha256
                self.original[path.name] = _identity(path)
            for key, record in records.items():
                media = Path(record["path"])
                if media.parent != folder or media.suffix != ".mov":
                    raise ValueError("出力履歴の保存先が一致しません")
                self.candidates.setdefault(key, {})[media] = record
                if path != self.target:
                    self.protected.add(media)
                else:
                    self.replaceable[record["slot"]] = record
        if unknown:
            self.replaceable.clear()

    def allocate(self, name, slot):
        old = self.replaceable.get(slot)
        if old:
            path = Path(old["path"])
            if path not in self.protected and path.name not in self.original:
                prior = _identity(path)
                if prior is None or digest_regular_file(path).sha256 == old["sha256"]:
                    self.hashes[path.name] = old["sha256"]
                    self.original[path.name] = prior
                    return path.name
        while name in self.original or self.folder / name in self.protected or os.path.lexists(self.folder / name):
            name = Path(name).stem + "_" + uuid4().hex[:8] + ".mov"
        self.original[name] = None
        return name

    def publish(self, stage, checked):
        existing = {p: d for p, d in checked.items() if p.parent == self.folder}
        other = {p: v for p, v in self.before.items() if p != self.target}

        def verify(final):
            now = _timelines(self.folder)
            now.pop(self.target, None)
            if now != other:
                raise ValueError("保存中に他のOTIOが変更されました")
            if final and any(digest_regular_file(p) != d for p, d in existing.items()):
                raise ValueError("保存中に再利用MOVが変更されました")

        if _timelines(self.folder) != self.before:
            raise ValueError("書き出し中にOTIOが変更されました")

        def verify_backup(name, saved):
            if digest_regular_file(saved).sha256 != self.hashes[name]:
                raise ValueError("保存中に上書き対象が変更されました")

        return publish_batch(
            validate_backup=verify_backup,
            folder=self.folder, stage=stage, timeline_name=self.target.stem,
            movie_names=[Path(k).stem for k in self.original if k.endswith(".mov")],
            original=self.original, validate_external=verify,
            expected_stage={name: checked[stage / name].identity for name in self.original})


def clean_stage(stage, checked):
    for path, expected in checked.items():
        if path.parent == stage and not stage.is_symlink():
            with suppress(OSError, ValueError):
                if _identity(path) != expected.identity[:2] + expected.identity[3:]:
                    continue
                # A successful link changes ctime. Recheck content on rollback.
                if (_identity(stage.parent / path.name) == _identity(path)
                        or digest_regular_file(path).sha256 == expected.sha256):
                    path.unlink()
    with suppress(OSError):
        stage.rmdir()
