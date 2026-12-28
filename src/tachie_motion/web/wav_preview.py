"""Serve just the selected source frames from already verified PCM bytes."""
from io import BytesIO
import wave

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel

from tachie_motion.timeline.production import speech_range
from .service import read_registered_wav

router = APIRouter()


class PlaybackRequest(BaseModel):
    path: str
    source_identity: str
    source_range: dict | None = None


def preview_range(data, edit):
    if not edit:
        raise ValueError("WAVの使用範囲が不正です。")
    with wave.open(BytesIO(data), "rb") as source:
        samples, rate = source.getnframes(), source.getframerate()
        row = dict(wav=dict(samples=samples, sample_rate=rate), sourceRange=edit)
        if edit.get("rate") not in (24, 30, 60):
            raise ValueError("WAVの使用範囲が不正です。")
        start, count, fps = speech_range(row, edit["rate"])
        first = (start * rate + fps // 2) // fps
        last = min(samples, ((start + count) * rate + fps // 2) // fps)
        if first >= last:
            raise ValueError("WAVの試聴範囲が空です。")
        source.setpos(first)
        result = BytesIO()
        with wave.open(result, "wb") as output:
            output.setparams(source.getparams())
            output.writeframes(source.readframes(last - first))
        return result.getvalue()


@router.post("/api/wav-playback")
def wav_playback(payload: PlaybackRequest):
    """Serve only an explicitly requested bounded local WAV for browser listening.

    JSON POST keeps arbitrary file paths out of URL history and uses the
    existing same-origin request guard. Source media is never modified.
    """
    try:
        data = read_registered_wav(payload.path, payload.source_identity)
        return Response(
            data if payload.source_range is None else preview_range(data, payload.source_range),
            media_type="audio/wav",
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )
    except (ValueError, OSError, RuntimeError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc
