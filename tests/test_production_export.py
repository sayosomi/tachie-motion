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
        draw.arc((x-38, 178, x+38, 225), 0, 180, fill="#191724", width=8)
        # psd-tools 1.26 needs the setter to populate the Unicode name block.
        psd.create_pixel_layer(image).name = "顔"
        group = psd.create_group(name="eyes")
        for shut in (False, True):
            layer = Image.new("RGBA", psd.size)
            pen = ImageDraw.Draw(layer)
            for dx in (-36, 36):
                if shut:
                    pen.line((x+dx-16, 160, x+dx+16, 160), fill="#191724", width=6)
                else:
                    pen.ellipse((x+dx-9, 144, x+dx+9, 170), fill="#191724")
            group.create_pixel_layer(layer, name="shut" if shut else "open").visible = not shut
        psd.save(path)
        info = describe_psd(str(path))
        paths = {l["name"]: l["path"] for l in info["layers"]}
        preset = dict(id=actor+"-normal", name="通常", blinkEnabled=True,
                      eyes=dict(opened=[], closed=[dict(path=paths["shut"], visible=True)]),
                      base=[dict(path=l["path"], visible=l["visible"]) for l in info["layers"]])
        profile = dict(format="tachie-motion-character-profile", version=2,
                       source=dict(path=str(path), fingerprint=info["fingerprint"], layerPaths=list(paths.values())),
                       collection=dict(defaultId=preset["id"], items=[preset],
                                       motionGroups=dict(mouth=[], eyes=[paths["eyes"]]),
                                       blinkTiming=dict(intervalMs=2000, closedMs=100,
                                                        jitterMs=0, phaseMs=200, seed=1)))
        cast.append(dict(id=actor, name=actor, profile=profile, openingWaitPresetId=None,
                         waitOverrides=[], animations=[dict(wavId=r["id"], presetId=preset["id"],
                         presetChanges=[], lipModeOverride="none") for r in rows]))
    return dict(format="tachie-motion-project", version=5, fps=30, exportResolution="half",
                waitSeconds="0.5", openingWait=dict(enabled=True, secondsOverride=None),
                naming=dict(projectName="TachieCheck", movTemplate="{番号}_{キャラ名}_{WAV名}",
                            otioTemplate="{プロジェクト名}"), selectedWavId="0", wavs=rows, characters=cast)


