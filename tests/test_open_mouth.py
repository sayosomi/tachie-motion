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

    def test_invisible_clip_overhang_does_not_move_the_mouth(self):
        for mode in ("RGB", "RGBA"):
            with self.subTest(mode=mode):
                psd = PSDImage.new(mode=mode, size=(100, 100))
                group = psd.create_group(name="mouth")
                group.create_pixel_layer(Image.new("RGBA", (20, 10), "red"), left=40, top=70)
                detail = group.create_pixel_layer(
                    Image.new("RGBA", (20, 70), "blue"), left=40, top=10)
                detail.clipping = True
                original = tuple(walk_layers(psd))
                png = self.folder / "clip.png"
                half = write_fixed_crop_png(psd, png, half_open=((0, 0), (0, 1)))
                self.assertEqual(half.alpha_box, (40, 72, 60, 77))
                self.assertEqual(tuple(walk_layers(psd)), original)
                full = write_fixed_crop_png(psd, png)
                self.assertEqual(full.alpha_box, (40, 70, 60, 80))

    def test_clip_over_a_fixed_base_does_not_shrink_the_base(self):
        psd = PSDImage.new(mode="RGB", size=(20, 80))
        psd.create_pixel_layer(Image.new("RGBA", (20, 10), "red"), top=70)
        detail = psd.create_pixel_layer(Image.new("RGBA", (20, 70), "blue"), top=10)
        detail.clipping = True
        png = self.folder / "detail.png"
        report = write_fixed_crop_png(psd, png, padding=0, half_open=((1,),))
        self.assertEqual(report.alpha_box, (0, 70, 20, 80))
        with Image.open(png) as image:
            self.assertEqual([image.getpixel((10, row))[:3] for row in (60, 62, 66, 67)],
                             [(255, 0, 0), (0, 0, 255), (0, 0, 255), (255, 0, 0)])
        self.assertTrue(detail.clipping)

    def test_fixed_layer_between_selected_parts_keeps_its_stacking_order(self):
        psd = PSDImage.new(mode="RGB", size=(20, 10))
        psd.create_pixel_layer(Image.new("RGBA", (20, 10), "red"))
        psd.create_pixel_layer(Image.new("RGBA", (20, 10), "green"))
        psd.create_pixel_layer(Image.new("RGBA", (10, 10), "blue"))
        png = self.folder / "stack.png"
        write_fixed_crop_png(psd, png, padding=0, half_open=((2,), (0,)))
        with Image.open(png) as image:
            self.assertEqual(image.getpixel((5, 4))[:3], (0, 0, 255))
            self.assertEqual(image.getpixel((15, 4))[:3], (0, 128, 0))
            self.assertEqual(image.getpixel((5, 0))[:3], (0, 128, 0))

    def test_adjacent_opaque_pieces_stay_opaque_at_an_odd_boundary(self):
        for hidden_rest in (False, True):
            with self.subTest(hidden_rest=hidden_rest):
                psd = PSDImage.new(mode="RGB", size=(20, 10))
                psd.create_pixel_layer(Image.new("RGBA", (20, 3), "red"))
                if hidden_rest:
                    psd.create_pixel_layer(Image.new("RGBA", (20, 10), "green")).visible = False
                psd.create_pixel_layer(Image.new("RGBA", (20, 7), "blue"), top=3)
                original = tuple(walk_layers(psd))
                png = self.folder / "parts.png"
                write_fixed_crop_png(psd, png, padding=0, half_open=((0,), (len(psd) - 1,)))
                with Image.open(png) as image:
                    self.assertEqual(image.getbbox(), (0, 2, 20, 7))
                    alpha = image.crop((0, 2, 20, 7)).getchannel("A")
                    self.assertEqual(alpha.getextrema(), (255, 255))
                self.assertEqual(tuple(walk_layers(psd)), original)

    def test_failed_composite_restores_source_tree(self):
        with patch("tachie_motion.psd.crop.composite_rgba", side_effect=RuntimeError("test")):
            with self.assertRaisesRegex(RuntimeError, "test"):
                self.render(((0, 0), (0, 1)))
        self.assertEqual(tuple(walk_layers(self.psd)), self.layers)
