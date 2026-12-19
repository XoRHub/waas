# Real desktop UI and browsing workload

Run this scene in addition to the controlled X11 marker benchmark, not
instead of it. It compares genuine browser chrome, tab creation, page
navigation, text/image scrolling, video playback, terminal input and
composited desktop window movement in KasmVNC, TigerVNC through
Guacamole, and Selkies. The content is local by design, so WAN websites,
ads, font CDNs, and content drift aren't part of this test.

## Setup

1. Use the same host class, desktop environment/theme, single remote
   1920×1080 display, browser versions, DPI/scale, keyboard/mouse,
   viewer settings and network profile as the [main benchmark](README.md).
   Keep the outer browser viewer fullscreen at a verified 1:1 pixel map.
   Use the same **inner** browser build/profile settings for every
   protocol, at 100% browser zoom with a clean dedicated test profile.
   Disable sync/background network and notifications using lab policy or
   the same isolated preconfigured profiles in all runs. Do not mix
   hardware-accelerated and software-rendered browser trials.
2. In a terminal **inside the remote workspace**, from this directory, run:

   ```bash
   python3 desktop-workload.py
   ```

   It needs Python 3 and FFmpeg with `libvpx-vp9`; clip generation can
   take several seconds. Wait for `Ready at http://127.0.0.1:8765/` and
   record the printed SHA-256, FFmpeg version and browser version. The
   12-second silent VP9 test-pattern video is generated locally,
   1920×1080 at 30 source frames/s. Exact bytes can differ between FFmpeg
   or libvpx builds, so use the same build and check the hash for each
   session. The HTTP server uses only IPv4 loopback, serves a fixed
   allowlist with no third-party content, and never reads the workspace's
   files to fulfill HTTP requests. Don't forward or expose its port.
   Stop it with Ctrl+C after the trial. A dedicated clean inner browser
   with the same approved lab configuration and the service in the same
   desktop namespace is required; don't proxy localhost to an outside host.
3. Open an **inner** browser at `http://127.0.0.1:8765/` and a second
   terminal window for the UI test. Leave the service terminal minimized.
   Maximize the inner browser through its UI, not kiosk/fullscreen mode:
   address and tab rows must remain visible. Set the test terminal to
   approximately 800×520 with its title bar near viewport coordinate
   (140,160); use the same layout in every trial. Close unrelated apps
   and do not render private user content. Test all coordinates once
   during rehearsal, note them, then freeze them. Do not directly
   automate the remote X server for an input-latency result. If scripting
   inputs, send them to the *outer viewer on the client* and confirm they
   are delivered to the remote browser or desktop. Outer-browser shortcuts
   like Ctrl+L are not reliable in this nested setup; use direct pointer
   interaction with the inner UI.

## Fixed sequence

Practice once, then use ≥5 fresh sessions per protocol/network profile.
Rotate profile order as in the main benchmark. Again capture only the
test desktop during the approved interval, especially if using high
frame rate video for latency.

| Stage | Actions in the actual remote desktop | What to record |
|---|---|---|
| Idle | Wait for the overview to settle for 10 s; stop moving the pointer and record 10 s. | Idle downstream/upstream traffic, client and server CPU/memory, unexpected visual updates. |
| Address and tabs | Click the inner browser's address bar, select the URL using clicks or Ctrl+A inside that field, type `http://127.0.0.1:8765/article`, and press Enter. Wait 2 s. Click the inner browser's new-tab button, type `http://127.0.0.1:8765/gallery` in the focused **inner** field and press Enter. After 2 s, click the Journal tab and then Gallery, 2 s apart. | Input-to-first-visible completion and stalls for address typing, tab creation/switch, and page repaint. No FPS ranking from a single page swap. |
| Scroll and navigation | Click the Journal tab; then wheel down six equal increments spaced 300 ms, pause 1 s, then reverse by the same count. Use the same wheel/input driver, platform settings and cadence with the pointer at the same non-link location. Click the fixed header's Gallery link and scroll down four increments, pause 1 s, then click the inner browser's Back button. | Client-visible scroll changes, median/p95 visible frame gaps while moving, and missed/stalled input. Fixed captures of the same view at common positions help compare text and illustration quality. |
| Terminal and drag | Activate the remote test terminal using the desktop taskbar. Type `printf 'Desktop interaction fixture\n'; seq -w 1 36` and Enter. Then select the title bar near (320,172), drag horizontally to (1040,172) in 1.5 s, wait 2 s, and return along the same path in 1.5 s. Use a constant pointer path, e.g. 30 evenly spaced positions when scripting. Do not maximize/snap or let another app cover the window. | Input-to-visible text and output, then client-visible title-bar/window-edge changes, frame gaps, and reversals or incomplete drags. |
| Video | Return to the inner browser and click Video in the local navbar. Wait until the control bar is ready, then play the clip at its default 1× speed. Keep the pointer outside the player. For optional fullscreen playback, enter fullscreen while paused and keep that as a **separate** series; wait until geometry stabilizes before seeking to 0 and playing. Repeat three plays per trial, with the same seek/start sequence. | Input-to-first-visible video, steady-state effective motion-update cadence for video, freezes, quality, and transport/CPU changes. If matching or instrumenting actual source frame IDs, report uniquely visible source frames, not 30 FPS by definition. |

For a rigorous client-side input delay figure, correlate each click or
press with a local input-time reference and first visible change using
one clock, as in the marker benchmark. For the scrolling and drag
stages, analyze the actual rendered **outer-client screen** capture at
a calibrated sample rate, not screenshots captured inside the workspace.
For example, use a fixed text/landmark crop for scrolling or track a
window edge across frames for dragging. Count distinct positions that
pass a documented detection threshold (exclude cursor and caret),
divide by the active-motion interval, and report visible updates/s and
inter-update gaps; do not call it application-renderer FPS. For video,
source-frame matching can use motion regions against the same clip
decoded locally at its known 30 Hz, with documented scaling and
a calibrated error threshold. Without source matching, report a
client-observed motion-update estimate and freezes. Neither a video
player counter nor a pixel-change count in a compressing stream
proves exactly how many unique video source frames were painted.
`analyze-marker.py` is for the CRC-bearing marker clips, not these
unmarked real UI clips.

Run the same CPU/memory, flow accounting and quality controls from the
main benchmark. Report the two workloads separately, along with
full-stage counts and denominator/window choices, captures or traces,
rejected-calibration reasons, warm/cold cache state, and clip hash.
This runbook supplies no protocol performance results.

## Verify the fixture offline

```bash
python3 desktop-workload.py --self-test
```

This runs an isolated loopback smoke test with the generated video:
1080p30 VP9 format and duration (FFprobe), landing page, journal, gallery, video markup, an illustration, media
HEAD/byte ranges, rejected traversal/unlisted route, mismatched Host,
and unsatisfiable range. It does not involve a remote service or
benchmark any viewer.

For a local browser-fixture smoke (not a remote protocol test), start the
fixture and run this from a second shell with Playwright/Chromium installed:

```bash
node desktop-browser-smoke.cjs http://127.0.0.1:8765/
```

Use `WAAS_TEST_PLAYWRIGHT_MODULE` for an existing Playwright installation
and `WAAS_TEST_CHROME` for an explicitly pinned Chrome/Chromium executable.
This checks journal navigation, actual scrolling, a second gallery tab,
and decoded 1920×1080 video playback in Chromium. It blocks other origins
but does not launch a remote desktop or measure viewer performance.
