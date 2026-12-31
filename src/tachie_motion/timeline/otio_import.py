"""Read the linear, local WAV subset of OpenTimelineIO."""
from fractions import Fraction
from pathlib import Path

from .audio_import import AudioClip, choose_tracks, import_rows, track_summary, wav_path
from .clip_volume import VOLUME_EFFECT, otio_volume
from .still_timing import wait_frames


def _number(value):
    if type(value) not in (int, float) or not 0 <= value <= 2**53 - 1:
        raise ValueError("OTIOの時刻が不正です。")
    return Fraction(str(value))


def _seconds(time):
    rate = _number(time["rate"])
    if not 1 <= rate <= 1_000_000 or rate.denominator != 1:
        raise ValueError("OTIOの時間単位が不正です。")
    return _number(time["value"]) / rate


def _reference(item):
    if item["OTIO_SCHEMA"] == "Clip.1":
        ref = item["media_reference"]
    else:
        refs = item["media_references"]
        key = item.get("active_media_reference_key", "DEFAULT_MEDIA")
        if not isinstance(refs, dict) or key not in refs:
            raise ValueError("OTIOの有効なメディア参照が見つかりません。")
        ref = refs[key]
    if ref["OTIO_SCHEMA"] != "ExternalReference.1":
        raise ValueError("外部WAVを参照するクリップだけに対応しています。")
    return ref


def _check_edit(item):
    effects = item.get("effects", [])
    # Resolve emits clip volume even on normal-speed speech.
    unsupported = any(
        effect.get("OTIO_SCHEMA") != "Effect.1" or
        effect.get("metadata", {}).get("Resolve_OTIO", {}).get("Effect Name") !=
        VOLUME_EFFECT for effect in effects
    )
    if item.get("enabled", True) is not True or unsupported:
        raise ValueError("無効な音声やエフェクト付きの音声には対応していません。")


def _check_container(item, length):
    scope = item.get("source_range")
    if scope is not None and (_seconds(scope["start_time"]) or _seconds(scope["duration"]) != length):
        raise ValueError("範囲を切り出したトラックには対応していません。")


def _other_track_duration(track):
    """Use only edit metadata. Excluded media can be offline or unsupported."""
    try:
        if track.get("source_range") is not None:
            return _seconds(track["source_range"]["duration"])
        length = Fraction()
        for item in track["children"]:
            if item.get("OTIO_SCHEMA") == "Transition.1":
                continue  # Transitions overlap the adjacent edits.
            scope = item.get("source_range")
            if scope is None:
                scope = _reference(item)["available_range"]
            length += _seconds(scope["duration"])
        return length
    except (KeyError, TypeError, AttributeError, ValueError):
        # Unknown lengths on unselected tracks must not block import.
        return Fraction()


def _collect(stack, tracks, selected, fps):
    _check_edit(stack)
    clips = []
    end = Fraction()
    included = set()
    for number, track in choose_tracks(tracks, selected):
        included.add(id(track))
        if track["kind"] != "Audio" or track["OTIO_SCHEMA"] != "Track.1":
            raise ValueError("通常の音声トラックを指定してください。")
        _check_edit(track)
        cursor = Fraction()
        for item in track["children"]:
            _check_edit(item)
            if item["OTIO_SCHEMA"] == "Gap.1":
                cursor += _seconds(item["source_range"]["duration"])
                continue
            if item["OTIO_SCHEMA"] not in ("Clip.1", "Clip.2"):
                raise ValueError("音声のネストやトランジションには対応していません。")
            ref = _reference(item)
            path = wav_path(ref["target_url"])
            available = ref.get("available_range")
            source = item.get("source_range")
            if source is None:
                source = available
            if source is None:
                raise ValueError("音声クリップの長さがありません。")
            duration = _seconds(source["duration"])
            origin = _seconds(available["start_time"]) if available is not None else 0
            offset = _seconds(source["start_time"]) - origin
            if duration <= 0 or offset < 0:
                raise ValueError(f"「{Path(path).name}」の使用範囲が不正です。")
            clips.append(AudioClip(cursor, duration, path, offset, number,
                                   otio_volume(item.get("effects", []))))
            if len(clips) > 2000:
                raise ValueError("WAVは2000件まで取り込めます。")
            cursor += duration
        _check_container(track, cursor)
        end = max(end, cursor)
    if stack.get("source_range") is not None:
        end = max(end, _seconds(stack["source_range"]["duration"]))
    else:
        # Without an explicit range the longest track sets the stack duration.
        for track in stack["children"]:
            if id(track) not in included:
                length = _other_track_duration(track)
                if length > end:
                    end = max(end, Fraction(wait_frames(length, fps), fps))
    _check_container(stack, end)
    return clips, end


def read_audio_timeline(document, inspect_wav, default_fps=30, *, list_tracks=False, selected=None):
    if not isinstance(document, dict) or document.get("OTIO_SCHEMA") != "Timeline.1":
        raise ValueError("OTIOのタイムラインを選んでください。")
    start = document.get("global_start_time")
    fps = _number(start["rate"]) if start is not None else default_fps
    if fps not in (24, 30, 60):
        raise ValueError("対応するタイムラインは24・30・60 fpsです。")
    fps = int(fps)
    stack = document["tracks"]
    if stack["OTIO_SCHEMA"] != "Stack.1":
        raise ValueError("タイムラインのトラック構成が不正です。")
    tracks = [t for t in stack["children"] if t.get("kind") != "Video"]
    if any(track.get("kind") != "Audio" for track in tracks):
        raise ValueError("通常の音声トラックを指定してください。")
    if list_tracks:
        return dict(fps=fps, tracks=[
            track_summary(number, track.get("name"), sum(
                child.get("OTIO_SCHEMA") in ("Clip.1", "Clip.2", "Stack.1") for child in track["children"]))
            for number, track in enumerate(tracks, 1)
        ])
    clips, end = _collect(stack, tracks, selected, fps)
    return import_rows(clips, end, fps, inspect_wav, include_track=selected is not None)
