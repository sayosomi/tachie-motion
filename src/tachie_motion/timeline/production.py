"""Resolve-compatible character tracks with sample-accurate, separate speaker tracks."""
from pathlib import Path

from .otio_json import _clip, _range, _time, _track


def _reference(path: Path, target: Path, count: int, rate: int) -> dict:
    clip = _clip(path.name, path, count, rate)
    clip["media_references"]["DEFAULT_MEDIA"]["target_url"] = str(target)
    return clip


def _silence(count, rate):
    return {"OTIO_SCHEMA": "Gap.1", "name": "", "metadata": {}, "effects": [],
            "markers": [], "enabled": True, "source_range": _range(count, rate)}


def production_timeline(title, fps, cast, rows, movies, waits, destination, stage, *, include_unassigned):
    def public(path):
        return destination / path.name if path.parent == stage else path

    tracks = [_track(c["name"], "Video", None) for c in cast]
    speaking = {row["speakerId"] for row in rows}
    audio = {c["id"]: _track(c["name"], "Audio", None) for c in cast if c["id"] in speaking}
    if include_unassigned and None in speaking:
        audio[None] = _track("キャラなし", "Audio", None)
    for track in [*tracks, *audio.values()]:
        track["children"] = []

    def gap(key):
        if key not in waits:
            return
        frames, clips = waits[key]
        for track, path in zip(tracks, clips, strict=True):
            track["children"].append(_reference(path, public(path), frames, fps))
        for track in audio.values():
            track["children"].append(_silence(frames, fps))

    gap(None)
    for row in rows:
        samples, rate = row["wav"]["samples"], row["wav"]["sample_rate"]
        frames = (samples * fps + rate - 1) // rate
        source = target = Path(row["wavPath"])
        for track, character in zip(tracks, cast, strict=True):
            path = movies[character["id"], row["id"]]
            clip = _reference(path, public(path), frames, fps)
            clip["source_range"]["duration"] = _time(samples, rate)
            track["children"].append(clip)
            if row["speakerId"] == character["id"]:
                source, target = path, public(path)
        for speaker, track in audio.items():
            track["children"].append(_reference(source, target, samples, rate)
                                     if row["speakerId"] == speaker else _silence(samples, rate))
        gap(row["id"])
    return {
        "OTIO_SCHEMA": "Timeline.1", "name": title, "metadata": {},
        "global_start_time": _time(0, fps),
        "tracks": {"OTIO_SCHEMA": "Stack.1", "name": "tracks", "metadata": {},
                   "enabled": True, "effects": [], "markers": [], "source_range": None,
                   "children": [*tracks, *audio.values()]},
    }
