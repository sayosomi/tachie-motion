"""Resolve a Finder drop on the Mac picker service, without importing file data."""

from collections import defaultdict
import json
from pathlib import Path
import stat
import subprocess
import sys
from typing import Literal
import unicodedata

from pydantic import BaseModel, Field


class DroppedFile(BaseModel):
    name: str = Field(min_length=1, max_length=1024)
    size: int = Field(ge=0, strict=True)
    modified: int = Field(strict=True)


class FinderDrop(BaseModel):
    kind: Literal["wav", "psd"]
    files: list[DroppedFile] = Field(min_length=1, max_length=256)


# Only the drag pasteboard, never the general clipboard or Finder selection.
_READ_PATHS = """
ObjC.import('AppKit')
function readPaths(board) {
    const items = board.pasteboardItems
    const paths = []
    if (!items || items.count > 256) return []
    for (let i = 0; i < items.count; i++) {
        const value = ObjC.unwrap(items.objectAtIndex(i).stringForType('public.file-url'))
        if (!value) return []
        const url = $.NSURL.URLWithString(value)
        const host = ObjC.unwrap(url.host)
        if (!url.isFileURL || (host && host !== "localhost")) return []
        paths.push(ObjC.unwrap(url.path))
    }
    return paths
}
JSON.stringify(readPaths($.NSPasteboard.pasteboardWithName($.NSPasteboardNameDrag)))
"""


def drag_paths() -> list[str]:
    if sys.platform != "darwin":
        raise ValueError("Mac required")
    result = subprocess.run(
        ["/usr/bin/osascript", "-l", "JavaScript", "-e", _READ_PATHS],
        capture_output=True, timeout=5, check=True,
    )
    paths = json.loads(result.stdout)
    if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
        raise ValueError("Unexpected drag data")
    return paths


def resolve_drop(drop: FinderDrop) -> list[str]:
    """Require a unique match for each browser File and preserve browser order."""
    if drop.kind == "psd" and len(drop.files) != 1:
        raise ValueError("One PSD per character")
    paths = drag_paths()
    if len(paths) != len(drop.files):
        raise ValueError("Drop count mismatch")
    matches = defaultdict(list)
    for raw in paths:
        path = Path(raw)
        if not path.is_absolute() or path.suffix.lower() != "." + drop.kind:
            raise ValueError("Unsupported drop")
        info = path.stat()
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("Not a regular file")
        key = (unicodedata.normalize("NFC", path.name), info.st_size, info.st_mtime_ns // 1_000_000)
        matches[key].append(raw)
    ordered = []
    for item in drop.files:
        key = (unicodedata.normalize("NFC", item.name), item.size, item.modified)
        candidates = matches.pop(key, [])
        if len(candidates) != 1:
            raise ValueError("Ambiguous or stale drag")
        ordered.append(candidates[0])
    return ordered
