"""Open animation timing and compositing on synthetic PSDs."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image
from psd_tools import PSDImage

from tachie_motion.lipsync.open_mouth import open_mouth_indices
from tachie_motion.psd.crop import write_fixed_crop_png
from tachie_motion.psd.pose_cache import PoseCache
from tachie_motion.psd.tree import walk_layers


class OpenTimingTests(unittest.TestCase):
    def test_edges_stay_inside_the_gate_even_for_short_runs(self):
        for fps in (24, 30):
            with self.subTest(fps=fps):
                self.assertEqual(open_mouth_indices(
                    [False, True, False, True, True, False, True, True, True, True, False], fps),
                    (0, 1, 0, 1, 1, 0, 1, 2, 2, 1, 0))

    def test_first_and_last_samples_and_sixty_fps(self):
        self.assertEqual(open_mouth_indices([True] * 6, 60), (1, 1, 2, 2, 1, 1))
        self.assertEqual(open_mouth_indices([True, False, True], 60), (1, 0, 1))
        self.assertEqual(open_mouth_indices([False] * 3, 30), (0, 0, 0))


class HalfOpenLayerTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.psd = PSDImage.new(mode="RGB", size=(100, 100))
        mouth = self.psd.create_group(name="parts")
        # Separate leaves with duplicate names and different transparent margins.
        top = Image.new("RGBA", (30, 30))
        top.paste((240, 60, 50, 255), (5, 10, 25, 18))
        mouth.create_pixel_layer(top, name="lip", left=20, top=20)
        mouth.create_pixel_layer(Image.new("RGBA", (20, 8), (40, 60, 220, 128)),
                                 name="lip", left=25, top=38)
        self.psd.create_pixel_layer(Image.new("RGBA", (2, 4), "green"),
                                    name="front", left=28, top=34)
        self.layers = tuple(walk_layers(self.psd))

    def render(self, paths):
        png = self.folder / "pose.png"
        report = write_fixed_crop_png(self.psd, png, padding=0, half_open=paths)
        self.assertEqual(report.bounds.box, (20, 20, 50, 50))
        with Image.open(png) as image:
            return image.copy()

    def test_shared_pivot_preserves_alpha_order_and_cache_identity(self):
        with PoseCache().for_source("source"):
            full = self.render(())
            half = self.render(((0, 0), (0, 1)))
            self.assertEqual(full.getbbox(), (5, 10, 25, 26))
            self.assertEqual(half.getbbox(), (5, 14, 25, 22))
            self.assertEqual(half.getpixel((10, 15)), (240, 60, 50, 255))
            self.assertEqual(half.getpixel((10, 20))[3], 128)
            self.assertEqual(half.getpixel((8, 15)), (0, 128, 0, 255))
            self.assertEqual(self.render(()).tobytes(), full.tobytes())
            self.assertEqual(self.render(((0, 0),)).getbbox(), (5, 12, 25, 26))
        self.assertEqual(tuple(walk_layers(self.psd)), self.layers)
        self.assertEqual(self.render(()).tobytes(), full.tobytes())

    def test_clipped_detail_tracks_its_base_and_remains_clipped(self):
        group = self.psd[0]
        layer = group.create_pixel_layer(Image.new("RGBA", (25, 8), "black"),
                                         name="rim", left=20, top=38)
        layer.clipping = True
        half = self.render(((0, 0), (0, 1), (0, 2)))
        self.assertEqual(half.getpixel((2, 20))[3], 0)
        self.assertEqual(half.getpixel((10, 20))[:3], (0, 0, 0))
        self.assertTrue(layer.clipping)

    def test_failed_composite_restores_source_tree(self):
        with patch("tachie_motion.psd.crop.composite_rgba", side_effect=RuntimeError("test")):
            with self.assertRaisesRegex(RuntimeError, "test"):
                self.render(((0, 0), (0, 1)))
        self.assertEqual(tuple(walk_layers(self.psd)), self.layers)
