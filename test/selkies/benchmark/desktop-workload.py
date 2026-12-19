#!/usr/bin/env python3
"""Offline, loopback-only browser scenes for the WaaS desktop benchmark."""

import argparse
import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import urllib.error
import urllib.request


CSS = """
*{box-sizing:border-box}html{scroll-behavior:auto}body{margin:0;background:#f3f5ef;
color:#17292b;font:18px/1.6 system-ui,sans-serif}
header{background:#edf1e8;border-bottom:1px solid #bdc9bc;position:sticky;top:0;z-index:1}
nav{display:flex;gap:2rem;align-items:center;margin:auto;max-width:1120px;padding:1rem 2rem}
nav strong{margin-right:auto;letter-spacing:.08em}a{color:#194f57}a:focus{outline:2px solid #b05b1d}
main{max-width:1120px;margin:auto;padding:2rem 2rem 4rem}h1{font-size:3rem;line-height:1.1;margin:.3rem 0 1rem}
h2{font-size:1.65rem;line-height:1.2}p{max-width:74ch}figure{margin:0}
figcaption{padding:.25rem .4rem;color:#395252;font-size:.95rem}img,video{display:block;width:100%;height:auto;background:#18292a}
article{margin:2rem 0 4rem;border-top:1px solid #bdc9bc;padding-top:1rem}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1.5rem}
.card{background:#fff;border:1px solid #c6d0c7;padding:.75rem}
.kicker{font-size:.85rem;text-transform:uppercase;letter-spacing:.12em;color:#3e665e}
"""
ENTRIES = (
    ("The quiet edge of the harbor", "At low tide, the old slip becomes a ladder of wet stone. A row of empty mooring rings follows the path to the workshop, where the afternoon sun reaches the blue door before it lights the water.", "Workers once used the step nearest the shed to check the day's water level. Today a small brass mark still shows where they stood, alongside a groove polished by tools and boots."),
    ("A footpath above the reed beds", "The path rises in three gentle turns. On the first bend the river disappears behind willows; on the second it returns between the reeds. The last bend opens onto a field marked by a single fence post.", "Take a minute near the bench and look back. A shallow runnel traces the foot of the slope, bringing rainwater past the path and into the field without cutting through it."),
    ("Copper roofs after the rain", "Rain deepens the green on the roofs around the square. Water gathers below the gutters and crosses the paving in thin lines, leaving islands of dry stone under the narrow awnings.", "The oldest shop has a deep sill on its southern side, just wide enough for a row of jars. Each catches a different reflection from the buildings opposite."),
    ("Signs of an older orchard", "Beyond the east wall, three trees lean over a rectangle of rough grass. Their placements look uneven until you notice the outlines of the old rows in the ground.", "The western gate was moved when the lane was widened. A carved hinge remains in the wall and gives a good starting point for imagining the original boundary."),
    ("A bridge built around a bend", "Two short spans meet above the center of the stream, angled just enough to follow its turn. The handrail changes from wood to stone above the second pier.", "On bright days the shadow of the rail makes the angle easier to see. Look from the upstream path rather than from the road."),
    ("The last stop before the hill", "A tiny shelter sits where the main road leaves the houses. Its back wall holds a painted map with the old street names, and a worn line on the floor shows where the door opened.", "The view from the shelter is mostly sky until the last bus leaves. Then the bend becomes visible and the first few meters of the hill come into view."),
)
PALETTES = (
    ("#efcf99", "#9d6659", "#355c61", "#1a4244"),
    ("#d5e0bb", "#a9a96f", "#698b77", "#2e4f48"),
    ("#d8c29e", "#8d646d", "#52707d", "#1f3a4d"),
    ("#f0d7b6", "#ca946f", "#728475", "#3b6361"),
    ("#d4ddeb", "#8390ad", "#586c89", "#27394e"),
    ("#ebcbad", "#b48785", "#776c88", "#414568"),
)


def page(title, contents):
    return f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} | Field Notes Lab</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/style.css">
