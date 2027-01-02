"""Read local media and generate bounded PNG previews without source writes."""

from base64 import b64encode
from dataclasses import asdict
from io import BytesIO
from pathlib import Path

from psd_tools import PSDImage

from tachie_motion.audio.lab import inspect_adjacent_lab
from tachie_motion.presets import LayerState
from tachie_motion.psd.raster import composite_rgba
from tachie_motion.web.png_folder import load_png_folder
from tachie_motion.web.preview_frame import (
    file_identity, prepare_initial, preview_lock, publish,
)
from tachie_motion.psd.tree import walk_layers
from tachie_motion.psd.visibility import (
    apply_visibility, parse_index_path, resolve_layer,
)
from tachie_motion.timeline.media import probe_wav


MAX_CANVAS_PIXELS = 60_000_000


def local_file(raw: str, suffix: str) -> Path:
    path = Path(raw).expanduser()
    if not path.is_absolute():
        raise ValueError("Use an absolute local file path")
    if path.suffix.lower() != suffix or not path.is_file():
        raise ValueError("Expected an existing " + suffix + " file")
    return path.resolve(strict=True)


def character_source(raw: str) -> Path:
    path = Path(raw).expanduser()
    if path.is_absolute() and path.is_dir():
        return path.resolve(strict=True)
    if path.suffix.lower() == ".png":
        raise ValueError("PNGは画像が入っているフォルダを選んでください。")
    if path.is_absolute() and path.suffix.lower() != ".psd":
        raise ValueError("PSDファイルまたはPNGフォルダの場所を確認してください。")
    return local_file(raw, ".psd")


def load_psd(raw: str) -> PSDImage:
    path = character_source(raw)
    if path.is_dir():
        return load_png_folder(path, MAX_CANVAS_PIXELS)
    psd = PSDImage.open(path)
    if psd.width * psd.height > MAX_CANVAS_PIXELS:
        raise ValueError("PSD canvas exceeds the preview safety limit")
    return psd


def thumbnail(psd: PSDImage) -> str:
    image = composite_rgba(psd)
    image.thumbnail((900, 900))
    with BytesIO() as stream:
        image.save(stream, format="PNG")
        return "data:image/png;base64," + b64encode(stream.getvalue()).decode("ascii")


def describe_psd(raw: str, *, include_preview: bool = True) -> dict:
    source = character_source(raw)
    # Share the single-frame lock with preset requests. Never seed a frame
    # whose source changed during loading, compositing or PNG encoding.
    with preview_lock:
        identity = file_identity(source)
        psd = load_psd(str(source))
        if file_identity(source) != identity:
            raise ValueError("PSD changed during load; reload before editing")
        summaries = list(walk_layers(psd))
        layers = []
        for summary in summaries:
            data = asdict(summary)
            data["path"] = "/".join(map(str, summary.index_path))
            del data["index_path"]
            layers.append(data)
        if include_preview:
            states = tuple(LayerState(summary.index_path, summary.visible)
                           for summary in summaries)
            preview, candidate = prepare_initial(
                psd, str(source), identity, states,
                fallback=lambda: thumbnail(psd),
            )
        if file_identity(source) != identity:
            raise ValueError("PSD changed during preview; reload before editing")
        if include_preview:
            publish(candidate)
    return {
        **({"source_kind": "png_folder"} if source.is_dir() else {}),
        "width": psd.width,
        "height": psd.height,
        "layers": layers,
        "fingerprint": f"{identity[3]}:{identity[4]}",
        "source_identity": ":".join(map(str, identity)),
        **({"preview": preview} if include_preview else {}),
    }