class ProductionTests(unittest.TestCase):
    def setUp(self):
        from unittest.mock import patch
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        key = patch("tachie_motion.web.selective_attestation._key_path",
                    return_value=Path(tmp.name) / "history.key")
        key.start()
        self.addCleanup(key.stop)

    def test_foreign_preset_never_published(self):
        with tempfile.TemporaryDirectory() as root:
            project = fixture(Path(root))
            project["characters"][0]["animations"][0]["presetId"] = "foam-normal"
            before = set(Path(root).iterdir())
            with self.assertRaises(ValueError):
                export_production(project, root)
            self.assertEqual(set(Path(root).iterdir()), before)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg")
    def test_separate_tracks_single_pcm_and_waits(self):
        with tempfile.TemporaryDirectory() as root:
            project = fixture(Path(root))
            from unittest.mock import patch
            from tachie_motion.psd import crop
            with patch.object(crop, "composite_rgba", wraps=crop.composite_rgba) as render:
                result = export_production(project, root)
                # Two PSDs with identical layer paths, two eye states per PSD.
                self.assertEqual(render.call_count, 4)
            self.assertEqual((result["movies"], result["waits"]), (6, 4))
            tracks = json.loads(Path(result["otio"]).read_text())["tracks"]["children"]
            self.assertEqual([t["kind"] for t in tracks], ["Video", "Video", "Audio", "Audio", "Audio"])
            def media(clip):
                return Path(clip["media_references"]["DEFAULT_MEDIA"]["target_url"])
            for n, track in enumerate(tracks[:2]):
                clips = track["children"]
                self.assertEqual(len(clips), 6)
                self.assertEqual(media(clips[0]), media(clips[5]))
                self.assertEqual(clips[2]["source_range"]["duration"]["value"], 8)
                wait = media(clips[0])
                streams = json.loads(subprocess.check_output([
                    "ffprobe", "-v", "error", "-show_streams", "-of", "json", str(wait)]))["streams"]
                self.assertEqual([s["codec_type"] for s in streams], ["video"])
                decoded = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(wait),
                                                   "-pix_fmt", "rgba", "-f", "rawvideo", "-"])
                size = 320 * 180 * 4
                self.assertEqual(len(decoded), size * 15)
                self.assertNotEqual(decoded[:size], decoded[6*size:7*size])
                self.assertEqual(decoded[:size], decoded[10*size:11*size])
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
                        self.assertEqual(media(tracks[2+i]["children"][index]), path)
                        self.assertTrue(streams[1]["codec_name"].startswith("pcm_"))
            self.assertEqual(media(tracks[4]["children"][4]), Path(root) / "voice 2.wav")
            self.assertEqual([t["name"] for t in tracks[2:]], ["rose", "foam", "キャラなし"])
            for track, index in zip(tracks[2:], [1, 3, 4]):
                self.assertEqual([i for i,c in enumerate(track["children"]) if c["OTIO_SCHEMA"] == "Clip.2"], [index])
            original = {p: p.stat().st_mtime_ns for p in Path(root).glob("*/*.mov")}
            project["wavs"].sort(key=lambda row: row["wavPath"], reverse=True)
            reordered = export_production(project, root)
            self.assertEqual((reordered["rendered"], reordered["reused"]), (0, 10))
            self.assertEqual(reordered["otio"], result["otio"])
            sorted_tracks = json.loads(Path(reordered["otio"]).read_text())["tracks"]["children"]
            for old, new in zip(tracks[:2], sorted_tracks[:2]):
                # Opening, WAV 2 + wait, WAV 1, WAV 0 + wait.
                self.assertEqual([media(c) for c in new["children"]],
                                 [media(old["children"][i]) for i in (0, 4, 5, 3, 1, 2)])
            self.assertEqual(original, {p: p.stat().st_mtime_ns for p in original})
            solo = export_production(project, root, "foam")
            self.assertEqual(solo["rendered"], 0)
            solo_tracks = json.loads(Path(solo["otio"]).read_text())["tracks"]["children"]
            self.assertEqual([t["name"] for t in solo_tracks], ["foam", "foam"])
            project["wavs"][0]["speakerId"] = "rose"
            self.assertEqual(export_production(project, root)["rendered"], 1)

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
            preset.update(blinkEnabled=False, eyes=None, base=base, openMouth=dict(closed=shapes["i"], opened=shapes["a"]),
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
                path = args[-2].stage / args[-4]
                path.touch()
                return path
            with patch("tachie_motion.web.production_export.write_otio", replace_source), \
                 patch("tachie_motion.web.production_export._movie", mock_movie):
                with self.assertRaisesRegex(ValueError, "差し替え"):
                    export_production(project, root)
            self.assertFalse(list(Path(root).glob("TachieCheck*")))

    def test_signed_reuse_tampering_and_independent_exports(self):
        from unittest.mock import patch
        def fake_render(**options):
            options["mov"].write_bytes(b"test media")
            timing = describe_wav(str(options["wav"]))
            count = timing["samples"]
            return dict(sample_count=count, sample_rate=48000,
                        frames=(count * options["fps"] + 47999) // 48000)
        def fake_wait(path, *args):
            path.write_bytes(b"test hold")
        with tempfile.TemporaryDirectory() as root, \
             patch("tachie_motion.web.production_export.export_preset_utterance", fake_render), \
             patch("tachie_motion.web.production_export.render_wait", fake_wait):
            project = fixture(Path(root))
            first = export_production(project, root, "rose")
            second = export_production(project, root, "foam")
            self.assertEqual((first["rendered"], second["rendered"]), (5, 5))
            otio = Path(first["otio"])
            initial = otio.read_bytes()
            otio.write_bytes(initial + b" invalid")
            self.assertEqual(export_production(project, root)["rendered"], 5)
            self.assertEqual(export_production(project, root)["rendered"], 0)
            project["characters"][1]["profile"]["collection"]["items"][0]["openMouth"] = {"opened": [], "closed": []}
            self.assertEqual(export_production(project, root)["rendered"], 0)
            damaged = next(Path(second["otio"]).parent.glob("0001*foam*.mov"))
            damaged.write_bytes(b"changed")
            self.assertEqual(export_production(project, root)["rendered"], 1)
            self.assertEqual(damaged.read_bytes(), b"changed")
            project["wavs"][0]["waitSecondsOverride"] = "1.25"
            self.assertEqual(export_production(project, root)["rendered"], 2)
            project["characters"][0]["profile"]["collection"]["blinkTiming"]["phaseMs"] = 350
            self.assertEqual(export_production(project, root)["rendered"], 5)
            forced = export_production(project, root, reuse=False)
            self.assertEqual(forced["rendered"], 10)
            self.assertEqual(first["otio"], str(otio))
            self.assertNotEqual(first["otio"], forced["otio"])
            self.assertEqual(otio.read_bytes(), initial + b" invalid")
            with self.assertRaisesRegex(ValueError, "上書き"):
                export_production(project, root, "rose")

    def test_stable_update_rollback_and_progress(self):
        import os
        from unittest.mock import patch
        from tachie_motion.web.export_progress import ExportProgress
        from tachie_motion.web.production_progress import ProductionProgress

        events = []
        token = "production-current-test"
        registry = ExportProgress()
        registry.start(token, "single")
        monitor = ProductionProgress(registry, token)

        def fake_render(**options):
            if options["progress"]:
                monitor.update(token, "映像", 50, 15, 30)
                events.append(registry.snapshot(token))
            options["mov"].write_bytes(str(options["include_audio"]).encode())
            samples = describe_wav(str(options["wav"]))["samples"]
            return dict(sample_count=samples, sample_rate=48000, frames=(samples+1599)//1600)

        def fake_wait(path, *args):
            path.write_bytes(b"hold")

        link = os.link
        def fail_commit(src, dst):
            if Path(src).suffix == ".otio" and Path(dst).suffix == ".otio":
                raise OSError("test commit failure")
            return link(src, dst)

        with tempfile.TemporaryDirectory() as root, \
             patch("tachie_motion.web.production_export.export_preset_utterance", fake_render), \
             patch("tachie_motion.web.production_export.render_wait", fake_wait):
            project = fixture(Path(root))
            result = export_production(project, root, progress=monitor)
            self.assertEqual(registry.snapshot(token)["status"], "finalizing")
            self.assertEqual(events[-1]["frames"], 15)
            self.assertEqual((events[-1]["index"], events[-1]["total"]), (12, 12))
            self.assertIn("foam", events[-1]["stage"])
            self.assertLess(events[0]["percent"], events[-1]["percent"])
            folder = Path(result["otio"]).parent
            self.assertEqual(folder, Path(root).resolve() / "TachieCheck")
            foreign = folder / "notes.txt"
            foreign.write_bytes(b"keep")
            before = {p: p.read_bytes() for p in folder.iterdir()}
            project["wavs"][0]["speakerId"] = None
            with patch("tachie_motion.web.batch_publish.os.link", fail_commit):
                with self.assertRaisesRegex(OSError, "test commit failure"):
                    export_production(project, root)
            self.assertEqual(before, {p: p.read_bytes() for p in folder.iterdir()})
            updated = export_production(project, root)
            self.assertEqual(updated["rendered"], 1)
            self.assertEqual(set(before), set(folder.iterdir()))
            self.assertEqual(len([p for p in before if before[p] != p.read_bytes()]), 2)
            self.assertEqual(foreign.read_bytes(), b"keep")

            # Both the opening and closing wait now need a new duration.
            # The middle wait can still use their original movie.
            project["waitSeconds"] = "1"
            project["wavs"][0]["waitSecondsOverride"] = "0.5"
            self.assertEqual(export_production(project, root)["rendered"], 2)
            project["naming"]["projectName"] = "Shared"
            solo = export_production(project, root, "rose")
            missing = Path(solo["otio"]).parent / "wait_01_0001.mov"
            missing.unlink()
            project["waitSeconds"] = "2"
            export_production(project, root)
            self.assertFalse(missing.exists())

            from tachie_motion.web.batch_publish import publish_batch
            folder = missing.parent
            project["wavs"][1]["speakerId"] = None

            def external_edit(**kwargs):
                target = next(folder / n for n, prior in kwargs["original"].items()
                              if prior and n.endswith(".mov"))
                info = target.stat()
                target.write_bytes(b"x" * info.st_size)
                os.utime(target, ns=(info.st_atime_ns, info.st_mtime_ns))
                (kwargs["stage"] / "foreign.txt").write_bytes(b"keep")
                return publish_batch(**kwargs)

            with patch("tachie_motion.web.production_publish.publish_batch", external_edit):
                with self.assertRaisesRegex(ValueError, "上書き対象"):
                    export_production(project, root)
            self.assertEqual(next(folder.rglob("foreign.txt")).read_bytes(), b"keep")
            self.assertTrue(any(p.read_bytes() == b"xxxx" for p in folder.glob("*.mov")))