<header><nav aria-label="Main"><strong>FIELD NOTES LAB</strong><a href="/">Overview</a>
<a href="/article">Journal</a><a href="/gallery">Gallery</a><a href="/video">Video</a></nav></header>
<main>{contents}</main></html>""".encode()


def scene_svg(i):
    sky, far, near, water = PALETTES[i]
    sun = 170 + i * 120
    hills = 185 + i * 17
    ripples = "".join(
        f'<path d="M{x} {y}h{45 + (i * 19 + x) % 87}" opacity=".18"/>'
        for y in range(345, 525, 28) for x in range((y * 17) % 140, 960, 160)
    )
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
<rect width="960" height="540" fill="{sky}"/><circle cx="{sun}" cy="120" r="52" fill="#fff0d3"/>
<path d="M0 250Q130 {hills} 310 242T680 182T960 215V540H0Z" fill="{far}"/>
<path d="M0 312Q260 215 525 324T960 287V540H0Z" fill="{near}"/>
<path d="M0 351Q387 303 960 386V540H0Z" fill="{water}"/>
<g fill="none" stroke="#fff9df" stroke-width="4">{ripples}</g>
<path d="M0 540L500 438 691 443 361 540Z" fill="{far}"/></svg>""".encode()


def figure(i):
    return f"""<figure><img src="/view-{i + 1}.svg" width="960" height="540"
alt="Illustrated landscape, scene {i + 1}"><figcaption>{ENTRIES[i][0]}</figcaption></figure>"""


def assets(clip):
    article = "".join(f"<article><h2>{title}</h2><p>{text}</p>{figure(i)}<p>{note}</p></article>"
                      for i, (title, text, note) in enumerate(ENTRIES))
    gallery = "".join(f'<div class="card">{figure(i)}<p>{text}</p></div>'
                      for i, (_, text, _) in enumerate(ENTRIES))
    pages = {
        "/": page("Overview", """<p class="kicker">Offline benchmark notebook</p><h1>Field notes from the river</h1>
<p>Six short observations from the same walk, collected in a journal and illustrated gallery.</p>
<p><a href="/article">Read the field journal</a> · <a href="/gallery">Browse the illustrations</a></p>""" + figure(0)),
        "/article": page("Journal", '<p class="kicker">Six scenes</p><h1>The field journal</h1>' + article),
        "/gallery": page("Gallery", '<p class="kicker">Illustrations</p><h1>The gallery</h1><div class="grid">' + gallery + "</div>"),
        "/video": page("Video", """<p class="kicker">Generated local sample · 12 s · 1080p30</p><h1>Motion clip</h1>
<p>Start playback from the controls. This silent generated clip is served by this local machine.</p>
<video controls playsinline preload="auto" width="1920" height="1080"
aria-label="12-second generated motion sample" src="/clip.webm"></video>"""),
    }
    out = {path: ("text/html; charset=utf-8", content) for path, content in pages.items()}
    for i in range(len(ENTRIES)):
        out[f"/view-{i + 1}.svg"] = ("image/svg+xml", scene_svg(i))
    out["/icon.svg"] = ("image/svg+xml", b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#194f57"/><circle cx="8" cy="8" r="4" fill="#f3f5ef"/></svg>')
    out["/style.css"] = ("text/css; charset=utf-8", CSS.encode())
    out["/clip.webm"] = ("video/webm", clip)
    return out


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        return

    def do_GET(self):
        self.serve(True)

    def do_HEAD(self):
        self.serve(False)

    def serve(self, body):
        # Deny foreign Host headers and all content outside the static allowlist.
        if self.headers.get_all("Host") != [f"127.0.0.1:{self.server.server_port}"]:
            self.send_error(421)
            return
        entry = self.server.assets.get(self.path)
        if entry is None:
            self.send_error(404)
            return
        kind, data = entry
        header = self.headers.get("Range") if self.path == "/clip.webm" else None
        start, stop, status = 0, len(data) - 1, 200
        if header is not None:
            match = re.fullmatch(r"bytes=([0-9]{0,16})-([0-9]{0,16})", header)
            if match and any(match.groups()):
                first, last = match.groups()
                if first:
                    start, stop = int(first), min(stop, int(last)) if last else stop
                else:
                    start = max(0, len(data) - int(last))
            else:
                start = len(data)
            if not start <= stop:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{len(data)}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            status = 206
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(stop - start + 1))
        self.send_header("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        if kind == "video/webm":
            self.send_header("Accept-Ranges", "bytes")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{stop}/{len(data)}")
        self.end_headers()
        if body:
            try:
                self.wfile.write(data[start:stop + 1])
            except (BrokenPipeError, ConnectionResetError):
                pass


def video(path):
    subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
         "-i", "testsrc2=size=1920x1080:rate=30:duration=12", "-an", "-map_metadata", "-1",
         "-c:v", "libvpx-vp9", "-threads", "1", "-cpu-used", "6", "-deadline", "realtime",
         "-row-mt", "0", "-crf", "31", "-b:v", "0", "-g", "60", "-pix_fmt", "yuv420p",
         "-fflags", "+bitexact", "-flags:v", "+bitexact", str(path)], check=True,
        env={**os.environ, "LC_ALL": "C"},
    )
    return path.read_bytes()


