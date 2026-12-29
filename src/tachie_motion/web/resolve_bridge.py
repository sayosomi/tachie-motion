"""Run with the project venv, outside Resolve's embedded Python."""
import json
import time
import unicodedata
from pathlib import Path
import subprocess
from urllib.parse import urlencode
from urllib.request import urlopen

from .production_export import export_production
from .resolve_link import read_link
from .resolve_handoff import MetadataInbox, source_from_csv, sources_from_csv

INBOX = Path.home() / "Library/Application Support/tachie-motion/resolve"
BASE = "http://127.0.0.1:8768"


def restore(path, expected=None):
    link = read_link(path)
    if expected is not None and expected != link.revision:
        raise ValueError("復元前に連携OTIOが変更されました。")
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


def selected_link(selected):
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
    return link


def confirm_archive(link, fold=False):
    size = sum(p.lstat().st_size for p in link.files if p.exists())
    intro = "映像と音声を複合クリップにまとめ、" if fold else ""
    message = (f"{intro}{link.path.stem} 全体の生成MOV {len(link.files)}本（{size/1e6:.1f} MB）を"
               f"ゴミ箱に移しますか？\n{link.path.parent}\n\n他の作品で使用中の同じ素材もオフラインになります。"
               "元PSD・WAV・LABとOTIOは保管してください。")
    return dialog(message, True)


def run(action, selected):
    link = selected_link(selected)
    path = link.path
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
        if confirm_archive(link):
            archive(path, link.revision, mac_trash)
            dialog("収納しました。復元を確認してからゴミ箱内の対象フォルダを削除してください。")
    elif action == "restore":
        result = restore(path)
        dialog(f"{path.stem} のMOVを{result['rendered']}本復元しました。Resolveで「02 更新・再リンク」を実行してください。")


def verified_timeline(data, fps):
    paths = sources_from_csv(data)
    movie = next((p for p in paths if p.suffix == ".mov"), None)
    if not movie:
        raise ValueError("連携用のMOVがありません。")
    link = selected_link(movie)
    expected = {normalized(item["media_references"]["DEFAULT_MEDIA"]["target_url"])
                for track in link.doc["tracks"]["children"] for item in track["children"]
                if "media_references" in item}
    if {normalized(p) for p in paths} != expected or fps != link.project["fps"]:
        raise ValueError("素材一覧またはFPSが異なります。連携OTIOを読み込んだ専用タイムラインを開いてください。")
    return link


class ResolveInbox(MetadataInbox):
    """Only the exact timeline approved before grouping may release MOVs."""
    def __init__(self, inbox):
        super().__init__(inbox)
        self.approved = {}

    def _process(self, match, data):
        action, fps, token = match.groups()
        link = verified_timeline(data, int(fps))
        if action == "fold":
            if not confirm_archive(link, fold=True):
                return False
            self.approved[token] = (link.path, link.revision, time.monotonic() + 120)
        elif action == "commit":
            grant = self.approved.pop(token, None)
            if not grant or grant[:2] != (link.path, link.revision) or grant[2] < time.monotonic():
                raise ValueError("収納の確認が失効しました。もう一度実行してください。")
            archive(link.path, link.revision, mac_trash)
        else:
            restore(link.path, link.revision)
        return True

    def poll(self):
        self.approved = {k: v for k, v in self.approved.items() if v[2] >= time.monotonic()}
        for stem, match, data in self.requests():
            try:
                if not match:
                    run(stem, source_from_csv(data))
                    continue
                if any((self.inbox / f"{stem}-{s}").exists() for s in ("busy", "ok", "failed")):
                    continue
                self.signal(stem, "busy")
                try:
                    success = self._process(match, data)
                except Exception:
                    self.signal(stem, "failed")
                    raise
                self.signal(stem, "ok" if success else "failed")
            except Exception as error:
                dialog(str(error))
