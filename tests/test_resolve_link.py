"""End-to-end linked exports using temporary synthetic media and isolated signing."""
import json
from pathlib import Path
import shutil
import tempfile
import unittest
import unicodedata
from unittest.mock import patch

from test_production_export import fixture
from tachie_motion.web.production_export import export_production


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg")
class ResolveLinkTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.enterContext(patch("tachie_motion.web.selective_attestation._key_path",
                                return_value=self.root / "history.key"))
        self.project = fixture(self.root)
        self.project["outputDir"] = str(self.root)
        self.first = self.export("create")
        self.path = Path(self.first["otio"])
        self.folder = self.path.parent

    def export(self, revision=None):
        return export_production(self.project, str(self.root), link=revision)

    def movies(self):
        return {p.name: p.read_bytes() for p in self.folder.glob("*.mov")}

    def test_round_trip(self):
        from tachie_motion.web.resolve_bridge import read_link, restore, archive
        before = self.movies()
        self.assertEqual(len(before), 10)
        tracks = json.loads(self.path.read_text())["tracks"]
        other = self.folder / "foreign.mov"
        other.write_bytes(b"keep")
        # The signed snapshot must not be separable from its original timeline.
        saved = self.path.read_bytes()
        doc = json.loads(saved)
        doc["metadata"]["tachie_resolve_project_v1"] = "{}"
        self.path.write_text(json.dumps(doc))
        with self.assertRaises(ValueError):
            archive(self.path, self.first["revision"], self.fail)
        self.path.write_bytes(saved)
        trash = self.root / "trash"
        archive(self.path, self.first["revision"], lambda folder: folder.rename(trash))
        self.assertEqual(self.movies(), {"foreign.mov": b"keep"})
        self.assertEqual(read_link(self.path).project, self.project)
        self.assertEqual(restore(self.path)["rendered"], 10)
        self.assertEqual(before | {"foreign.mov": b"keep"}, self.movies())
        self.assertEqual(json.loads(self.path.read_text())["tracks"], tracks)
        self.assertEqual(restore(self.path)["rendered"], 0)

    def test_grant_and_update(self):
        old = self.first["revision"]
        before = self.movies()
        for rev in [None, "create", "0"*64]:
            with self.assertRaises(ValueError):
                self.export(rev)
        self.project["characters"][0]["profile"]["collection"]["blinkTiming"]["closedMs"] = 200
        result = self.export(old)
        self.assertEqual(result["rendered"], 5)
        self.assertEqual(before.keys(), self.movies().keys())
        with self.assertRaises(ValueError):
            self.export(old)
        same = self.path.read_bytes(), self.movies()
        self.project["wavs"].reverse()
        with self.assertRaises(ValueError):
            self.export(result["revision"])
        self.assertEqual(same, (self.path.read_bytes(), self.movies()))

    def test_mixed_unicode_folder_and_title(self):
        from tachie_motion.web.resolve_bridge import selected_link, read_link
        parent = self.root / unicodedata.normalize("NFD", "ビデオ")
        parent.mkdir()
        if not (self.root / "ビデオ").exists():
            self.skipTest("Requires a Unicode normalization-insensitive filesystem")
        self.project["outputDir"] = str(parent)
        self.project["naming"]["projectName"] = "デモ"
        result = export_production(self.project, str(parent), link="create")
        link = read_link(result["otio"])
        movie = next(iter(link.files))
        for form in ("NFC", "NFD"):
            incoming = Path(unicodedata.normalize(form, str(movie)))
            self.assertEqual(selected_link(incoming).path, link.path)

    def test_restore_other_files_even_if_one_name_is_taken(self):
        from tachie_motion.web.resolve_bridge import archive, read_link
        before = self.movies()
        last = list(read_link(self.path).files)[-1]

        def conflict(stage):
            last.write_bytes(b"new occupant")
            raise OSError("trash unavailable")

        with self.assertRaisesRegex(OSError, "trash unavailable") as failure:
            archive(self.path, self.first["revision"], conflict)
        stage, = self.folder.glob("tachie-movies-*")
        self.assertIn(str(stage), str(failure.exception))
        self.assertEqual(list(stage.iterdir()), [stage / last.name])
        self.assertEqual((stage / last.name).read_bytes(), before[last.name])
        self.assertEqual(self.movies(), before | {last.name: b"new occupant"})

    def test_fail_closed(self):
        from tachie_motion.web.resolve_bridge import archive, restore
        before = self.movies()
        def fail(_):
            raise OSError("trash unavailable")
        with self.assertRaises(OSError):
            archive(self.path, self.first["revision"], fail)
        self.assertEqual(before, self.movies())
        extra = self.folder / "shared.otio"
        extra.write_bytes(self.path.read_bytes())
        with self.assertRaises(ValueError):
            archive(self.path, self.first["revision"], self.fail)
        extra.unlink()
        wait = self.folder / "wait_01_0001.mov"
        wait.write_bytes(b"foreign")
        for action in (lambda: archive(self.path, self.first["revision"], self.fail),
                       lambda: restore(self.path)):
            with self.assertRaises(ValueError):
                action()
        self.assertEqual(wait.read_bytes(), b"foreign")
        wait.write_bytes(before[wait.name])
        wav = Path(self.project["wavs"][0]["wavPath"])
        wav.unlink()
        with self.assertRaises((ValueError, OSError)):
            archive(self.path, self.first["revision"], self.fail)
        self.assertEqual(before, self.movies())
