"""Independent frame-by-frame placement checks for parallel dialogue."""
from fractions import Fraction
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from tachie_motion.timeline.production import production_timeline
from tachie_motion.web.production_export import export_production
from test_production_export import fixture


def placements(track):
    def frames(t):
        return Fraction(t["value"] * 30, t["rate"])
    cursor, clips = 0, []
    for item in track["children"]:
        bounds = item["source_range"]
        duration = frames(bounds["duration"])
        if item["OTIO_SCHEMA"] == "Clip.2":
            path = item["media_references"]["DEFAULT_MEDIA"]["target_url"]
            clips.append((cursor, frames(bounds["start_time"]), duration, Path(path).stem))
        cursor += duration
    return cursor, clips


class OverlapTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def layout(self, specs, solo=False):
        cast = [dict(id=k, name=k) for k in ("a" if solo else "abcd")]
        rows, movies = [], {}
        for i, (actor, start, length, trim) in enumerate(specs):
            row = dict(id=str(i), speakerId=actor, timelineStart=start,
                       sourceRange=dict(start=trim, duration=length, rate=30),
                       wavPath=str(self.root / f"{i}.wav"), wav=dict(samples=48000, sample_rate=48000))
            rows.append(row)
            Path(row["wavPath"]).touch()
            for c in cast:
                path = self.root / f"{c['id']}{i}.mov"
                path.touch()
                movies[c["id"], row["id"]] = path
        doc = production_timeline("test", 30, cast, rows, movies, {}, self.root, self.root / "stage",
                                  include_unassigned=not solo)
        return list(map(placements, doc["tracks"]["children"]))

    def test_three_voices_nested_interruption_equal_starts_and_listener_resume(self):
        tracks = self.layout([("a", 0, 20, 3), ("b", 5, 4, 8), ("c", 5, 20, 1)])
        self.assertEqual([t for t, _ in tracks], [25]*7)
        self.assertEqual(tracks[0][1], [(0, 3, 20, "a0"), (20, 16, 5, "a2")])
        self.assertEqual(tracks[1][1], [(0, 3, 5, "b0"), (5, 8, 4, "b1"),
                                        (9, 12, 11, "b0"), (20, 16, 5, "b2")])
        self.assertEqual(tracks[2][1], [(0, 3, 5, "c0"), (5, 1, 20, "c2")])
        self.assertEqual(tracks[3][1], [(0, 3, 20, "d0"), (20, 16, 5, "d2")])
        self.assertEqual([clips for _, clips in tracks[4:]],
                         [[(0, 3, 20, "a0")], [(5, 8, 4, "b1")], [(5, 1, 20, "c2")]])

    def test_unassigned_overlap_is_not_mixed_or_duplicated(self):
        tracks = self.layout([(None, 0, 12, 2), (None, 0, 3, 0), (None, 3, 4, 1)])
        self.assertEqual(tracks[4:], [(12, [(0, 2, 12, "0")]),
                                      (12, [(0, 0, 3, "1"), (3, 1, 4, "2")])])
        self.assertEqual(tracks[3][1], [(0, 2, 12, "d0")])

    def test_same_speaker_collision_even_across_another_row(self):
        with self.assertRaisesRegex(ValueError, "同じ話者"):
            self.layout([("a", 0, 20, 0), ("b", 2, 4, 0), ("a", 10, 3, 1)])
        solo = self.layout([("a", 0, 10, 0), ("b", 2, 15, 0), ("a", 10, 3, 1)], solo=True)
        self.assertEqual(solo[1], (17, [(0, 0, 10, "a0"), (10, 1, 3, "a2")]))

    def test_invalid_absolute_placement_is_rejected_before_render(self):
        project = fixture(self.root)
        a, b, c = project["wavs"]
        for row, start in [(a, 15), (b, 18), (c, 33)]:
            row.update(timelineStart=start, sourceRange=dict(start=0, duration=10, rate=30))
        a.update(waitAfter=False, waitSecondsOverride=None)
        b.update(waitAfter=True, waitSecondsOverride="0.166667")
        with patch("tachie_motion.web.production_export._check_sources") as inspect:
            for change in [dict(timelineStart=None), dict(timelineStart=14), dict(timelineStart=19),
                           dict(timelineStart=18.5), dict(speakerId="rose"), dict(waitAfter=False),
                           dict(sourceRange=dict(start=0, duration=10, rate=24))]:
                project["wavs"][1] = dict(b, **change)
                with self.subTest(change=change), self.assertRaises(ValueError):
                    export_production(project, str(self.root))
            inspect.assert_not_called()

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg")
    def test_real_render_waits_after_longest_and_solo_reuse(self):
        project = fixture(self.root)
        a, b, c = project["wavs"]
        for row, start, length in [(a, 15, 20), (b, 16, 4), (c, 43, 5)]:
            row.update(timelineStart=start, sourceRange=dict(start=2, duration=length, rate=30))
        with patch("tachie_motion.web.selective_attestation._key_path", return_value=self.root / "key"):
            result = export_production(project, str(self.root))
            solo = export_production(project, str(self.root), "foam")
        self.assertEqual(solo["rendered"], 0)
        def read(output):
            return list(map(placements, json.loads(Path(output["otio"]).read_text())["tracks"]["children"]))
        tracks = read(result)
        self.assertEqual([t for t, _ in tracks], [63]*5)
        self.assertEqual([[item[:3] for item in clips] for _, clips in tracks[2:]],
                         [[(15, 2, 20)], [(16, 2, 4)], [(43, 2, 5)]])
        self.assertEqual([item[:3] for item in tracks[1][1]],
                         [(0, 0, 15), (15, 2, 1), (16, 2, 4), (20, 7, 15),
                          (35, 0, 8), (43, 2, 5), (48, 0, 15)])
        self.assertEqual(read(solo), [tracks[1], tracks[3]])
