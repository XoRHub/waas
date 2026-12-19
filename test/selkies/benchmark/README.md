# WaaS browser desktop benchmark

Compare the three actual browser paths, not encoder FPS counters:

| Profile | Measured path |
|---|---|
| KasmVNC | WaaS workspace → KasmVNC's production-like browser endpoint |
| TigerVNC | WaaS workspace → TigerVNC → guacd/Guacamole → WaaS browser |
| Selkies | WaaS workspace → patched Selkies WebSockets/H.264 → WWT → WaaS browser |

`frame-marker.c` draws a deterministic moving tile field and stamps each
completed X11 submission with a 16-bit ID and CRC-8. It presents both in
one XCopyArea from an offscreen pixmap. The analyzer reads the actual
client-side displayed pixels from a recording, counts distinct IDs and
forward changes, and exposes repeats, bad samples and IDs that never
appeared in valid samples. It works over any of the paths above, including
when protocol statistics are unavailable. A new ID is a visible update
in the test workload; it is not a game/video workload estimate or a
count of video decode operations.

The synthetic fixture calibrates the recording and measures a controlled
visual stream, not the whole day-to-day desktop. Include the separate [desktop
workload](desktop-workload.md) and [GPU experiment](gpu.md) in the benchmark report.

## Fixed controls

- One at a time on the same server host/node class and the same browser
  client/machine/display. Record OS, browser and workspace/image digests,
  versions, CPU allocation, memory limits, GPU model/usage and encoder
  mode. Prefer the same underlying desktop and idle services, and capture
  every differing component in the result. Disable on-screen metric
  overlays, notifications, automatic resize and multiple displays.
- Set one remote X11 screen to 1920×1080 at 24-bit color and fullscreen
  the browser viewer with a pixel-for-pixel 1920×1080 content area,
  device pixel ratio 1, OS scaling 100%, browser zoom 100%, and no fit
  scaling. Fix refresh rate (e.g. 120 Hz for a 60 Hz source), hardware
  acceleration and the headless/headful choice. Use a foreground visible
  window, not tab screenshots or screenshots of the server desktop.
- Keep the same network path/conditions where comparable. Record RTT,
  loss, rate limits, physical client connection, Guacamole placement
  and WWT placement. Separate LAN and impaired-network runs. An upstream
  WebRTC/direct/TURN experiment is a different profile and must not be
  mixed into the managed WebSockets baseline. Don’t quietly substitute a
  direct TigerVNC viewer for Guacamole.
- First compare shipped settings; record codec, chroma/color, quality,
  bitrate/budget, FPS cap, encoding and hardware settings where visible.
  If testing a common bandwidth budget, report it as a different series.
  The same cap does not imply the same visual quality. Keep a calibration
  screenshot or independent quality measure if ranking bandwidth efficiency.

