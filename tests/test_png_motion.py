"""PNG motion uses a phrase clock independent of PSD mouth transitions."""
from types import SimpleNamespace
import unittest

from tachie_motion.web.png_motion import frame_choices, validate_png_preset
from tachie_motion.web.production_export import _pose


def config(kind="loop", interval=100, paths=("0", "1", "2")):
    return dict(png_motion=dict(kind=kind, paths=list(paths), intervalMs=interval))


class PngMotionTests(unittest.TestCase):
    def test_loop_tracks_elapsed_time_resets_at_changes_and_never_skips(self):
        loop = config(interval=100)
        frames = [0] * 10 + [1] * 3 + [2] * 4
        self.assertEqual(list(frame_choices([loop, {}, loop], frames, 30, None)),
                         [0,0,0,1,1,1,2,2,2,0, 0,0,0, 0,0,0,1])
        self.assertEqual(list(frame_choices([loop], [0] * 11, 24, None)),
                         [0,0,0,1,1,2,2,2,0,0,1])
        self.assertEqual(list(frame_choices([config(interval=1)], [0] * 6, 60, None)),
                         [0,1,2,0,1,2])

    def test_talk_keeps_rhythm_through_syllables_but_resets_after_pause(self):
        levels = [0] * 2 + [.1] * 4 + [0] * 5 + [.03] * 4 + [0] * 7 + [.1] * 5 + [0]
        schedule = SimpleNamespace(frames=[SimpleNamespace(rms=v) for v in levels])
        talk = config("talk", paths=("1", "0"))
        result = list(frame_choices([talk], [0] * len(levels), 30, schedule))
        self.assertEqual(result, [0,0] + [1,1,1,0,0,0] * 2 + [1] + [0] * 7 + [1,1,1,0,0,0])

    def test_only_loops_move_when_not_speaking(self):
        for kind in ("loop", "talk"):
            preset = dict(base=[], blinkEnabled=False, mouthMotionEnabled=kind == "talk",
                          pngMotion=config(kind, paths=("0", "1"))["png_motion"])
            self.assertEqual("png_motion" in _pose(preset, "none", {}, 30), kind == "loop")
            self.assertIn("png_motion", _pose(preset, "talk", {}, 30))

    def test_invalid_png_motion_rejected_even_if_not_used(self):
        preset = dict(base=[dict(path="0", visible=True), dict(path="1", visible=False)],
                      blinkEnabled=False, mouthMotionEnabled=True,
                      pngMotion=config("talk", paths=("0", "1"))["png_motion"])
        validate_png_preset(preset, True)
        with self.assertRaises(ValueError):
            validate_png_preset(preset, False)
        for bad in [dict(intervalMs=v) for v in (False, 0, 60001, 12.5)] + [
                dict(paths=p) for p in (["0"], ["1","0"], ["0","0"], ["0","2"], ["0","1","2"])
        ] + [dict(kind="other"), dict(other=True)]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_png_preset(dict(preset, pngMotion={**preset["pngMotion"], **bad}), True)
        for bad in (dict(blinkEnabled=True), dict(mouthMotionEnabled=False), dict(eyes={})):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_png_preset({**preset, **bad}, True)
