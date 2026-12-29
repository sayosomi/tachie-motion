"""Local metadata handoff, no Resolve or system dialogs required."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts.install_resolve import install
from tachie_motion.web import resolve_bridge as bridge


class ResolveBridgeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.inbox = self.root / "連携"
        self.menu = self.root / "Utility"
        install(self.menu, self.inbox)
        self.csv = 'File Name,Clip Directory,Frames\r\n"0001_01_話,者.mov",/Movie/作品,24\r\n'

    def test_menu_actions_and_removal(self):
        files = list(self.menu.glob("*.lua"))
        self.assertEqual(len(files), 4)
        self.assertTrue(all(str(self.inbox) in p.read_text() for p in files))
        for label in ("03 収納", "04 復元"):
            script = (self.menu / f"{label}.lua").read_text()
            self.assertNotIn("-- INCLUDE", script)
            self.assertIn("timeline:CreateCompoundClip", script)
            self.assertIn("video:DecomposeInPlace", script)
        foreign = self.menu / "other.lua"
        foreign.write_text("keep")
        install(self.menu, self.inbox, remove=True)
        self.assertEqual(list(self.menu.iterdir()), [foreign])
        files[0].write_text("keep")
        with self.assertRaises(ValueError):
            install(self.menu, self.inbox)
        self.assertEqual(files[0].read_text(), "keep")

    def test_one_fresh_request_only(self):
        stale = self.inbox / "archive.csv"
        stale.write_bytes(self.csv.encode("utf-16"))
        os.utime(stale, (1, 1))
        (self.inbox / "restore.csv").symlink_to(stale)
        inbox = bridge.ResolveInbox(self.inbox)
        path = self.inbox / "edit.csv"
        path.write_bytes(self.csv.encode("utf-16"))
        # Some file systems timestamp writes just before the current clock tick.
        inbox.started = 2_000_000_000
        with patch.object(bridge, "run") as run:
            inbox.poll()
            run.assert_not_called()
            inbox.poll()
            inbox.poll()
            run.assert_called_once_with("edit", Path("/Movie/作品/0001_01_話,者.mov"))
        self.assertFalse(path.exists())
        self.assertTrue(stale.exists())

    def test_archive_menu_labels_and_colors_both_halves_of_the_compound(self):
        script = (self.menu / "03 収納.lua").read_text()
        self.assertIn('local title = "【tachie-motion】" .. before.dir:match("([^/]+)$")\n', script)
        self.assertIn('local color = "Teal"', script)
        for track in ("video", "audio"):
            self.assertIn(f"{track}:SetClipColor(color)", script)

    def test_reject_extra_rows_and_directory_components(self):
        for data in [self.csv + "a.mov,/other,20", self.csv.replace("0001", "../0001"),
                     self.csv.replace("/Movie", "Movie")]:
            with self.assertRaises(ValueError):
                bridge.source_from_csv(data.encode())

    def test_cancel_does_not_archive(self):
        with patch.object(bridge, "read_link") as read, patch.object(
            bridge, "dialog", return_value=False
        ), patch.object(bridge, "archive") as archive:
            path = self.root / "generated.mov"
            read.return_value.files = {path: "digest"}
            bridge.run("archive", path)
            archive.assert_not_called()
