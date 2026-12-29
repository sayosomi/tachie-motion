"""Dedicated Resolve exports. The signed OTIO owns the recipe and exact MOV paths."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import tempfile
import unicodedata

from .atomic_rename import rename_noreplace
from .batch_publish import require_batch_recovery_clear
from .production_history import read_signed_timeline
from .production_publish import SNAPSHOT
from .selective_attestation import AUTH_KEY
from .selective_recipe import digest_regular_file
from .solo_output import published_media_identity


def revision(doc):
    return doc["metadata"][AUTH_KEY]["hmac_sha256"]


@contextmanager
def locked_folder(folder):
    try:
        import fcntl
    except ImportError as exc:
        raise ValueError("Resolve連携にはMacが必要です。") from exc
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


class Link:
    def __init__(self, path, doc):
        self.path = path
        self.doc = doc
        self.revision = revision(doc)
        self.project = json.loads(doc["metadata"][SNAPSHOT])
        self.records = doc["metadata"]["tachie_production_v5"]
        self.files = {Path(r["path"]): r["sha256"] for r in self.records.values()}
        if not self.files or len(self.files) != len(self.records) or any(
                p.parent != path.parent or p.suffix != ".mov" for p in self.files):
            raise ValueError("連携MOVの場所を確認できません。")

    def check_update(self, project, expected):
        if self.revision != expected:
            raise ValueError("別の画面で更新されました。Resolveから開き直してください。")

        def fixed(p):
            return (p["fps"], p["exportResolution"],
                    [(c["id"], c["profile"]["source"]) for c in p["characters"]],
                    [(w["id"], w["wavPath"], w["wav"]["source_identity"]) for w in p["wavs"]])

        if fixed(project) != fixed(self.project):
            raise ValueError("素材・順番・FPS・解像度の変更は別の作品名で書き出してください。")
        for path, sha in self.files.items():
            if os.path.lexists(path) and digest_regular_file(path).sha256 != sha:
                raise ValueError("外部で変更されたMOVがあります。更新を中止しました。")

    def check_layout(self, doc, exact):
        records = doc["metadata"]["tachie_production_v5"]
        if (self.doc["tracks"] != doc["tracks"] or
                set(self.files) != {Path(r["path"]) for r in records.values()}):
            raise ValueError("配置や素材の参照が変わります。別の作品名で書き出してください。")
        if exact and self.records.keys() != records.keys():
            raise ValueError("素材か描画条件が変わったため、元のMOVを復元できません。")


def read_link(path):
    path = Path(path)
    if (not path.is_absolute() or path.name != path.parent.name + ".otio"
            or path.resolve(strict=True) != path):
        raise ValueError("連携用に書き出した元のOTIOを選択してください。")
    require_batch_recovery_clear(path.parent)
    doc = read_signed_timeline(path)
    meta = doc.get("metadata", {})
    # Resolve may normalize the entire path, even when the parent directory
    # and the title originally used different Unicode forms on macOS.
    scope = meta.get("tachie_scope")
    if SNAPSHOT in meta and scope and scope != [str(path.parent), path.stem, None]:
        signed = Path(scope[0]) / (scope[1] + ".otio")
        if (unicodedata.normalize("NFC", str(signed)) == unicodedata.normalize("NFC", str(path))
                and signed.resolve(strict=True) == signed and path.samefile(signed)):
            path = signed
    if SNAPSHOT not in meta or meta.get("tachie_scope") != [str(path.parent), path.stem, None]:
        raise ValueError("このMacで作成した署名付き連携OTIOが必要です。")
    if [p for p in path.parent.iterdir() if p.suffix.lower() == ".otio"] != [path]:
        raise ValueError("連携専用フォルダに別のOTIOがあります。")
    return Link(path, doc)


def prepare_link(project, destination, fresh, expected):
    if Path(project["outputDir"]).resolve(strict=True) != destination.parent:
        raise ValueError("連携先と制作JSONの保存先が一致しません。")
    if fresh and expected == "create":
        return None
    if fresh or expected == "create":
        raise ValueError("新規連携には未使用の作品名が必要です。更新はResolveから開いてください。")
    old = read_link(destination / (destination.name + ".otio"))
    old.check_update(project, expected)
    return old


def move_verified(link, checked, trash):
    folder = link.path.parent
    if read_link(link.path).revision != link.revision:
        raise ValueError("収納中に連携OTIOが変更されました。")
    stage = Path(tempfile.mkdtemp(prefix="tachie-movies-", dir=folder))
    moved = []
    try:
        for path, sha in link.files.items():
            if published_media_identity(path) != checked[path].identity:
                raise ValueError("収納中にMOVが変更されました。")
            target = stage / path.name
            rename_noreplace(path, target)
            moved.append((path, target))
            if digest_regular_file(target).sha256 != sha:
                raise ValueError("収納中にMOVが変更されました。")
        if read_link(link.path).revision != link.revision:
            raise ValueError("収納中に連携OTIOが変更されました。")
        trash(stage)
    except BaseException as cause:
        failures = []
        for path, target in reversed(moved):
            try:
                rename_noreplace(target, path)
            except OSError:
                failures.append(path.name)
        if failures:
            raise OSError(f"収納失敗（{cause}）。元の場所に戻せなかった MOV が {len(failures)} 本あります。"
                          f"退避先とゴミ箱を確認してください。\n{stage}") from cause
        if stage.exists():
            stage.rmdir()
        raise
    return {"archived": len(moved)}
