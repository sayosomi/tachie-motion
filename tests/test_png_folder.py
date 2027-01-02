"""PNG characters exercise the same saved visibility, previews and v5 export as PSDs."""
import base64
from io import BytesIO
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import wave

from PIL import Image

from tachie_motion.web.browser_preview_assets import layer_preview_assets, preview_source_status
from tachie_motion.web.preset_preview import preview_base_preset
from tachie_motion.web.production_export import export_production
from tachie_motion.web.service import describe_psd, describe_wav


class PngFolderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.folder = self.root / "立ち絵 た\u3099"
        self.folder.mkdir()
        self.path = str(self.folder)
        self.first = self.folder / "ポーズ2.PNG"
        other = Image.new("RGBA", (64, 48))
        other.paste("blue", (0, 0, 56, 44))
        other.save(self.folder / "ポーズ10.png")
        pose = Image.new("RGBA", (64, 48))
        pose.paste("red", (8, 8, 48, 40))
        pose.save(self.first)
        extra = Image.new("RGBA", pose.size)
        extra.paste((0, 255, 0, 128), (16, 8, 32, 24))
        extra.save(self.folder / "リボン.png")

    def test_mixed_width_digits_keep_default_and_stacking_in_numeric_order(self):
        self.first.rename(self.folder / "ポーズ２.PNG")
        for name in ("ポーズ１", "ポーズ3", "ポーズ１１", "ポーズ９"):
            Image.new("RGBA", (64, 48), "blue").save(self.folder / (name + ".png"))
        layers = describe_psd(self.path, include_preview=False)["layers"]
        self.assertEqual([layer["name"] for layer in layers],
                         ["ポーズ１", "ポーズ２", "ポーズ3", "ポーズ９", "ポーズ10", "ポーズ１１", "リボン"])
        self.assertEqual([layer["name"] for layer in layers if layer["visible"]], ["ポーズ１"])

    def test_order_visibility_and_alpha_in_both_preview_paths(self):
        (self.folder / "._foo.png").touch()
        (self.folder / "readme.txt").touch()
        (self.folder / "nested").mkdir()
        (self.folder / "nested" / "extra.png").touch()
        info = describe_psd(self.path)
        self.assertEqual(info["source_kind"], "png_folder")
        self.assertEqual((info["width"], info["height"]), (64, 48))
        self.assertEqual([(l["name"], l["visible"]) for l in info["layers"]],
                         [("ポーズ2", True), ("ポーズ10", False), ("リボン", False)])
        assets = layer_preview_assets(self.path, info["fingerprint"])
        self.assertTrue(assets["supported"])
        self.assertEqual(assets["source_identity"], info["source_identity"])
        self.assertEqual(assets["layers"][2]["rect"], [0, 0, 64, 48])
        states = [dict(path=str(i), visible=i != 1) for i in range(3)]
        result = preview_base_preset(self.path, info["fingerprint"], states, info["source_identity"])
        with Image.open(BytesIO(base64.b64decode(result["preview"].split(",")[1]))) as image:
            self.assertEqual(image.getpixel((0, 0))[3], 0)
            self.assertEqual(image.getpixel((10, 10)), (255, 0, 0, 255))
            self.assertEqual(image.getpixel((24, 16)), (127, 128, 0, 255))

    def test_membership_and_in_place_changes_invalidate_saved_states(self):
        for change in ("edit", "rename", "add", "remove"):
            before = describe_psd(self.path, include_preview=False)
            if change == "edit":
                stamp = self.folder.stat().st_mtime_ns
                Image.new("RGBA", (64, 48), "cyan").save(self.first)
                os.utime(self.folder, ns=(stamp, stamp))
            elif change == "rename":
                self.first.rename(self.folder / "ポーズ1.png")
            elif change == "add":
                shutil.copyfile(self.folder / "ポーズ1.png", self.first)
            else:
                self.first.unlink()
            with self.subTest(change=change):
                self.assertFalse(preview_source_status(
                    self.path, before["fingerprint"], before["source_identity"])["valid"])
                with self.assertRaises(ValueError):
                    layer_preview_assets(self.path, before["fingerprint"])

    def test_limits_apply_before_decoding_the_stack(self):
        with patch("tachie_motion.web.png_folder.MAX_FILES", 2):
            with self.assertRaisesRegex(ValueError, "2枚"):
                describe_psd(self.path)
        with patch("tachie_motion.web.png_folder.MAX_TOTAL_PIXELS", 64 * 48 * 2):
            with self.assertRaisesRegex(ValueError, "画素数"):
                describe_psd(self.path)

    def test_reject_inconsistent_invalid_or_linked_png_and_empty_folder(self):
        bad = self.folder / "bad.png"
        Image.new("RGB", (63, 48)).save(bad)
        with self.assertRaisesRegex(ValueError, "サイズ"):
            describe_psd(self.path)
        bad.write_bytes(b"not a png")
        with self.assertRaisesRegex(ValueError, "bad.png"):
            describe_psd(self.path)
        bad.unlink()
        bad.symlink_to(self.first)
        with self.assertRaisesRegex(ValueError, "リンク"):
            describe_psd(self.path)
        with self.assertRaisesRegex(ValueError, "PNG"):
            describe_psd(str(self.root))
        with self.assertRaises(ValueError):
            describe_psd("relative")

    def project(self, pcm=bytes(32000)):
        info = describe_psd(self.path, include_preview=False)
        wav = self.root / "voice.wav"
        with wave.open(str(wav), "wb") as stream:
            stream.setparams((1, 2, 48000, 0, "NONE", ""))
            stream.writeframes(pcm)
        paths = ["0", "1", "2"]
        poses = [dict(id=p, name=p, blinkEnabled=False, mouthMotionEnabled=False,
                      base=[dict(path=key, visible=key == p) for key in paths])
                 for p in paths[:2]]
        project = dict(
            format="tachie-motion-project", version=5, fps=30, exportResolution="original",
            naming=dict(projectName="png-test"), openingWait=dict(enabled=False), waitSeconds="0.2",
            wavs=[dict(id="row", wavPath=str(wav), wav=describe_wav(str(wav)),
                       speakerId="actor", waitAfter=True, waitSecondsOverride=None)],
            characters=[dict(
                id="actor", name="actor", openingWaitPresetId=None, waitOverrides=[],
                profile=dict(source=dict(path=self.path, fingerprint=info["fingerprint"], layerPaths=paths),
                             collection=dict(defaultId="0", items=poses)),
                animations=[dict(wavId="row", presetId="0", lipModeOverride=None,
                                 presetChanges=[dict(sample=8000, presetId="1")])])])
        return project

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg")
    def test_export_change_point_wait_reuse_and_modified_source(self):
        project = self.project()
        with patch("tachie_motion.web.selective_attestation._key_path", return_value=self.root / "key"):
            result = export_production(project, str(self.root))
            self.assertEqual((result["movies"], result["waits"], result["rendered"]), (1, 1, 2))
            self.assertTrue(Path(result["otio"]).is_file())
            mov, = Path(result["otio"]).parent.glob("0001*.mov")
            raw = subprocess.check_output([
                "ffmpeg", "-v", "error", "-i", str(mov), "-f", "rawvideo", "-pix_fmt", "rgba", "-"])
            frame = 64 * 48 * 4
            self.assertEqual(len(raw), frame * 10)
            self.assertLess(raw[4 * frame + 3], 5)  # transparent corner before switch
            self.assertGreater(raw[4 * frame + (20 * 64 + 20) * 4], 230)  # red
            self.assertGreater(raw[5 * frame + 2], 230)  # blue after switch
            self.assertGreater(raw[5 * frame + 3], 250)
            self.assertEqual(export_production(project, str(self.root))["reused"], 2)
            self.first.unlink()
            with self.assertRaisesRegex(ValueError, "変更"):
                export_production(project, str(self.root))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg")
    def test_phrase_loop_switch_and_wait_are_rendered_with_fixed_accessory(self):
        silent, voiced = bytes(3200), b"\x00\x20" * 1600
        project = self.project(silent * 2 + voiced * 10 + silent * 10)
        (self.root / "voice.lab").write_text("invalid LAB must not drive a PNG")
        actor = project["characters"][0]
        actor["animations"][0]["presetChanges"][0]["sample"] = 13 * 1600
        collection = actor["profile"]["collection"]
        collection["defaultId"] = "1"
        talk, loop = collection["items"]
        talk.update(mouthMotionEnabled=True, pngMotion=dict(kind="talk", paths=["0","1"], intervalMs=100))
        loop.update(pngMotion=dict(kind="loop", paths=["1","0"], intervalMs=100))
        for p in (talk, loop):
            p["base"][2]["visible"] = True

        def images(pattern):
            mov, = (self.root / "png-test").glob(pattern)
            raw = subprocess.check_output([
                "ffmpeg", "-v", "error", "-i", str(mov), "-f", "rawvideo", "-pix_fmt", "rgba", "-"])
            result = ""
            for start in range(0, len(raw), 64 * 48 * 4):
                self.assertGreater(raw[start + (16 * 64 + 24) * 4 + 1], 110)
                result += "R" if raw[start + (32 * 64 + 24) * 4] > 225 else "B"
            return result

        with patch("tachie_motion.web.selective_attestation._key_path", return_value=self.root / "key"):
            export_production(project, str(self.root))
            self.assertEqual(images("0001*.mov"), "RR" + "BBBRRRBBBR" + "R" + "BBBRRRBBB")
            self.assertEqual(images("wait*.mov"), "BBBRRR")
            self.assertEqual(export_production(project, str(self.root))["reused"], 2)
            talk["pngMotion"]["intervalMs"] = 200
            self.assertEqual(export_production(project, str(self.root))["reused"], 1)
            self.assertEqual(images("0001*.mov")[:13], "RRBBBBBBRRRRR")
            actor["animations"][0]["lipModeOverride"] = "none"
            export_production(project, str(self.root))
            self.assertEqual(images("0001*.mov"), "R" * 13 + "BBBRRRBBB")
