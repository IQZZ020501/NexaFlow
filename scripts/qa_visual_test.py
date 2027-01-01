"""Verify the document regression thresholds without a Docker daemon."""

import unittest

from PIL import Image, ImageDraw

from scripts.qa_visual import compare


class VisualChecks(unittest.TestCase):
    def setUp(self):
        self.reference = Image.new("RGB", (850, 700), "white")

    def test_antialiasing_noise_and_size_change(self):
        noise = Image.new("RGB", self.reference.size, (250, 245, 240))
        self.assertTrue(compare(self.reference, noise)[0]["passed"])
        result, mask = compare(self.reference, noise.crop((0, 0, 850, 690)))
        self.assertTrue(result["size_changed"])
        self.assertFalse(result["passed"])
        self.assertIsNone(mask)

    def test_missing_label_blocks_even_when_global_change_is_small(self):
        page = self.reference.copy()
        ImageDraw.Draw(page).rectangle((10, 10, 50, 25), fill="black")
        result, mask = compare(self.reference, page)
        self.assertLess(result["changed_fraction"], 0.003)
        self.assertFalse(result["passed"])
        self.assertEqual(mask.getbbox(), (10, 10, 51, 26))

    def test_distributed_changes_exceed_the_global_limit(self):
        page = self.reference.copy()
        draw = ImageDraw.Draw(page)
        for column in range(0, page.width, 64):
            draw.line((column, 0, column, page.height), fill="black")
        result, _ = compare(self.reference, page)
        self.assertLess(result["peak_tile"], 0.12)
        self.assertFalse(result["passed"])


if __name__ == "__main__":
    unittest.main()
