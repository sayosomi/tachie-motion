"""Confirming a fold is separate from releasing the signed media."""
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, patch

from tachie_motion.web.resolve_bridge import ResolveInbox


class FoldTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.queue = ResolveInbox(self.root)
        self.queue.started = 0
        self.token = "123456789-123456789"
        self.link = Mock(path=Path("/project/project.otio"), revision="a")
        self.link.project = {"fps": 24}
        self.link.doc = {"tracks": {"children": [{"children": [
            {"media_references": {"DEFAULT_MEDIA": {"target_url": path}}}
            for path in ("/project/a.mov", "/audio/b.wav")]}]}}
        self.link.files = {Path("/project/a.mov"): "digest"}
        self.enterContext(patch("tachie_motion.web.resolve_bridge.read_link", return_value=self.link))
        self.confirm = self.enterContext(patch("tachie_motion.web.resolve_bridge.dialog", return_value=True))
        self.archive = self.enterContext(patch("tachie_motion.web.resolve_bridge.archive"))
        self.restore = self.enterContext(patch("tachie_motion.web.resolve_bridge.restore"))

    def request(self, action, wav="b.wav", fps=24):
        stem = f"{action}-{fps}-{self.token}"
        csv = f"File Name,Clip Directory\na.mov,/project\n{wav},/audio\n"
        (self.root / (stem + ".csv")).write_bytes(csv.encode("utf-16"))
        self.queue.poll()
        self.queue.poll()
        return (self.root / (stem + "-ok")).is_dir()

    def test_only_matching_confirmed_commit_can_archive(self):
        self.assertTrue(self.request("fold"))
        self.archive.assert_not_called()
        self.assertTrue(self.request("commit"))
        self.archive.assert_called_once()
        self.request("commit")
        self.archive.assert_called_once()

    def test_cancel_cannot_commit(self):
        self.confirm.return_value = False
        self.assertFalse(self.request("fold"))
        self.assertFalse(self.request("commit"))
        self.archive.assert_not_called()

    def test_expired_confirmation_cannot_commit(self):
        with patch("tachie_motion.web.resolve_bridge.time.monotonic", return_value=1):
            self.assertTrue(self.request("fold"))
        with patch("tachie_motion.web.resolve_bridge.time.monotonic", return_value=122):
            self.assertFalse(self.request("commit"))
        self.archive.assert_not_called()

    def test_failed_archive_is_not_acknowledged_as_complete(self):
        self.assertTrue(self.request("fold"))
        self.archive.side_effect = OSError("cannot move")
        self.assertFalse(self.request("commit"))
        self.assertTrue((self.root / f"commit-24-{self.token}-failed").is_dir())
        self.assertNotIn(self.token, self.queue.approved)

    def test_revision_must_still_match(self):
        self.assertTrue(self.request("fold"))
        self.link.revision = "b"
        self.assertFalse(self.request("commit"))
        self.archive.assert_not_called()

    def test_reject_foreign_audio_or_wrong_rate(self):
        self.assertFalse(self.request("fold", wav="bgm.wav"))
        self.assertFalse(self.request("expand", fps=30))
        self.restore.assert_not_called()
        self.archive.assert_not_called()

    def test_ready_only_after_restore(self):
        self.assertTrue(self.request("expand"))
        self.restore.assert_called_once_with(self.link.path, self.link.revision)
        self.token += "1"
        self.restore.side_effect = OSError("no space")
        self.assertFalse(self.request("expand"))

    def test_interrupt_releases_the_waiting_menu_and_propagates(self):
        self.restore.side_effect = KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.request("expand")
        self.assertTrue((self.root / f"expand-24-{self.token}-failed").is_dir())

    def test_heartbeat_advances_and_stops_with_the_job(self):
        stem = f"expand-24-{self.token}"
        second = Event()
        signal = self.queue.signal

        def record(key, status):
            signal(key, status)
            if status == "live2":
                second.set()

        with patch.object(self.queue, "signal", side_effect=record):
            with self.queue.heartbeat(stem, interval=0.01):
                self.assertTrue(second.wait(2))
        self.assertFalse((self.root / f"{stem}-live1").exists())
        self.assertEqual(len(list(self.root.glob(f"{stem}-live*"))), 1)
