"""Run with the project venv, outside Resolve's embedded Python."""
import csv
import io
import json
import os
import stat
import time
import unicodedata
from pathlib import Path
import subprocess
from urllib.parse import urlencode
from urllib.request import urlopen

from .production_export import export_production
from .resolve_link import read_link

INBOX = Path.home() / "Library/Application Support/tachie-motion/resolve"
BASE = "http://127.0.0.1:8768"


def restore(path):
    link = read_link(path)
    return export_production(link.project, str(link.path.parent.parent),
                             link=link.revision, exact=True)


def archive(path, expected, trash):
    """Preflight the original render plan without publishing or encoding."""
    link = read_link(path)
    if expected != link.revision:
        raise ValueError("確認後に連携OTIOが変更されました。")
    return export_production(link.project, str(link.path.parent.parent),
                             link=expected, exact=True, trash=trash)


def mac_trash(folder):
    script = '''use framework "Foundation"
on run argv
    set url to current application's NSURL's fileURLWithPath:(item 1 of argv)
    set manager to current application's NSFileManager's defaultManager()
    set ok to manager's trashItemAtURL:url resultingItemURL:(missing value) |error|:(missing value)
    if not (ok as boolean) then error "ゴミ箱へ移動できません。"
end run'''
    subprocess.run(["/usr/bin/osascript", "-e", script, str(folder)], check=True)


def dialog(message, confirm=False):
    buttons = 'buttons {"キャンセル", "収納"} default button 1 cancel button 1' if confirm else 'buttons {"OK"} giving up after 12'
    script = ('on run argv\nactivate\ndisplay dialog (item 1 of argv) with title "tachie-motion" '
              + buttons + '\nend run')
    return subprocess.run(["/usr/bin/osascript", "-e", script, message]).returncode == 0


def normalized(path):
    return unicodedata.normalize("NFC", str(path))


def run(action, selected):
    folder = selected.parent
    path = folder / (folder.name + ".otio")
    # Resolve may return decomposed Japanese file names on macOS.
    try:
        link = read_link(path)
    except (OSError, ValueError):
        canonical = Path(normalized(path))
        if canonical == path or not path.samefile(canonical):
            raise
        path = canonical
        link = read_link(path)
    if normalized(selected) not in {normalized(p) for p in link.files}:
        raise ValueError("選択したMOVは連携用の生成履歴と一致しません。")
    if action == "edit":
        try:
            with urlopen(BASE + "/api/health", timeout=3) as response:
                if not json.load(response).get("ok"):
                    raise ValueError()
        except (ValueError, OSError) as exc:
            raise ValueError("先にこの版の start.command を起動してください。") from exc
        url = BASE + "/#" + urlencode({"resolve": str(path), "revision": link.revision})
        subprocess.run(["/usr/bin/open", "-a", "Google Chrome", url], check=True)
    elif action == "archive":
        size = sum(p.lstat().st_size for p in link.files if p.exists())
        message = (f"{path.stem} 全体の生成MOV {len(link.files)}本（{size/1e6:.1f} MB）を"
                   f"ゴミ箱に移しますか？\n{path.parent}\n\n他の作品で使用中の同じ素材もオフラインになります。"
                   "元PSD・WAV・LABとOTIOは保管してください。")
        if dialog(message, True):
            archive(path, link.revision, mac_trash)
            dialog("収納しました。復元を確認してからゴミ箱内の対象フォルダを削除してください。")
    elif action == "restore":
        result = restore(path)
        dialog(f"{path.stem} のMOVを{result['rendered']}本復元しました。Resolveで「02 更新・再リンク」を実行してください。")


def _identity(st):
    return st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns, st.st_size


def source_from_csv(data):
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    reader = csv.DictReader(io.StringIO(data.decode(encoding), newline=""))
    row = next(reader, None)
    if not row or next(reader, None) is not None:
        raise ValueError("素材を1件選択してください。")
    name = row.get("File Name", "")
    directory = Path(row.get("Clip Directory", ""))
    if not directory.is_absolute() or Path(name).name != name or not name.endswith(".mov"):
        raise ValueError("ResolveのCSVにMOVの参照がありません。")
    return directory / name


class ResolveInbox:
    """Consume only fresh local metadata while the Mac editor is running."""
    def __init__(self, inbox):
        self.inbox = inbox
        self.started = time.time_ns()
        self.pending = {}

    def poll(self):
        if (self.inbox.is_symlink() or not self.inbox.exists() or not self.inbox.is_dir() or
                self.inbox.stat().st_mode & 0o077):
            return
        for action in ("edit", "archive", "restore"):
            path = self.inbox / (action + ".csv")
            try:
                st = path.lstat()
            except FileNotFoundError:
                continue
            if (not stat.S_ISREG(st.st_mode) or st.st_mtime_ns < self.started
                    or not 0 < st.st_size <= 1024 * 1024 or st.st_nlink != 1):
                continue
            identity = _identity(st)
            if self.pending.get(path) != identity:
                self.pending[path] = identity
                continue
            try:
                with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
                    if _identity(os.fstat(f.fileno())) != identity:
                        continue
                    data = f.read(st.st_size)
                if _identity(path.lstat()) != identity:
                    continue
                path.unlink()
                self.pending.pop(path, None)
                run(action, source_from_csv(data))
            except Exception as error:
                dialog(str(error))
