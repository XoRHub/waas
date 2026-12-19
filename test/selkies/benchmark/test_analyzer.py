#!/usr/bin/env python3
"""Offline synthetic-video checks; no protocol, desktop, or credentials."""

import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("marker", HERE / "analyze-marker.py")
MARKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MARKER)
CELL = 8
WIDTH, HEIGHT = (28 * CELL, CELL)
# Fixed independent CRC-8 vectors (polynomial 0x07, no reflection or XOR).
SAMPLE_CRC = {0: 0x00, 1: 0x07, 2: 0x0E, 4: 0x1C, 65535: 0x24}


def image(fid, checksum=None):
    if fid is None:
        return bytes([80] * WIDTH * HEIGHT)
    crc = SAMPLE_CRC[fid] if checksum is None else checksum
    string = f"0101{fid:016b}{crc:08b}"
    return b"".join(bytes([225 if bit == "1" else 16] * CELL) for bit in string) * HEIGHT


class MarkerTest(unittest.TestCase):
    def test_cells(self):
        for fid, crc in SAMPLE_CRC.items():
            self.assertEqual(MARKER.crc8(fid), crc)
            self.assertEqual(MARKER.decode(image(fid), CELL), fid)
        self.assertIsNone(MARKER.decode(image(1, 0), CELL))
        self.assertIsNone(MARKER.decode(image(None), CELL))

    def test_wrap_and_repeat(self):
        samples = [(i / 10, fid) for i, fid in enumerate([65535, 65535, 0, None, 2, 2, 2, 2, 2, 2, 2])]
        report = MARKER.analyze(samples, 0, 1)
        self.assertEqual(report["distinct_visible_ids"], 3)
        self.assertEqual(report["forward_visible_transitions"], 2)
        self.assertEqual(report["missing_source_ids_between_visible_ids"], 1)
        self.assertEqual(report["invalid_sample_fraction"], 0.1)
        with self.assertRaises(ValueError):
            MARKER.analyze(samples, 0, 2)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg needed")
    def test_video_cli(self):
        ids = [0, 0, 1, 1, None, 2, 2, 4, 4, 4, 4, 4, 4]
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "fixture.mkv"
            subprocess.run(
                ["ffmpeg", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
                 "-video_size", f"{WIDTH}x{HEIGHT}", "-framerate", "12", "-i", "-",
                 "-c:v", "ffv1", str(path)], input=b"".join(image(fid) for fid in ids), check=True,
            )
            trace = Path(temp) / "trace.csv"
            out = subprocess.check_output(
                [sys.executable, str(HERE / "analyze-marker.py"), str(path), "--x", "0", "--y", "0",
                 "--cell", str(CELL), "--start", "0", "--seconds", "1", "--csv", str(trace)],
                text=True,
            )
            stats = json.loads(out)
            self.assertEqual(stats["distinct_visible_ids"], 4)
            self.assertEqual(stats["visible_updates_per_s"], 3)
            self.assertEqual(stats["missing_source_ids_between_visible_ids"], 1)
            self.assertEqual(stats["valid_samples"], 11)
            self.assertIn("capture_pts_s,frame_id", trace.read_text())


if __name__ == "__main__":
    unittest.main()
