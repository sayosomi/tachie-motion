"""Resolve-compatible character tracks with a single sample-accurate speech track."""
from pathlib import Path

from .otio_json import _clip, _range, _time, _track


def _reference(path: Path, target: Path, count: int, rate: int) -> dict:
    clip = _clip(path.name, path, count, rate)
    clip["media_references"]["DEFAULT_MEDIA"]["target_url"] = str(target)
    return clip


def production_timeline(title, fps, cast, rows, movies, waits, destination):
    tracks = [_track(c["name"], "Video", None) for c in cast]
    audio = _track("音声", "Audio", None)
    for track in [*tracks, audio]:
        track["children"] = []

    def gap(key):
        if key not in waits:
            return
        frames, images = waits[key]
        for track, image in zip(tracks, images, strict=True):
            clip = _reference(image, destination / image.name, 1, fps)
            clip["source_range"] = _range(frames, fps)
            track["children"].append(clip)
        audio["children"].append({
            "OTIO_SCHEMA": "Gap.1", "name": "", "metadata": {}, "effects": [],
            "markers": [], "enabled": True, "source_range": _range(frames, fps),
        })

    gap(None)
    for row in rows:
        samples, rate = row["wav"]["samples"], row["wav"]["sample_rate"]
        frames = (samples * fps + rate - 1) // rate
        source = target = Path(row["wavPath"])
        for track, character in zip(tracks, cast, strict=True):
            path = movies[character["id"], row["id"]]
            clip = _reference(path, destination / path.name, frames, fps)
            clip["source_range"]["duration"] = _time(samples, rate)
            track["children"].append(clip)
            if row["speakerId"] == character["id"]:
                source, target = path, destination / path.name
        audio["children"].append(_reference(source, target, samples, rate))
        gap(row["id"])
    return {
        "OTIO_SCHEMA": "Timeline.1", "name": title, "metadata": {},
        "global_start_time": _time(0, fps),
        "tracks": {"OTIO_SCHEMA": "Stack.1", "name": "tracks", "metadata": {},
                   "enabled": True, "effects": [], "markers": [], "source_range": None,
                   "children": [*tracks, audio]},
    }
