"""Resolve-compatible character tracks with sample-accurate, separate speaker tracks."""
from fractions import Fraction
from pathlib import Path

from .clip_volume import volume_effect
from .placement import plan
from .otio_json import _clip, _range, _time, _track


def _reference(path: Path, target: Path, count: int, rate: int) -> dict:
    clip = _clip(path.name, path, count, rate)
    clip["media_references"]["DEFAULT_MEDIA"]["target_url"] = str(target)
    return clip


def _silence(count, rate):
    return {"OTIO_SCHEMA": "Gap.1", "name": "", "metadata": {}, "effects": [],
            "markers": [], "enabled": True, "source_range": _range(count, rate)}


def speech_range(row, fps):
    samples, rate = row["wav"]["samples"], row["wav"]["sample_rate"]
    if "sourceRange" not in row:
        return 0, samples, rate
    edit = row["sourceRange"]
    if not isinstance(edit, dict) or set(edit) != {"start", "duration", "rate"}:
        raise ValueError("WAVの使用範囲が不正です。")
    start, count, scale = edit["start"], edit["duration"], edit["rate"]
    available = (samples * fps + rate - 1) // rate
    if (any(type(n) is not int for n in (start, count, scale)) or scale not in (24, 30, 60)
            or start < 0 or count <= 0 or start * rate >= samples * scale
            or (start + count) * rate >= samples * scale + rate
            or (start + count) * fps > available * scale):
        raise ValueError("WAVの使用範囲が素材の長さを超えています。")
    return start, count, scale


def _audio_clip(track, row, source, target, fps):
    samples, rate = row["wav"]["samples"], row["wav"]["sample_rate"]
    start, count, scale = speech_range(row, fps)
    clip = _reference(source, target, samples, rate)
    if row.get("clipVolumeDb", 0):
        clip["effects"] = [volume_effect(row["clipVolumeDb"])]
    track["children"].append(clip)
    # Never extend an audio reference beyond the actual PCM. A shorter
    # edit only sets the out point in OTIO, leaving the MOV intact.
    clip["source_range"]["start_time"] = _time(start, scale)
    used = Fraction(samples, rate) - Fraction(start, scale)
    extra = Fraction(count, scale) - used
    if extra > 0:
        clip["source_range"]["duration"] = _time(used.numerator, used.denominator)
        track["children"].append(_silence(extra.numerator, extra.denominator))
    else:
        clip["source_range"]["duration"] = _time(count, scale)


def _placed_tracks(layout, tracks, fps, cast, rows, movies, waits, public):
    for n, (character, track) in enumerate(zip(cast, tracks, strict=True)):
        actor = character["id"]
        children = track["children"]

        def pause(cursor):
            if cursor in layout.pauses:
                key, frames = layout.pauses[cursor]
                path = waits[key][1][n]
                children.append(_reference(path, public(path), frames, fps))
                return cursor + frames
            return cursor

        cursor = pause(0)
        for left, right, index in layout.video[actor]:
            if left != cursor:
                raise ValueError("立ち絵の配置がタイムラインと一致しません。")
            row = rows[index]
            path = movies[actor, row["id"]]
            samples, rate = row["wav"]["samples"], row["wav"]["sample_rate"]
            clip = _reference(path, public(path), (samples * fps + rate - 1) // rate, fps)
            # A listener returning after an interruption resumes at elapsed
            # source time, including the original Resolve in-point.
            offset = row["sourceRange"]["start"] + left - row["timelineStart"]
            clip["source_range"] = dict(_range(right-left, fps), start_time=_time(offset, fps))
            children.append(clip)
            cursor = pause(right)
        if cursor != layout.end:
            raise ValueError("立ち絵の終了位置がタイムラインと一致しません。")

    names = {c["id"]: c["name"] for c in cast}
    anonymous = 0
    for actor, indexes in layout.audio:
        if actor is None:
            anonymous += 1
            name = "キャラなし" + (f" {anonymous}" if anonymous > 1 else "")
        else:
            name = names[actor]
        track = _track(name, "Audio", None)
        track["children"] = []
        cursor = 0
        for index in indexes:
            row = rows[index]
            start = row["timelineStart"]
            if cursor < start:
                track["children"].append(_silence(start-cursor, fps))
            path = Path(row["wavPath"]) if actor is None else movies[actor, row["id"]]
            _audio_clip(track, row, path, path if actor is None else public(path), fps)
            cursor = start + row["sourceRange"]["duration"]
        if cursor < layout.end:
            track["children"].append(_silence(layout.end-cursor, fps))
        tracks.append(track)


def _sequential_tracks(tracks, fps, cast, rows, movies, waits, public, include_unassigned):
    speaking = {row["speakerId"] for row in rows}
    audio = {c["id"]: _track(c["name"], "Audio", None) for c in cast if c["id"] in speaking}
    if include_unassigned and None in speaking:
        audio[None] = _track("キャラなし", "Audio", None)
    for track in audio.values():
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
        start, count, scale = speech_range(row, fps)
        frames = (samples * fps + rate - 1) // rate
        source = target = Path(row["wavPath"])
        for track, character in zip(tracks, cast, strict=True):
            path = movies[character["id"], row["id"]]
            clip = _reference(path, public(path), frames, fps)
            clip["source_range"] = dict(_range(count, scale), start_time=_time(start, scale))
            track["children"].append(clip)
            if row["speakerId"] == character["id"]:
                source, target = path, public(path)
        for speaker, track in audio.items():
            if row["speakerId"] != speaker:
                track["children"].append(_silence(count, scale))
                continue
            _audio_clip(track, row, source, target, fps)
        gap(row["id"])
    tracks.extend(audio.values())


def production_timeline(title, fps, cast, rows, movies, waits, destination, stage, *,
                        include_unassigned, layout=None):
    def public(path):
        return destination / path.name if path.parent == stage else path

    tracks = [_track(c["name"], "Video", None) for c in cast]
    for track in tracks:
        track["children"] = []
    if layout is None:
        layout = plan(rows, fps, waits, cast, include_unassigned)
    if layout is not None:
        _placed_tracks(layout, tracks, fps, cast, rows, movies, waits, public)
    else:
        _sequential_tracks(tracks, fps, cast, rows, movies, waits, public, include_unassigned)
    return {
        "OTIO_SCHEMA": "Timeline.1", "name": title, "metadata": {},
        "global_start_time": _time(0, fps),
        "tracks": {"OTIO_SCHEMA": "Stack.1", "name": "tracks", "metadata": {},
                   "enabled": True, "effects": [], "markers": [], "source_range": None,
                   "children": tracks},
    }
