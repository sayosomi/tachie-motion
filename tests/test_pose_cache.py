"""Repeated v5 poses retain the exact pre-scale PNG and crop geometry."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tachie_motion.psd import crop
from tachie_motion.psd.pose_cache import PoseCache
from test_production_export import fixture
from psd_tools import PSDImage


class PoseCacheTests(unittest.TestCase):
    def test_recent_entries_survive_eviction(self):
        cache = PoseCache(max_bytes=6)
        cache.insert("a", b"aaa", None)
        cache.insert("b", b"bbb", None)
        self.assertEqual(cache.get("a")[0], b"aaa")
        cache.insert("c", b"cc", None)
        self.assertIsNone(cache.get("b"))
        self.assertEqual(cache.get("a")[0], b"aaa")
        cache.insert("big", b"1234567", None)
        self.assertIsNone(cache.get("big"))
        self.assertEqual(cache.get("c")[0], b"cc")

    def test_failure_does_not_cache_or_leak_binding(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            fixture(folder)
            psd = PSDImage.open(folder / "rose.psd")
            out = folder / "pose.png"
            cache = PoseCache()
            with self.assertRaises(OSError), cache.for_source("a"):
                crop.write_fixed_crop_png(psd, folder)
            with patch.object(crop, "composite_rgba", wraps=crop.composite_rgba) as render:
                with cache.for_source("a"):
                    crop.write_fixed_crop_png(psd, out)
                crop.write_fixed_crop_png(psd, out)
                self.assertEqual(render.call_count, 2)

    def test_scope_source_visibility_padding_and_limits(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            fixture(folder)
            psd = PSDImage.open(folder / "rose.psd")
            out = folder / "pose.png"
            cache = PoseCache()
            with patch.object(crop, "composite_rgba", wraps=crop.composite_rgba) as render:
                with cache.for_source("a"):
                    report = crop.write_fixed_crop_png(psd, out)
                    expected = out.read_bytes()
                    crop.scale_crop(out, 2)
                with cache.for_source("a"):
                    self.assertEqual(crop.write_fixed_crop_png(psd, out), report)
                    self.assertEqual(out.read_bytes(), expected)
                    self.assertEqual(render.call_count, 1)
                    crop.write_fixed_crop_png(psd, out, padding=0)
                    psd[1].visible = False
                    crop.write_fixed_crop_png(psd, out)
                    psd[1].visible = True
                    self.assertEqual(render.call_count, 3)
                with cache.for_source("b"):
                    crop.write_fixed_crop_png(psd, out)
                with PoseCache(max_bytes=1).for_source("a"):
                    for _ in range(2):
                        crop.write_fixed_crop_png(psd, out)
                crop.write_fixed_crop_png(psd, out)
                self.assertEqual(render.call_count, 7)
