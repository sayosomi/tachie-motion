"""Launch current Mac Web UI + isolated local-only Finder picker on demand.

No Tailscale changes, background daemons, source media writes or git checkout.
Owned subprocesses are stopped on exit; pre-existing port occupants are untouched.
"""

import argparse
import json
from pathlib import Path
import socket
import subprocess
import sys
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_WEB_PORT = 8765
PICKER_PORT = 8766


def require_free(port: int) -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", port))
        except OSError as exc:
            raise RuntimeError(
                f"127.0.0.1:{port} is already in use; stop the existing server first"
            ) from exc


def healthy(url: str, *, picker: bool, web_port: int = DEFAULT_WEB_PORT) -> bool:
    headers = {"Origin": f"http://127.0.0.1:{web_port}"} if picker else {}
    try:
        with urlopen(Request(url, headers=headers), timeout=2) as response:
            obj = json.load(response)
            return response.status == 200 and (
                obj.get("ready") is True if picker else obj.get("ok") is True
            )
    except (OSError, ValueError, TimeoutError):
        return False


def stop_owned(process: subprocess.Popen | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


def main(argv=()) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, choices=(8765, 8768), default=DEFAULT_WEB_PORT)
    web_port = parser.parse_args(argv).port
    if sys.platform != "darwin":
        print("BLOCKED: Mac Finder launcher requires macOS", flush=True)
        return 1
    web = picker = None
    try:
        require_free(web_port)
        require_free(PICKER_PORT)
        if not (ROOT / "frontend" / "node_modules").is_dir():
            raise RuntimeError("frontend/node_modules missing; run npm --prefix frontend install")
        subprocess.run(["npm", "--prefix", "frontend", "run", "build"],
                       cwd=ROOT, check=True, timeout=180)
        web = subprocess.Popen([sys.executable, "-m", "tachie_motion.web.cli",
                                "--port", str(web_port)], cwd=ROOT)
        picker = subprocess.Popen([sys.executable, "-m",
                                   "tachie_motion.web.picker_cli", "--editor-port", str(web_port)], cwd=ROOT)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if any(p.poll() is not None for p in (web, picker)):
                raise RuntimeError("One of the local servers terminated early")
            if healthy(f"http://127.0.0.1:{web_port}/api/health", picker=False) and healthy(
                f"http://127.0.0.1:{PICKER_PORT}/health", picker=True, web_port=web_port
            ):
                print(f"MAC_READY: http://127.0.0.1:{web_port}/", flush=True)
                print("Finder picker ready (127.0.0.1:8766 only); Ctrl+C to stop", flush=True)
                while all(p.poll() is None for p in (web, picker)):
                    time.sleep(0.25)
                raise RuntimeError("One of the servers exited")
            time.sleep(0.2)
        raise RuntimeError("Local Web or Finder picker health check timed out")
    except KeyboardInterrupt:
        return 0
    except (RuntimeError, OSError, subprocess.CalledProcessError,
            subprocess.TimeoutExpired) as exc:
        print(f"BLOCKED: {exc}", flush=True)
        return 1
    finally:
        stop_owned(picker)
        stop_owned(web)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
