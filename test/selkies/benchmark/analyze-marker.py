#!/usr/bin/env python3
"""Measure rendered X11 marker IDs in a client-screen video, not transport FPS."""

import argparse
import csv
import json
import math
from pathlib import Path
import statistics
import subprocess
import sys

CELLS = 28


def crc8(frame_id):
    acc = 0
    for byte in (frame_id >> 8, frame_id & 255):
        acc ^= byte
        for _ in range(8):
            acc = ((acc << 1) ^ (7 if acc & 128 else 0)) & 255
    return acc


def decode(raw, cell):
    width = CELLS * cell
    offsets = (cell // 4, cell // 2, 3 * cell // 4)
    levels = [statistics.median(raw[y * width + col * cell + x] for x in offsets for y in offsets)
              for col in range(CELLS)]
    black = max(levels[0], levels[2])
    white = min(levels[1], levels[3])
    if white - black < 80:
        return None
    low, high = black + (white - black) / 3, white - (white - black) / 3
    val = 0
    for level in levels[4:]:
        if low < level < high:
            return None
        val = (val << 1) | int(level >= high)
    frame_id, received_crc = divmod(val, 256)
    return frame_id if crc8(frame_id) == received_crc else None


def analyze(samples, start, duration):
    s = [(pts, fid) for pts, fid in samples if start <= pts < start + duration]
    if len(s) < 2:
        raise ValueError("measurement window contains fewer than two capture frames")
    if s[0][0] > start + 0.1 or s[-1][0] < start + duration - 0.1:
        raise ValueError("capture must bracket the measurement window (within 100 ms)")
    valid = [(pts, fid) for pts, fid in s if fid is not None]
    last = None
    transitions = skipped = anomalous = 0
    for _, fid in valid:
        if last is None:
            last = fid
            continue
        delta = (fid - last) & 65535
        last = fid
        if not delta:
            continue
        if delta > 32767:
            anomalous += 1
            continue
        transitions += 1
        skipped += delta - 1
    gaps = [b[0] - a[0] for a, b in zip(s, s[1:])]
    return {
        "window_start_s": start,
        "duration_s": duration,
        "sample_count": len(s),
        "sample_hz": round((len(s) - 1) / (s[-1][0] - s[0][0]), 3),
        "capture_max_gap_ms": round(max(gaps) * 1000, 3),
        "valid_samples": len(valid),
        "invalid_sample_fraction": round(1 - len(valid) / len(s), 4),
        "distinct_visible_ids": len(set(fid for _, fid in valid)),
        "forward_visible_transitions": transitions,
        "visible_updates_per_s": round(transitions / duration, 3),
        "missing_source_ids_between_visible_ids": skipped,
        "backward_marker_jumps": anomalous,
    }


def scan(path, x, y, cell):
    info = subprocess.check_output(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height:frame=best_effort_timestamp_time", "-show_frames", "-of", "json",
         str(path)], text=True,
    )
    ll = json.loads(info)
    if not ll["streams"]:
        raise ValueError("no video stream")
    (stream,) = ll["streams"]
    width = cell * CELLS
    if x < 0 or y < 0 or x + width > stream["width"] or y + cell > stream["height"]:
        raise ValueError("marker crop exceeds video dimensions")
    timestamps = [float(f["best_effort_timestamp_time"]) for f in ll["frames"]]
    if not timestamps or any(not math.isfinite(t) for t in timestamps) or any(
        b <= a for a, b in zip(timestamps, timestamps[1:])
    ):
        raise ValueError("capture must have strictly increasing, finite frame timestamps")
    # Bytes in the raw pipe do not carry time. Keep real PTS from FFprobe
    # above, and give the pipe unique synthetic PTS solely for the muxer.
    filt = f"crop={width}:{cell}:{x}:{y}:exact=1,format=gray,settb=1/1000,setpts=N"
    cmd = ["ffmpeg", "-v", "error", "-nostdin", "-noautorotate", "-i", str(path),
           "-map", "0:v:0", "-an", "-sn", "-vf", filt, "-fps_mode", "passthrough",
           "-enc_time_base", "1:1000", "-pix_fmt", "gray", "-f", "rawvideo", "-"]
    samples = []
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as process:
        try:
            for t in timestamps:
                raw = process.stdout.read(width * cell)
                if len(raw) != width * cell:
                    raise ValueError("capture timestamps do not match decoded frames")
                samples.append((t - timestamps[0], decode(raw, cell)))
            if process.stdout.read(1):
                raise ValueError("capture has decoded frames without timestamps")
        except Exception:
            process.kill()
            raise
        if process.wait():
            raise ValueError("ffmpeg could not decode capture")
    return samples


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path)
    parser.add_argument("--x", type=int, default=32, help="first marker cell pixel x")
    parser.add_argument("--y", type=int, default=32, help="first marker cell pixel y")
    parser.add_argument("--cell", type=int, default=14, help="cell width and height in captured pixels")
    parser.add_argument("--start", type=float, default=5, help="seconds from first captured sample")
    parser.add_argument("--seconds", type=float, default=30, help="measurement-window duration")
    parser.add_argument("--csv", type=Path, help="optional timestamp and decoded-ID sample trace")
    args = parser.parse_args()
    if (args.cell < 4 or args.start < 0 or args.seconds <= 0 or
            not math.isfinite(args.start) or not math.isfinite(args.seconds)):
        parser.error("cell must be at least 4 px and the time window finite and positive")
    try:
        samples = scan(args.video.resolve(), args.x, args.y, args.cell)
        report = analyze(samples, args.start, args.seconds)
        if args.csv:
            with args.csv.open("x", newline="") as out:
                rows = csv.writer(out)
                rows.writerow(("capture_pts_s", "frame_id"))
                rows.writerows(samples)
        print(json.dumps(report, indent=2))
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print(f"capture analysis failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
