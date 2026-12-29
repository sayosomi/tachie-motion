"""Exchange Resolve metadata and per-request status with a running Mac editor."""
from contextlib import contextmanager
import csv
import io
import os
from pathlib import Path
import re
import stat
from threading import Event, Thread
import time

_REQUEST = re.compile(r"(fold|commit|expand)-(24|30|60)-([0-9]{1,12}-[0-9]{1,12})")
_STATUS = re.compile(r"(.+)-(busy|ok|failed|live[0-9]+)")


def sources_from_csv(data):
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    reader = csv.DictReader(io.StringIO(data.decode(encoding), newline=""))
    paths = []
    for row in reader:
        name = row.get("File Name") or ""
        directory = Path(row.get("Clip Directory") or "")
        if (not directory.is_absolute() or Path(name).name != name
                or Path(name).suffix.lower() not in (".mov", ".wav")):
            raise ValueError("ResolveのCSVに有効な参照がありません。")
        paths.append(directory / name)
    return paths


def source_from_csv(data):
    paths = sources_from_csv(data)
    if len(paths) != 1 or paths[0].suffix != ".mov":
        raise ValueError("生成MOVを1件選択してください。")
    return paths[0]


def _identity(st):
    return st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns, st.st_size


class MetadataInbox:
    def __init__(self, inbox):
        self.inbox = inbox
        self.started = time.time_ns()
        self.pending = {}

    def _read(self, path):
        st = path.lstat()
        if (not stat.S_ISREG(st.st_mode) or st.st_mtime_ns < self.started
                or not 0 < st.st_size <= 64 * 1024 * 1024 or st.st_nlink != 1):
            return
        identity = _identity(st)
        if self.pending.get(path) != identity:
            self.pending[path] = identity
            return
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
            if _identity(os.fstat(f.fileno())) != identity:
                return
            data = f.read(st.st_size)
        if _identity(path.lstat()) == identity:
            path.unlink()
            self.pending.pop(path, None)
            return data

    def requests(self):
        try:
            mode = self.inbox.lstat().st_mode
            if not stat.S_ISDIR(mode) or mode & 0o077:
                return
            entries = list(self.inbox.iterdir())
        except OSError:
            # Resolve integration is optional and can be removed while running.
            return
        for path in entries:
            try:
                status = _STATUS.fullmatch(path.name)
                if status and _REQUEST.fullmatch(status[1]):
                    if time.time() - path.lstat().st_mtime > 300:
                        path.rmdir()  # Only our empty status directories.
                    continue
                match = _REQUEST.fullmatch(path.stem)
                if not match and path.name not in ("edit.csv", "archive.csv", "restore.csv"):
                    continue
                if path.suffix == ".csv":
                    data = self._read(path)
                    if data:
                        yield path.stem, match, data
            except OSError:
                continue

    def signal(self, stem, status):
        # Resolve's internal Lua can list media folders, without arbitrary file IO.
        (self.inbox / f"{stem}-{status}").mkdir(mode=0o700)

    @contextmanager
    def heartbeat(self, stem, interval=5):
        """Let Lua distinguish a long render from a terminated launcher."""
        stopped = Event()

        def tick():
            count = 0
            while not stopped.wait(interval):
                try:
                    self.signal(stem, f"live{count + 1}")
                    if count:
                        (self.inbox / f"{stem}-live{count}").rmdir()
                except OSError:
                    return
                count += 1

        worker = Thread(target=tick, daemon=True)
        worker.start()
        try:
            yield
        finally:
            stopped.set()
            worker.join()
