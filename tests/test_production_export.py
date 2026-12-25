"""Synthetic v5 export. No external assets or project library required."""
import json
import shutil
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path

from PIL import Image, ImageDraw
from psd_tools import PSDImage

from tachie_motion.web.production_export import export_production
from tachie_motion.web.service import describe_psd, describe_wav


def fixture(folder):
    rows, cast = [], []
    for i, speaker in enumerate(("rose", "foam", None)):
        path = folder / ("12345678901234567890123 01.wav" if i == 0 else f"voice {i}.wav")
        with wave.open(str(path), "wb") as stream:
            stream.setparams((1, 2, 48000, 0, "NONE", ""))
            stream.writeframes(bytes(2 * i))
            stream.writeframes((b"\x00\x10" * 100 + b"\x00\xf0" * 100) * 240)
        rows.append(dict(id=str(i), wavPath=str(path), wav=describe_wav(str(path)),
                         speakerId=speaker, speakerManual=True,
                         waitAfter=i != 1, waitSecondsOverride="0.25" if i == 0 else None))
    for actor, color, x in [("rose", "#eb6f92", 160), ("foam", "#9ccfd8", 480)]:
        path = folder / (actor + ".psd")
        psd = PSDImage.new(mode="RGB", size=(640, 360))
        image = Image.new("RGBA", psd.size)
        draw = ImageDraw.Draw(image)
        draw.ellipse((x-105, 75, x+105, 285), fill=color)
        for dx in (-36, 36):
            draw.ellipse((x+dx-9, 144, x+dx+9, 170), fill="#191724")
        draw.arc((x-38, 178, x+38, 225), 0, 180, fill="#191724", width=8)
        psd.create_pixel_layer(image, name="顔")
        psd.save(path)
        info = describe_psd(str(path))
        preset = dict(id=actor+"-normal", name="通常", blinkEnabled=False,
                      base=[dict(path="0", visible=True)])
        profile = dict(format="tachie-motion-character-profile", version=2,
                       source=dict(path=str(path), fingerprint=info["fingerprint"], layerPaths=["0"]),
                       collection=dict(defaultId=preset["id"], items=[preset]))
        cast.append(dict(id=actor, name=actor, profile=profile, openingWaitPresetId=None,
                         waitOverrides=[], animations=[dict(wavId=r["id"], presetId=preset["id"],
                         presetChanges=[], lipModeOverride="none") for r in rows]))
    return dict(format="tachie-motion-project", version=5, fps=30, exportResolution="half",
                waitSeconds="0.5", openingWait=dict(enabled=True, secondsOverride=None),
                naming=dict(projectName="TachieCheck", movTemplate="{番号}_{キャラ名}_{WAV名}",
                            otioTemplate="{プロジェクト名}"), selectedWavId="0", wavs=rows, characters=cast)


