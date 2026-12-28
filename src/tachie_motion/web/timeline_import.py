"""Bounded OTIO/DRT file upload. No server path is accepted for the timeline itself."""
import asyncio
import json
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request

from tachie_motion.timeline.drt_import import read_drt
from tachie_motion.timeline.otio_import import read_audio_timeline
from .service import describe_wav

router = APIRouter()
IMPORT_PATH = "/api/production/import-timeline"


def _read(data, fps, drt, list_tracks, selected):
    if drt:
        try:
            return read_drt(data, describe_wav, list_tracks=list_tracks, selected=selected)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
    try:
        document = json.loads(data)
    except (ValueError, RecursionError) as exc:
        raise HTTPException(400, "OTIOのJSONを解析できません。") from exc
    try:
        return read_audio_timeline(document, describe_wav, fps, list_tracks=list_tracks, selected=selected)
    except (KeyError, TypeError, AttributeError, IndexError, UnicodeError) as exc:
        raise HTTPException(400, "OTIOのトラックまたは時刻の形式が不正です。") from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post(IMPORT_PATH)
async def import_timeline(request: Request, fps: Literal["24", "30", "60"] = "30",
                          list_tracks: bool = False, track: list[int] | None = Query(None)):
    data = bytearray()
    async for block in request.stream():
        if len(data) + len(block) > 16_000_000:
            raise HTTPException(413, "タイムラインは16 MBまでです。")
        data.extend(block)
    drt = request.headers["content-type"].split(";")[0].strip().lower() == "application/octet-stream"
    return await asyncio.to_thread(_read, data, int(fps), drt, list_tracks, track)
