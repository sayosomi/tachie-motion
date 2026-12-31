"""Verify Open poses and regeneration using only synthetic source media."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import wave

from PIL import Image

from tachie_motion.web.production_export import export_production
from tachie_motion.web.resolve_bridge import archive, restore
from tachie_motion.web.service import describe_psd, describe_wav
from test_production_export import fixture as production
from test_web_api import fixture as mouth_source


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg")
class OpenExportTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch("tachie_motion.web.selective_attestation._key_path",
                                return_value=self.root / "test.key"))
        self.project = production(self.root)
        psd, wav, closed, opened = mouth_source(self.root)
        # Seven frames at 30 fps, last one just a single silent sample.
        self.pcm = b"\0\0" * 1600 + b"\x00\x20" * 8000 + b"\0\0"
        with wave.open(str(wav), "wb") as stream:
            stream.setparams((1, 2, 48000, 0, "NONE", ""))
            stream.writeframes(self.pcm)
        actor, row = self.project["characters"][0], self.project["wavs"][0]
        row.update(wavPath=str(wav), wav=describe_wav(str(wav)), waitAfter=False)
        self.project.update(characters=[actor], wavs=[row], exportResolution="original",
                            outputDir=str(self.root))
        info = describe_psd(str(psd))
        actor["profile"]["source"] = dict(path=str(psd), fingerprint=info["fingerprint"],
                                          layerPaths=[item["path"] for item in info["layers"]])
        base = [dict(path=item["path"], visible=item["visible"]) for item in info["layers"]]
        mouth = dict(closed=[dict(path=closed, visible=True), dict(path=opened, visible=False)],
                     opened=[dict(path=closed, visible=False), dict(path=opened, visible=True)])
        preset = dict(id="normal", name="通常", base=base, blinkEnabled=False, openMouth=mouth)
        actor["profile"]["collection"].update(
            defaultId="normal", motionGroups={"mouth": [opened.split("/")[0]]},
            items=[preset, dict(preset, id="still", mouthMotionEnabled=False)])
        self.animation = dict(wavId=row["id"], presetId="normal",
                              lipModeOverride=None, presetChanges=[])
        actor["animations"] = [self.animation]

    def heights(self, result):
        tracks = json.loads(Path(result["otio"]).read_text())["tracks"]["children"]
        clip = tracks[0]["children"][1]  # after opening wait
        mov = clip["media_references"]["DEFAULT_MEDIA"]["target_url"]
        cmd = ["ffmpeg", "-v", "error", "-i", mov]
        self.assertEqual(subprocess.check_output(cmd + ["-f", "s16le", "-"]), self.pcm)
        raw = subprocess.check_output(cmd + ["-pix_fmt", "rgba", "-f", "rawvideo", "-"])
        self.assertEqual(len(raw), 64 * 64 * 4 * 7)
        alpha = Image.frombytes("RGBA", (64, 64 * 7), raw).getchannel("A")
        return [sum(alpha.getpixel((20, i * 64 + y)) > 127 for y in range(10, 30))
                for i in range(7)]

    def test_override_and_return_to_preset_during_same_sound(self):
        self.animation.update(lipModeOverride="open", presetChanges=[
            dict(sample=4800, presetId="still"), dict(sample=6400, presetId="normal")])
        result = export_production(self.project, str(self.root))
        self.assertEqual(self.heights(result), [4, 6, 12, 4, 12, 6, 4])

    def test_clip_volume_changes_only_open_video_and_otio_not_pcm(self):
        row = self.project["wavs"][0]
        row.update(timelineStart=15, sourceRange=dict(start=1, duration=5, rate=30),
                   clipVolumeDb=-15)
        quiet = export_production(self.project, str(self.root))
        # 0.25 * 10**(-15/20) is below the 0.05 opening threshold.
        self.assertEqual(self.heights(quiet), [4] * 7)
        row["clipVolumeDb"] = 6.5
        loud = export_production(self.project, str(self.root))
        self.assertEqual((loud["rendered"], loud["reused"]), (1, 1))
        self.assertEqual(self.heights(loud), [4, 6, 12, 12, 12, 6, 4])
        video, audio = json.loads(Path(loud["otio"]).read_text())["tracks"]["children"]
        self.assertFalse(any(item["effects"] for item in video["children"]))
        gap, clip = audio["children"]
        self.assertEqual(gap["effects"], [])
        self.assertEqual(clip["source_range"]["start_time"]["value"], 1)
        effect, = clip["effects"]
        self.assertEqual(effect["effect_name"], "Resolve Effect")
        meta = effect["metadata"]["Resolve_OTIO"]
        self.assertEqual((meta["Type"], meta["Enabled"]), (62, True))
        self.assertEqual(meta["Parameters"][0]["Parameter Value"], 6.5)

        self.animation.update(lipModeOverride="none")
        export_production(self.project, str(self.root))
        row["clipVolumeDb"] = -7
        result = export_production(self.project, str(self.root))
        self.assertEqual(result["rendered"], 0)
        audio = json.loads(Path(result["otio"]).read_text())["tracks"]["children"][-1]
        effect, = audio["children"][1]["effects"]
        self.assertEqual(effect["metadata"]["Resolve_OTIO"]["Parameters"][0]["Parameter Value"], -7)

    def test_auto_open_upgrades_only_speech_but_exact_restore_preserves_old_recipe(self):
        with patch("tachie_motion.web.production_history.OPEN_REVISION", None):
            old = export_production(self.project, str(self.root), link="create")
        original = [4, 12, 12, 12, 12, 12, 4]
        self.assertEqual(self.heights(old), original)
        path = Path(old["otio"])
        archive(path, old["revision"], lambda folder: folder.rename(self.root / "trash"))
        restored = restore(path)
        self.assertEqual(self.heights(restored), original)
        new = export_production(self.project, str(self.root), link=restored["revision"])
        self.assertEqual((new["rendered"], new["reused"]), (1, 1))
        self.assertEqual(self.heights(new), [4, 6, 12, 12, 12, 6, 4])
        self.assertEqual(restore(path)["reused"], 2)