class ProductionTests(unittest.TestCase):
    def test_foreign_preset_never_published(self):
        with tempfile.TemporaryDirectory() as root:
            project = fixture(Path(root))
            project["characters"][0]["animations"][0]["presetId"] = "foam-normal"
            before = set(Path(root).iterdir())
            with self.assertRaises(ValueError):
                export_production(project, root)
            self.assertEqual(set(Path(root).iterdir()), before)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg")
    def test_separate_tracks_single_pcm_and_stills(self):
        with tempfile.TemporaryDirectory() as root:
            project = fixture(Path(root))
            result = export_production(project, root)
            self.assertEqual((result["movies"], result["stills"]), (6, 2))
            tracks = json.loads(Path(result["otio"]).read_text())["tracks"]["children"]
            self.assertEqual([t["kind"] for t in tracks], ["Video", "Video", "Audio"])
            def media(clip):
                return Path(clip["media_references"]["DEFAULT_MEDIA"]["target_url"])
            for n, track in enumerate(tracks[:2]):
                clips = track["children"]
                self.assertEqual(len(clips), 6)
                self.assertEqual(media(clips[0]), media(clips[2]))
                self.assertEqual(clips[2]["source_range"]["duration"]["value"], 8)
                with Image.open(media(clips[0])) as image:
                    self.assertEqual(image.mode, "RGBA")
                    self.assertEqual(image.size, (320, 180))
                for i, index in enumerate((1, 3, 4)):
                    duration = clips[index]["source_range"]["duration"]
                    self.assertEqual((duration["value"], duration["rate"]), (48000 + i, 48000))
                    self.assertEqual(duration, tracks[2]["children"][index]["source_range"]["duration"])
                    path = media(clips[index])
                    streams = json.loads(subprocess.check_output([
                        "ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)]))["streams"]
                    self.assertEqual(len(streams), 2 if n == i else 1)
                    self.assertEqual(streams[0]["width"], 320)
                    self.assertEqual(streams[0]["codec_name"], "prores")
                    if n == i:
                        self.assertEqual(media(tracks[2]["children"][index]), path)
                        self.assertTrue(streams[1]["codec_name"].startswith("pcm_"))
            self.assertEqual(media(tracks[2]["children"][4]), Path(root) / "voice 2.wav")
            self.assertEqual([c["OTIO_SCHEMA"] for c in tracks[2]["children"]],
                             ["Gap.1", "Clip.2", "Gap.1", "Clip.2", "Clip.2", "Gap.1"])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg")
    def test_auto_mouth_changes_and_lab(self):
        from test_web_api import fixture as mouth_fixture
        from test_aiueo_renderer import six_shapes
        with tempfile.TemporaryDirectory() as root:
            project = fixture(Path(root))
            psd, wav, closed, opened = mouth_fixture(Path(root))
            info = describe_psd(str(psd))
            actor = project["characters"][0]
            row = project["wavs"][0]
            project.update(characters=[actor], wavs=[row], exportResolution="quarter")
            row.update(wavPath=str(wav), wav=describe_wav(str(wav)))
            base = [dict(path=l["path"], visible=l["visible"]) for l in info["layers"]]
            shapes = six_shapes(closed, opened)
            profile = actor["profile"]
            profile["source"] = dict(path=str(psd), fingerprint=info["fingerprint"],
                                     layerPaths=[l["path"] for l in base])
            preset = profile["collection"]["items"][0]
            preset.update(base=base, openMouth=dict(closed=shapes["i"], opened=shapes["a"]),
                          aiueoMouth=shapes)
            profile["collection"].update(motionGroups={"mouth": ["0"]},
                                         items=[preset, dict(preset, id="still", mouthMotionEnabled=False)])
            actor["animations"] = [dict(wavId="0", presetId=preset["id"], lipModeOverride=None,
                                        presetChanges=[dict(sample=68, presetId="still")])]
            self.assertEqual(export_production(project, root)["movies"], 1)
            actor["animations"][0].update(presetId="still", lipModeOverride="aiueo")
            self.assertEqual(export_production(project, root)["movies"], 1)
            actor["animations"][0].update(presetId=preset["id"], lipModeOverride=None)
            lab = wav.with_suffix(".lab")
            lab.write_text("0 1010000 a\n")
            self.assertEqual(export_production(project, root)["movies"], 1)
            lab.write_text("0 1010000 unknown\n")
            with self.assertRaisesRegex(ValueError, "LAB"):
                export_production(project, root)

    def test_odd_scaled_crop_has_transparent_padding(self):
        from tachie_motion.psd.crop import scale_crop
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "pose.png"
            Image.new("RGBA", (66, 70), "red").save(path)
            scale_crop(path, 2)
            with Image.open(path) as image:
                self.assertEqual(image.size, (34, 36))
                self.assertEqual(image.getpixel((33, 35))[3], 0)

    def test_replaced_psd_blocks_publication_even_if_size_and_mtime_match(self):
        import os
        from unittest.mock import patch
        from tachie_motion.timeline.otio_json import write_otio
        with tempfile.TemporaryDirectory() as root:
            project = fixture(Path(root))
            path = Path(root) / "rose.psd"
            def replace_source(doc, target):
                write_otio(doc, target)
                copy = path.with_suffix(".copy")
                shutil.copy2(path, copy)
                os.replace(copy, path)
            def mock_movie(*args):
                args[-2].touch()
            with patch("tachie_motion.web.production_export.write_otio", replace_source), \
                 patch("tachie_motion.web.production_export._movie", mock_movie):
                with self.assertRaisesRegex(ValueError, "差し替え"):
                    export_production(project, root)
            self.assertFalse(list(Path(root).glob("TachieCheck*")))
