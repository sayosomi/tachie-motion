"""Adapt a flat PNG folder to the existing in-memory layer and snapshot contracts."""
from contextvars import ContextVar
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import unicodedata

from PIL import Image
from psd_tools import PSDImage

from .selective_recipe import FileDigest, digest_regular_file

# One full visibility matrix per character must fit the 2M-character profile.
MAX_FILES = 200
MAX_TOTAL_PIXELS = 100_000_000

# Request-scoped, including FastAPI workers and asyncio.to_thread export jobs.
folder_access = ContextVar("png_folder_access", default=True)


def _order(path: Path):
    # Preserve exact filesystem names. Numeric ordering is for the stack only.
    name = unicodedata.normalize("NFC", path.name).casefold()
    parts = re.split(r"([0-9]+)", name)
    return tuple(int(part) if i % 2 else part for i, part in enumerate(parts)), path.name


def _members(folder: Path) -> list[Path]:
    if not folder_access.get():
        raise ValueError("PNGフォルダはローカル画面で開いてください。")
    files = []
    with os.scandir(folder) as entries:
        for entry in entries:
            if entry.name.startswith(".") or not entry.name.lower().endswith(".png"):
                continue
            if not entry.is_file(follow_symlinks=False):
                raise ValueError(f"PNGにリンクや通常ファイル以外が含まれています。{entry.name}")
            files.append(Path(entry.path))
            if len(files) > MAX_FILES:
                raise ValueError(f"PNGは1フォルダに{MAX_FILES}枚までです。")
    if not files:
        raise ValueError("フォルダ直下にPNGがありません。画像が入っているフォルダを選んでください。")
    return sorted(files, key=_order)


def folder_identity(folder: Path) -> tuple[int, int, int, int, int]:
    """Keep the numeric snapshot format. Folder mtime alone misses in-place edits."""
    directory = folder.stat()
    records = []
    total = 0
    for path in _members(folder):
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("PNGファイルが差し替えられました。")
        records.append((path.name, info.st_dev, info.st_ino, info.st_ctime_ns,
                        info.st_size, info.st_mtime_ns))
        total += info.st_size
    token = hashlib.sha256(json.dumps(records).encode()).digest()
    return (directory.st_dev, directory.st_ino, len(records), total, int.from_bytes(token[:16], "big"))


def folder_digest(folder: Path) -> FileDigest:
    """Bind the export recipe and pose cache to the ordered names and file bytes."""
    before = folder_identity(folder)
    records = [(path.name, digest_regular_file(path).sha256) for path in _members(folder)]
    if before != folder_identity(folder):
        raise ValueError("書き出し中にPNGフォルダが変更されました。")
    digest = hashlib.sha256(json.dumps(["png-folder-v1", records]).encode()).hexdigest()
    return FileDigest(digest, before[3], before)


class PngStack(PSDImage):
    """Use Pillow source-over for full-canvas PNGs without PSD float rounding."""

    def composite(self, viewport=None, **kwargs):
        canvas = Image.new("RGBA", self.size)
        for layer in self:
            if layer.visible:
                canvas.alpha_composite(layer.topil())
        return canvas.crop(viewport) if viewport and viewport != (0, 0, *self.size) else canvas


def load_png_folder(folder: Path, max_canvas_pixels: int) -> PSDImage:
    """Build normal, full-canvas pixel layers. Never write a converted PSD."""
    files = _members(folder)
    document = None
    for path in files:
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        with os.fdopen(os.open(path, flags), "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise ValueError("PNGファイルが差し替えられました。")
            try:
                with Image.open(stream, formats=["PNG"]) as image:
                    if image.is_animated:
                        raise ValueError(f"静止画のPNGを指定してください。{path.name}")
                    if document is None:
                        pixels = image.width * image.height
                        if pixels > max_canvas_pixels or pixels * len(files) > MAX_TOTAL_PIXELS:
                            raise ValueError("PNGの画素数が上限を超えています。画像のサイズや枚数を減らしてください。")
                        document = PngStack.new("RGBA", image.size)
                    elif image.size != document.size:
                        raise ValueError(f"PNGのサイズを {document.width} × {document.height} px に揃えてください。{path.name}")
                    rgba = image.convert("RGBA")
            except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
                raise ValueError(f"PNGを読み込めません。{path.name}") from exc
        name = unicodedata.normalize("NFC", path.stem)
        # Literal PNG names must not acquire PSDTool mandatory/radio semantics.
        if name.startswith(("!", "*")):
            name = "PNG " + name
        layer = document.create_pixel_layer(rgba, name=name)
        layer.visible = len(document) == 1
    assert document is not None
    return document