def self_test(server, clip, clip_path):
    probed = json.loads(subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries",
         "format=duration:stream=codec_name,codec_type,width,height,avg_frame_rate",
         "-of", "json", str(clip_path)], text=True,
    ))
    if (probed["streams"] != [{"codec_name": "vp9", "codec_type": "video", "width": 1920,
                              "height": 1080, "avg_frame_rate": "30/1"}] or
            abs(float(probed["format"]["duration"]) - 12) > 0.001):
        raise ValueError("unexpected generated video stream")
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    fetch = urllib.request.build_opener(urllib.request.ProxyHandler({})).open
    try:
        for path, needle in (("/", b"Field notes from the river"), ("/article", b"The field journal"),
                             ("/gallery", b"The gallery"), ("/video", b"video controls"),
                             ("/view-1.svg", b"<svg")):
            with fetch(base + path, timeout=5) as reply:
                if needle not in reply.read() or "frame-ancestors 'none'" not in reply.headers["Content-Security-Policy"]:
                    raise ValueError(f"asset check failed: {path}")
        with fetch(urllib.request.Request(base + "/clip.webm", method="HEAD"), timeout=5) as reply:
            if int(reply.headers["Content-Length"]) != len(clip) or reply.read():
                raise ValueError("video HEAD check failed")
        for request_range, expected in (("bytes=0-63", clip[:64]), ("bytes=-16", clip[-16:])):
            req = urllib.request.Request(base + "/clip.webm", headers={"Range": request_range})
            with fetch(req, timeout=5) as reply:
                if reply.status != 206 or reply.read() != expected:
                    raise ValueError("video range check failed")
        for path, headers, expected in (
            ("/desktop-workload.py", {}, 404),
            ("/../clip.webm", {}, 404),
            ("/", {"Host": "invalid.example"}, 421),
            ("/clip.webm", {"Range": "bytes=999999999-"}, 416),
        ):
            try:
                fetch(urllib.request.Request(base + path, headers=headers), timeout=5)
            except urllib.error.HTTPError as error:
                if error.code == expected:
                    continue
                raise
            raise ValueError(f"unexpected success for negative check: {path}")
    finally:
        server.shutdown()
        thread.join()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765, help="loopback port (default 8765)")
    parser.add_argument("--self-test", action="store_true", help="run HTTP and video asset smoke tests")
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error("port must be between 1024 and 65535")
    with tempfile.TemporaryDirectory(prefix="waas-desktop-benchmark-") as directory:
        clip_path = Path(directory) / "clip.webm"
        clip = video(clip_path)
        print(f"clip sha256={hashlib.sha256(clip).hexdigest()} bytes={len(clip)}", flush=True)
        with ThreadingHTTPServer(("127.0.0.1", 0 if args.self_test else args.port), Handler) as server:
            server.assets = assets(clip)
            if args.self_test:
                self_test(server, clip, clip_path)
                print("Offline desktop workload smoke: PASS")
            else:
                print(f"Ready at http://127.0.0.1:{server.server_port}/", flush=True)
                try:
                    server.serve_forever()
                except KeyboardInterrupt:
                    pass


if __name__ == "__main__":
    main()