def preview_mouth(raw: str, closed: str, opened: str, state: str) -> dict:
    if state not in ("closed", "open"):
        raise ValueError("Preview state must be closed or open")
    psd = load_psd(raw)
    a, b = parse_index_path(closed), parse_index_path(opened)
    if a == b:
        raise ValueError("Mouth layers must be distinct")
    for path in (a, b):
        if resolve_layer(psd, path).is_group():
            raise ValueError("Choose leaf mouth layers, not groups")
    if state == "closed":
        apply_visibility(psd, show=[closed], hide=[opened])
    else:
        apply_visibility(psd, show=[opened], hide=[closed])
    return {"preview": thumbnail(psd)}


def describe_wav(raw: str) -> dict:
    path = local_file(raw, ".wav")
    before = file_identity(path)
    timing = probe_wav(path)
    if file_identity(path) != before:
        raise ValueError("WAV changed during inspection")
    return {
        "samples": timing.samples,
        "sample_rate": timing.sample_rate,
        "duration_seconds": timing.samples / timing.sample_rate,
        # Full stat identity detects edits/replacements missed by duration and
        # sample-rate checks. Never treat sample counts alone as file identity.
        "source_identity": ":".join(map(str, before)),
    }


def read_registered_wav(raw: str, expected: str) -> bytes:
    """Return the verified bytes, without reopening a mutable path during delivery."""
    import os

    path = local_file(raw, ".wav")
    limit = 128 * 1024 * 1024
    size = path.stat().st_size
    if not 0 < size <= limit:
        raise ValueError("WAV playback requires a file between 1 byte and 128 MiB")
    changed = "WAVが登録時から変更されています。音声を確認して再登録してください。"
    if describe_wav(str(path))["source_identity"] != expected:
        raise ValueError(changed)
    with path.open("rb") as stream:
        def verify():
            info = os.fstat(stream.fileno())
            identity = (info.st_dev, info.st_ino, info.st_ctime_ns, info.st_size, info.st_mtime_ns)
            if info.st_size != size or ":".join(map(str, identity)) != expected:
                raise ValueError(changed)

        verify()
        data = stream.read(size)
        verify()
    if len(data) != size or ":".join(map(str, file_identity(path))) != expected:
        raise ValueError(changed)
    return data


def describe_wav_lab(raw: str, source_identity: str) -> dict:
    """Inspect exact LAB sibling using the already-registered WAV stat identity.

    Do not resolve the source pathname first: the LAB reader must detect a
    symlink instead of silently following it. No LAB contents are sent to UI.
    """
    import re

    wav = Path(raw).expanduser()
    if not wav.is_absolute() or wav.suffix.lower() != ".wav":
        raise ValueError("Expected an absolute WAV path")
    if (type(source_identity) is not str or len(source_identity) > 128
            or re.fullmatch(r"[0-9]+(:[0-9]+){4}", source_identity) is None):
        raise ValueError("Invalid registered WAV identity")
    import os
    import stat

    expected = tuple(int(field) for field in source_identity.split(":"))
    sibling = wav.with_suffix(".lab")
    try:
        before = os.lstat(sibling)
    except FileNotFoundError:
        before = None
    inspection = inspect_adjacent_lab(wav, expected_wav_identity=expected)
    identity = None
    if inspection.status == "valid":
        if before is None or not stat.S_ISREG(before.st_mode):
            return {"status": "invalid", "reason": "LAB changed during inspection",
                    "source_identity": None}
        try:
            after = os.lstat(sibling)
        except OSError:
            after = None
        if (after is None or
                tuple(getattr(before, field) for field in (
                    "st_dev", "st_ino", "st_ctime_ns", "st_size", "st_mtime_ns")) !=
                tuple(getattr(after, field) for field in (
                    "st_dev", "st_ino", "st_ctime_ns", "st_size", "st_mtime_ns"))):
            return {"status": "invalid", "reason": "LAB changed during inspection",
                    "source_identity": None}
        identity = ":".join(map(str, (before.st_dev, before.st_ino,
                    before.st_ctime_ns, before.st_size, before.st_mtime_ns)))
    return {"status": inspection.status, "reason": inspection.reason,
            "source_identity": identity}
