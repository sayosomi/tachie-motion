"""Dedicated 127.0.0.1:8766 service; never forwarded by Tailscale Serve.

This service is intentionally NOT mounted on the public/tailnet Web API.
Access requires a browser request from the configured local UI, with exact
Host/Origin and a non-simple JSON POST header (CSRF protection).
"""

import asyncio
import subprocess

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
from typing import Literal

from tachie_motion.web.finder_drop import FinderDrop, resolve_drop
from tachie_motion.web.native_picker import PickerUnavailable, choose_local_source

PORT = 8766


def editor_origins(port: int) -> frozenset[str]:
    if port not in (8765, 8768):
        raise ValueError("Unsupported local editor port")
    return frozenset((f"http://127.0.0.1:{port}", f"http://localhost:{port}"))


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.state.editor_origins = editor_origins(8765)
dialog_lock = asyncio.Lock()


class PickerRequest(BaseModel):
    kind: Literal["psd", "wav", "output_dir"]
    initial_dir: str | None = None
    multiple: bool = False


@app.middleware("http")
async def only_local_editor(request: Request, call_next):
    if request.headers.get("host") != f"127.0.0.1:{PORT}":
        return JSONResponse({"detail": "Invalid picker host"}, status_code=403)
    if not request.client or request.client.host != "127.0.0.1":
        return JSONResponse({"detail": "Remote picker requests are forbidden"}, status_code=403)
    origin = request.headers.get("origin")
    if origin not in app.state.editor_origins:
        return JSONResponse({"detail": "Local editor origin required"}, status_code=403)
    cors = {"Access-Control-Allow-Origin": origin, "Vary": "Origin"}
    if request.method == "OPTIONS" and request.url.path in ("/pick", "/drop"):
        method = request.headers.get("access-control-request-method", "").upper()
        requested = {x.strip().lower() for x in
                     request.headers.get("access-control-request-headers", "").split(",") if x.strip()}
        if method != "POST" or not requested.issubset({"content-type", "x-tachie-picker"}):
            return JSONResponse({"detail": "Invalid preflight"}, status_code=403)
        return Response(status_code=204, headers={
            **cors, "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "Content-Type, X-Tachie-Picker",
        })
    if request.method == "POST":
        if request.url.path not in ("/pick", "/drop"):
            return JSONResponse({"detail": "Unknown picker action"}, status_code=404, headers=cors)
        if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
            return JSONResponse({"detail": "JSON required"}, status_code=415, headers=cors)
        if request.headers.get("x-tachie-picker") != "1":
            return JSONResponse({"detail": "Picker request header required"}, status_code=403, headers=cors)
    elif request.method != "GET" or request.url.path != "/health":
        return JSONResponse({"detail": "Not found"}, status_code=404, headers=cors)
    response = await call_next(request)
    response.headers.update(cors)
    return response


@app.get("/health")
def health():
    return {"picker": "mac-local", "ready": True}


@app.post("/pick")
async def pick(payload: PickerRequest):
    if payload.multiple and payload.kind != "wav":
        raise HTTPException(status_code=422, detail="Multiple selection is WAV only")
    if dialog_lock.locked():
        raise HTTPException(status_code=409, detail="A Finder dialog is already open")
    async with dialog_lock:
        try:
            options = {"initial_dir": payload.initial_dir}
            if payload.multiple:
                options["multiple"] = True
            return await asyncio.to_thread(choose_local_source, payload.kind, **options)
        except PickerUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/drop")
async def drop(payload: FinderDrop):
    if dialog_lock.locked():
        raise HTTPException(status_code=409, detail="Finderでの選択が終わってからドロップしてください。")
    async with dialog_lock:
        try:
            paths = await asyncio.to_thread(resolve_drop, payload)
        except (ValueError, OSError, subprocess.SubprocessError) as exc:
            raise HTTPException(status_code=400, detail=(
                "元ファイルを特定できません。Finderで選ぶボタンを使ってください。"
            )) from exc
    return {"status": "selected", "paths": paths, "path": paths[0]}