For a comparable amd64 Ubuntu 24.04 (Noble) XFCE lab, keep the same
desktop image and X11 workload, and derive the KasmVNC variant with the
[official KasmVNC v1.5.1 Noble package](https://github.com/kasmtech/KasmVNC/releases/download/v1.5.1/kasmvncserver_ubuntu_noble_1.5.1_amd64.deb).
Verify its SHA-256 before use:

```text
59020d4978b8130b7bda5fb8f0a920f722f233b6a3e4ec6151ce625e3fb414b4  kasmvncserver_ubuntu_noble_1.5.1_amd64.deb
```

Record that variant as the official KasmVNC server on the matched desktop,
not as an unmodified Kasm Workspaces image. A LinuxServer Webtop trial is
useful compatibility evidence but is not a substitute for the patched
managed Selkies path. Software-emulated QEMU runs are for functional
validation only; report real performance on native hardware.

## Collect idle and motion clips

Inside each authorized test workspace, use its existing `DISPLAY` and
`XAUTHORITY`. Don't use `sudo`, `xhost +`, or a host X socket. From this
directory with a C compiler and Xlib development files installed
(e.g. `libx11-dev` and `pkg-config` on Debian/Ubuntu):

```bash
cc -std=c11 -O2 -Wall -Wextra -Werror frame-marker.c -o frame-marker \
  $(pkg-config --cflags --libs x11)
./frame-marker idle
# In a separate trial:
./frame-marker motion 60
```

Wait for the picture and path to settle (10 seconds, same each trial),
then capture at least 37 seconds for a 5-second lead-in and 30-second
measurement window. Leave motion running through capture and collect
marker stderr. Stop it with Ctrl-C for its submission count and elapsed
time. That entire-process rate is a source health check, not an aligned
per-window denominator. At low server rates, calibrate the source
locally so an instrument-limited run isn't credited to the protocol.

On a dedicated X11 **client**, target a little around the visible marker
to minimize capture load. The example uses the X11 desktop's
browser viewport at screen origin and captures from (24,24); thus the
decoded marker begins at (8,8) in the saved crop. If it is elsewhere,
adjust the region without altering the viewport or resizing the captured
cells. See [FFmpeg's x11grab documentation](https://ffmpeg.org/ffmpeg-devices.html#x11grab).
On Wayland, record an equivalent timestamped screen crop using a
compositor-supported recorder, or use an external capture device if
software capture changes the browser load.

```bash
ffmpeg -n -f x11grab -draw_mouse 0 -video_size 416x32 -framerate 120 \
  -i "${DISPLAY}+24,24" -t 38 -an -c:v ffv1 -enc_time_base 1:1000000 \
  -fps_mode passthrough -f nut clip.nut
python3 analyze-marker.py clip.nut --x 8 --y 8 --cell 14 \
  --start 5 --seconds 30 --csv sample-trace.csv
```

The optional trace uses **capture** PTS relative to the first sample, not
server time. Invalid rows have no ID. A stationary screen should report
one distinct marker ID, zero updates, and near-zero invalid samples.
For motion, report the forward changes per second as **visible FPS**
(with the baseline ID counted separately, not as an update). Missing
IDs are gaps between decoded IDs, not totals for the run, and do not
distinguish encoder drops from client under-sampling. Large scan gaps,
CRC failures, or backwards jumps must be reported, not silently counted
as protocol failures. Strictly increasing FFprobe timestamps are
required; do not resample the video to a constant output frame rate. The
NUT file above avoids millisecond timestamp rounding; repeated samples
caused by capture stalls can still invalidate a trial.

**Calibration:** inspect the crop, run the stationary marker, then run
the fixture locally on the browser/capture workstation at 30 and 60 Hz
without remoting. Check that the local distinct-ID rate is close to the
source, the crop stays readable, and capture sample frequency is at
least twice the intended update rate. Repeat with recording disabled
while checking load, or use external capture if recording shifts load
materially. Reject uncalibrated runs; for example, predeclare ≤1%
invalid samples, no backwards jumps, and ≤2 sampling periods maximum
capture gap. Keep identical thresholds for all three profiles, and log
rejected runs with their reason.

## Latency, utilization, and traffic

**Input-to-visible latency:** use `./frame-marker latency`. The ID only
increments on each actual remote primary-button press; click away from
the marker at fixed coordinates. Use ≥30 isolated presses per trial,
spaced so each result is visible before the next, and vary their phase
relative to refresh. Timestamp the input trigger and first visible
new ID on the **same client clock**: for physical button-to-display,
use a high-frame-rate camera that sees both an LED on the input
actuation signal and the marker (one frame period is the resolution;
record the actual rate). For software input-to-capture, use an input
injector with a documented timestamp/source on the capture clock or a
captured client-side input-time visual indicator on the same sample
timeline; report that instrument's own latency/uncertainty. Never infer
when the click happened from the first changed marker or subtract
unsynchronized server timestamps. Measure median, p95 and misses;
don't turn timeouts into zeroes. CSV enables finding the first valid
new ID, but does not timestamp the click or provide a latency figure
without a separate reference. Report physical and software results
separately.

**CPU and memory:** during the same fixed window, collect start/end
cgroup CPU usage and sampled memory for the desktop, separately for
Guacamole/guacd or TURN if used, and for the client browser process
tree. Keep shared components dedicated or measure their baseline
separately. For cgroup v2 the CPU figure in cores is delta of
`cpu.stat`'s `usage_usec` divided by elapsed microseconds; report 1.0 as
one fully used core. Poll `memory.current` at 1 Hz and report median/peak
MiB with sampler details; don't mix process RSS with cgroup memory
without labeling. If possible log throttling and GPU/video utilization
to explain a low rate without CPU saturation.

**Network:** on the authorized private client test network, count only
the specific captured session's client-facing TCP and UDP flows in the
measurement window. Record directions and include the actual WebRTC
candidate path. Keep application and transport layers distinct:
report transport payload bytes (TCP payload bytes and UDP payload
length, including encryption overhead and TCP retransmissions, not
decoded media size), or report IP bytes with that exact label and
use the same layer for all three. Calculate Mbit/s as
`8 × bytes / (1,000,000 × seconds)`. Keep upstream/downstream separate.
Keep Guacamole backhaul or TURN relay legs in separate columns, not
double-counted as client traffic. No whole-interface total on a shared
runner, no mixed payload/line-rate comparisons, and no unrelated
user traffic capture. An isolated interface's coarse counters or
RTCP/Guac stats can diagnose, not replace these comparable flow metrics.

## Repeats and result format

Use at least five independent trials per mode per path, with randomized
or rotated order, fresh sessions and identical warmup/capture windows.
Run on a benign lab desktop and save protocol/config metadata, capture
PTS/IDs, stderr, per-run results and any failures. Report medians and
IQRs across trials, per-trial latency p50/p95 distributions (and misses),
and separate logs for rejected trials. Don't claim a winner if source
rates, sample rates or visual-quality levels make results incomparable.

| Profile / network / settings | Valid trials | Idle updates/s | Motion visible FPS | Input latency p50/p95 and misses | CPU cores desktop/gateway/client | Memory MiB desktop/gateway/client | Client RX/TX Mbit/s |
|---|---:|---:|---:|---|---|---|---|
| KasmVNC | pending | — | — | — | — | — | — |
| TigerVNC / Guacamole | pending | — | — | — | — | — | — |
| Selkies | pending | — | — | — | — | — | — |

The offline synthetic test checks CRC, repeat/skip/wrap handling and
analysis of a generated lossless video: `python3 test_analyzer.py`.
It doesn't measure any of the remote desktop paths.
