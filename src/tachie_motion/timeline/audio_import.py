"""Combine Resolve audio tracks into independent v5 WAV rows."""
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

from .placement import silences
from .still_timing import wait_frames


@dataclass(frozen=True)
class AudioClip:
    start: Fraction
    duration: Fraction
    path: str
    offset: Fraction
    track: int
    volume_db: float | None = 0  # None means the edit cannot be represented as fixed gain.


def track_summary(number, name, count):
    label = name if isinstance(name, str) else ""
    return dict(number=number, name=label.encode("utf-8", "replace").decode(), count=count)


def choose_tracks(tracks, selected):
    """Use one-based audio numbers, including empty tracks, never display names."""
    if selected is None:
        return enumerate(tracks, 1)
    numbers = set(selected)
    if not numbers or len(numbers) != len(selected) or not numbers <= set(range(1, len(tracks) + 1)):
        raise ValueError("読み込む音声トラックを選び直してください。")
    return ((i, tracks[i - 1]) for i in sorted(numbers))


def wav_path(url):
    if not isinstance(url, str) or re.search(r"[\x00-\x1f\x7f]", url):
        raise ValueError("WAVの参照先が不正です。")
    path = url
    if url.lower().startswith("file:"):
        parsed = urlsplit(url)
        if parsed.netloc.lower() not in ("", "localhost") or parsed.query or parsed.fragment:
            raise ValueError("ローカルのWAVを参照してください。")
        path = unquote(parsed.path, errors="strict")
        if re.match(r"^/[A-Za-z]:/", path):
            path = path[1:]
    if (not Path(path).is_absolute() or path.replace("\\", "/").startswith("//")
            or len(path) > 8192 or re.search(r"[\x00-\x1f\x7f\ud800-\udfff]", path)):
        raise ValueError("WAVはローカルの絶対パスまたはfile URIで指定してください。")
    if Path(path).suffix.lower() != ".wav":
        raise ValueError("音声トラックにはWAVだけを配置してください。")
    return path


def _wait(duration, fps):
    if duration > 3600:
        raise ValueError("1か所の待機は3600秒までです。")
    frames = wait_frames(duration, fps)
    micros = (frames * 1_000_000 + fps // 2) // fps
    return f"{micros // 1_000_000}.{micros % 1_000_000:06d}".rstrip("0").rstrip(".")


def import_rows(clips, end, fps, inspect_wav, *, include_track=False):
    if not clips:
        raise ValueError("音声トラックにWAVがありません。")
    if len(clips) > 2000:
        raise ValueError("WAVは2000件まで取り込めます。")
    clips = sorted(clips, key=lambda clip: (clip.start, clip.track))
    intervals = [(c.start, c.start + c.duration) for c in clips]
    track_ends = {}
    for clip, (start, stop) in zip(clips, intervals, strict=True):
        if start < track_ends.get(clip.track, 0):
            raise ValueError(f"A{clip.track}内で音声が重なっています。別のトラックに分けてください。")
        track_ends[clip.track] = stop
    # Older callers without track selection only need absolute timing for overlaps.
    timed = include_track or any(b[0] < a[1] for a, b in zip(intervals, intervals[1:]))
    if timed and any((v * fps).denominator != 1 or v * fps >= 2**53
                     for v in [end, *(n for pair in intervals for n in pair)]):
        raise ValueError("タイムラインの音声をフレーム境界に合わせてください。")
    pauses = {i: _wait(length, fps) for i, length in silences(intervals, end)}
    opening = pauses.get(None)
    inspected = {}
    rows = []
    for index, clip in enumerate(clips):
        wait = pauses.get(index)
        name = Path(clip.path).name
        if clip.path not in inspected:
            try:
                inspected[clip.path] = inspect_wav(clip.path)
            except (OSError, ValueError, RuntimeError) as exc:
                raise ValueError(f"A{clip.track} の「{name}」を確認できません。元のPCM WAVの場所と形式を確認してください。") from exc
        wav = inspected[clip.path]
        row = dict(wavPath=clip.path, wav=wav, waitAfter=wait is not None, waitSecondsOverride=wait)
        if clip.volume_db is None:
            row["volumeSkipped"] = True
        elif clip.volume_db:
            row["clipVolumeDb"] = clip.volume_db
        if include_track:
            row["track"] = clip.track
        pcm = Fraction(wav["samples"], wav["sample_rate"])
        if timed:
            row["timelineStart"] = int(clip.start * fps)
        if timed or clip.offset or clip.duration != pcm:
            start, frames = clip.offset * fps, clip.duration * fps
            if start.denominator != 1 or frames.denominator != 1:
                raise ValueError(f"「{name}」の使用範囲をフレーム境界に合わせてください。")
            if clip.offset >= pcm or (clip.offset + clip.duration - pcm) * fps >= 1:
                raise ValueError(f"「{name}」の使用範囲が元WAVを超えています。")
            row["sourceRange"] = dict(start=int(start), duration=int(frames), rate=fps)
        rows.append(row)
    return dict(fps=fps, openingWait=dict(enabled=opening is not None, secondsOverride=opening),
                wavs=rows)
