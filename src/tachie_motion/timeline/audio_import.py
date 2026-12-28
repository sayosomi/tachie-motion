"""Combine non-overlapping audio tracks into independent v5 WAV rows."""
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

from .still_timing import wait_frames


@dataclass(frozen=True)
class AudioClip:
    start: Fraction
    duration: Fraction
    path: str
    offset: Fraction
    track: int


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
    if duration < 0:
        raise ValueError("音声が重なっています。Resolveで重なりを解消してください。")
    if not duration:
        return None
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
    clips = sorted(clips, key=lambda clip: clip.start)
    opening = _wait(clips[0].start, fps)
    inspected = {}
    rows = []
    for index, clip in enumerate(clips):
        following = clips[index + 1].start if index + 1 < len(clips) else end
        if following < clip.start + clip.duration and index + 1 < len(clips):
            other = clips[index + 1].track
            raise ValueError(f"A{clip.track}とA{other}の音声が重なっています。トラックを選び直してください。")
        wait = _wait(following - clip.start - clip.duration, fps)
        name = Path(clip.path).name
        if clip.path not in inspected:
            try:
                inspected[clip.path] = inspect_wav(clip.path)
            except (OSError, ValueError, RuntimeError) as exc:
                raise ValueError(f"A{clip.track} の「{name}」を確認できません。元のPCM WAVの場所と形式を確認してください。") from exc
        wav = inspected[clip.path]
        row = dict(wavPath=clip.path, wav=wav, waitAfter=wait is not None, waitSecondsOverride=wait)
        if include_track:
            row["track"] = clip.track
        pcm = Fraction(wav["samples"], wav["sample_rate"])
        if clip.offset or clip.duration != pcm:
            start, frames = clip.offset * fps, clip.duration * fps
            if start.denominator != 1 or frames.denominator != 1:
                raise ValueError(f"「{name}」の使用範囲をフレーム境界に合わせてください。")
            if clip.offset >= pcm or (clip.offset + clip.duration - pcm) * fps >= 1:
                raise ValueError(f"「{name}」の使用範囲が元WAVを超えています。")
            row["sourceRange"] = dict(start=int(start), duration=int(frames), rate=fps)
        rows.append(row)
    return dict(fps=fps, openingWait=dict(enabled=opening is not None, secondsOverride=opening),
                wavs=rows)
