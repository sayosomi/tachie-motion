"""Audio-only OTIO import using synthetic, local PCM."""
from fractions import Fraction
from pathlib import Path
import json
import tempfile
import unittest
import wave

from tachie_motion.timeline.otio_json import _clip, _range, _time
from tachie_motion.timeline.production import production_timeline
from tachie_motion.timeline.otio_import import read_audio_timeline
from tachie_motion.web.service import describe_wav


def gap(count, rate=30):
    return {"OTIO_SCHEMA": "Gap.1", "source_range": _range(count, rate)}


def track(*items):
    return {"OTIO_SCHEMA": "Track.1", "kind": "Audio", "children": list(items)}


def timeline(*tracks):
    return {"OTIO_SCHEMA": "Timeline.1", "global_start_time": _time(108000, 30),
            "tracks": {"OTIO_SCHEMA": "Stack.1", "children": list(tracks)}}


class ImportTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.a = self.clip("先 た\u3099 #.wav")
        self.b = self.clip("2.wav")

    def clip(self, name, samples=48000):
        path = self.root / name
        with wave.open(str(path), "wb") as stream:
            stream.setparams((1, 2, 48000, 0, "NONE", ""))
            stream.writeframes(bytes(2 * samples))
        return _clip("unrelated name", path, 30, 30)

    def read(self, *tracks):
        return read_audio_timeline(timeline(*tracks), describe_wav)

    def test_multi_track_order_and_waits(self):
        self.b["OTIO_SCHEMA"] = "Clip.1"
        ref = self.b["media_reference"] = self.b.pop("media_references")["DEFAULT_MEDIA"]
        ref["target_url"] = str(self.root / "2.wav")
        ref["available_range"]["start_time"] = _time(48000, 48000)
        self.b["source_range"]["start_time"] = _time(30, 30)
        project = self.read(dict(track(), kind="Video"), track(gap(45), self.b),
                            track(gap(6), gap(4800, 48000), self.a, gap(36), self.a, gap(1)))
        self.assertEqual(project["fps"], 30)
        self.assertEqual(project["openingWait"], {"enabled": True, "secondsOverride": "0.3"})
        rows = project["wavs"]
        self.assertEqual([Path(r["wavPath"]).name for r in rows], ["先 た\u3099 #.wav", "2.wav", "先 た\u3099 #.wav"])
        self.assertEqual([r["waitSecondsOverride"] for r in rows], ["0.2", None, "0.033333"])
        self.assertFalse(rows[1]["waitAfter"])
        self.assertEqual(rows[0]["wav"], describe_wav(rows[0]["wavPath"]))

    def test_no_implicit_wait_active_reference_and_available_fallback(self):
        ref = self.a["media_references"].pop("DEFAULT_MEDIA")
        self.a.update(source_range=None, active_media_reference_key="second",
                      media_references={"first": {}, "second": ref})
        result = self.read(track(self.a, self.a))
        self.assertEqual(result["openingWait"], {"enabled": False, "secondsOverride": None})
        self.assertTrue(all(not row["waitAfter"] for row in result["wavs"]))

    def test_fixed_volume_is_per_clip_and_survives_unassigned_otio_export(self):
        def effect(value, enabled=True, keys=None):
            param = {"Parameter ID": "volume", "Parameter Value": value, "Key Frames": keys or {}}
            meta = {"Effect Name": "Fairlight Clip Volume and Fades", "Enabled": enabled,
                    "Parameters": [{"Parameter ID": "fadeIn", "Parameter Value": 42}, param]}
            return dict(OTIO_SCHEMA="Effect.1", metadata={"Resolve_OTIO": meta})

        clips = [dict(self.a, effects=[eff]) for eff in (
            effect(-8.2), effect(30), effect(-100), effect(4, False), effect(0), effect(2, keys={"1": 4}))]
        rows = self.read(track(*clips))["wavs"]
        self.assertEqual([r.get("clipVolumeDb") for r in rows], [-8.2, 30, -100, None, None, None])
        self.assertTrue(rows[-1].pop("volumeSkipped"))
        for i, row in enumerate(rows):
            row.update(id=str(i), speakerId=None)
        doc = production_timeline("test", 30, [], rows, {}, {}, self.root, self.root / "stage",
                                  include_unassigned=True)
        audio, = doc["tracks"]["children"]
        emitted = [c["effects"] for c in audio["children"]]
        self.assertEqual([len(items) for items in emitted], [1, 1, 1, 0, 0, 0])
        for items, value in zip(emitted[:3], [-8.2, 30, -100], strict=True):
            meta = items[0]["metadata"]["Resolve_OTIO"]
            self.assertEqual(meta["Effect Name"], "Fairlight Clip Volume and Fades")
            param, = meta["Parameters"]
            self.assertEqual((param["Parameter ID"], param["Parameter Value"]), ("volume", value))
            self.assertEqual(param["Key Frames"], {})
        for effects in ([effect(True)], [effect(-101)], [effect(31)], [effect(2), effect(-2)],
                        [effect("6")], [effect(1, enabled=1)], [effect(float("nan"))]):
            with self.subTest(effects=effects), self.assertRaisesRegex(ValueError, "音量"):
                self.read(track(dict(self.a, effects=effects)))

    def test_overlap_without_explicit_selection(self):
        result = self.read(track(self.a), track(gap(29), self.b))
        self.assertEqual([r["timelineStart"] for r in result["wavs"]], [0, 29])
        self.assertFalse(any(r["waitAfter"] for r in result["wavs"]))

    def test_reject_lossy_or_invalid_imports(self):
        for tracks in [
            [track(gap(5))],
            [track(dict(self.a, effects=[{"OTIO_SCHEMA": "LinearTimeWarp.1"}]))],
            [track(dict(self.a, source_range=_range(32, 30)))],
            [track(dict(self.a, source_range={**_range(30, 30), "start_time": _time(1, 30)}))],
            [track(dict(self.a, active_media_reference_key="bad"))],
            [track(self.a, {"OTIO_SCHEMA": "Transition.1"})],
            [track(self.a, gap(1, 0))], [track(gap(-5), self.a)],
            [track(self.a, gap(3601, 1))], [track(dict(self.a, enabled=False))],
        ]:
            with self.subTest(index=len(tracks)), self.assertRaises(ValueError):
                self.read(*tracks)
        for path in ["relative.wav", "//host/a.wav", "file://other/a.wav",
                     "https://host/a.wav", "/tmp/a.mp3", "file:///tmp/%00.wav"]:
            self.a["media_references"]["DEFAULT_MEDIA"]["target_url"] = path
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.read(track(self.a))

    def test_rounded_wav_duration_does_not_accumulate_drift_on_export(self):
        plus = self.clip("long.wav", 48600)
        minus = self.clip("short.wav", 47000)
        rows = self.read(track(plus, minus, plus))["wavs"]
        for i, row in enumerate(rows):
            row.update(id=str(i), speakerId=None)
        out = production_timeline("test", 30, [], rows, {}, {}, self.root, self.root / "stage",
                                  include_unassigned=True)
        elapsed = Fraction()
        starts = []
        for item in out["tracks"]["children"][0]["children"]:
            if item["OTIO_SCHEMA"] == "Clip.2":
                starts.append(elapsed)
            duration = item["source_range"]["duration"]
            elapsed += Fraction(duration["value"], duration["rate"])
        self.assertEqual(starts, [0, 1, 2])
        self.assertEqual(elapsed, 3)

    def test_api_origin_and_missing_media(self):
        from fastapi.testclient import TestClient
        from tachie_motion.web.app import app
        client = TestClient(app, base_url="http://127.0.0.1")
        url = "/api/production/import-timeline"
        payload = timeline(track(self.a, self.b))
        self.assertEqual(client.post(url, json=payload, headers={"Origin": "http://example.com"}).status_code, 403)
        self.assertEqual(len(client.post(url, json=payload).json()["wavs"]), 2)
        (self.root / "2.wav").unlink()
        failure = client.post(url, json=payload)
        self.assertEqual(failure.status_code, 400)
        self.assertIn("2.wav", failure.json()["detail"])
        self.assertNotIn(str(self.root), failure.text)
        for data in [None, [], {}, {"OTIO_SCHEMA": "Timeline.1", "tracks": None}]:
            self.assertEqual(client.post(url, content=json.dumps(data),
                                         headers={"Content-Type": "application/json"}).status_code, 400)
