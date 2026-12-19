# GPU and full-desktop benchmark controls

First measure the three supported WaaS browser paths on the same host and
display profile with their shipped stream settings. Managed Selkies currently
uses WebSockets and deliberately passes `--use-cpu=true --auto-gpu=false`.
Treat any GPU-enabled candidate as a second, admin-controlled test build,
not a switch already enabled in the WaaS settings.

Record which machine has the GPU: the workspace worker's GPU can accelerate
desktop applications and possibly capture/encoding; the viewer's GPU can
accelerate browser decode and composition but cannot encode for the worker.
Record GPU vendor/model, driver, worker allocation, viewer GPU and browser
version, codec/profile/chroma, encoder, desktop renderer and decoder.
Do not collect serials, machine identifiers or unrelated device inventory.

## Laptop-only GPU baseline

If the GPU is on the viewing laptop only, leave the server and its
encoders unchanged for all runs. The main comparison uses the laptop
browser's normal hardware-acceleration setting and a dedicated clean
profile. If useful, repeat each profile on the same laptop with browser
hardware acceleration disabled, including a full browser relaunch,
and report it as a separate viewer-side comparison. Do not mix display
refresh rates, browser engines, decoder implementations or OS scaling
mid-series. Record whether hardware decode was observed for the actual
session (or unknown if the browser supplies no proof); enabling
acceleration is not proof that the hardware decoded every protocol.
The workload still includes the browser **inside** the workspace, where
the laptop's GPU cannot accelerate page rendering or video decode.

## Trials

1. **Software control:** same hardware, fixed browser viewer settings,
   and software desktop and stream encoding where supported. Note each
   backend's actual renderer/encoder.
2. **Desktop GPU:** keep stream encoder settings unchanged and accelerate
   the same desktop/browser workloads on the worker, where the actual
   display backend and driver support it. Record the desktop browser's
   active compositor/renderer and video decoder (not just device discovery).
3. **Selkies GPU encoding:** on the same worker, compare the patched
   Selkies profile with software versus a GPU-capable lab profile. Keep the
   desktop renderer, H.264 stream settings, resolution, bitrate budget,
   frame cap, browser and network path fixed. Use the actual backend and
   report any fallback as software, not as a successful GPU run. Leave the
   VNC encoder configuration unchanged; GPU desktop rendering in VNC does
   not imply hardware encoding of the remote stream.
4. **Viewer GPU**, if the GPU is on the client instead: keep the server and
   stream unchanged and compare the same browser with client acceleration
   on/off. Verify the active decoder/compositor where the browser exposes
   it, and record a separate series.

Use the same full desktop clicks, window movement, page scroll, tab
changes and video playback in every applicable trial; measure responsiveness
and visual fidelity alongside the synthetic control. Run fullscreen/screen
changes and auto-resize as a separate functional suite. If measuring two
1920×1080 monitors, report per-screen metrics and total bandwidth/load;
unsupported layouts are “not supported”, not 0 FPS.

## GPU evidence and isolation

- Use an administrator-provisioned GPU test node and approved Kubernetes
  placement and device allocation. Confirm the workload's UID and only
  the required GPU access in the authorized test Pod. Don't use a
  privileged desktop or streamer, a host engine socket, arbitrary
  workspace-provided device paths, or broad device/host mounts.
- NVIDIA H.264 encoding requires that the exact card and driver expose
  NVENC; AMD/Intel require a VA-API H.264 encode entry point and the
  proper driver. A visible GPU or browser GPU label alone proves neither.
  [Selkies encoder documentation](https://github.com/selkies-project/selkies/blob/17d85ae9b882af28f238d512124eae129dd1697a/docs/components/index.md)
  identifies the encoder settings; measure the actual selected encoder and
  GPU/video-engine activity under load.
- KasmVNC and TigerVNC separately document DRI3 for rendering:
  [KasmVNC GPU acceleration](https://kasmweb.com/kasmvnc/docs/1.2.0/gpu_acceleration.html)
  and [TigerVNC Xvnc options](https://tigervnc.org/doc/Xvnc.html).
  Check the **measured** versions and driver support before enabling it.
- Track encode, decode and render utilization separately where supported,
  alongside client-visible FPS, input latency, CPU, peak memory, bandwidth
  and video playback dropped frames. Don't treat renderer or driver
  microbenchmarks as viewer performance. Keep all profiles on the same
  physical/native benchmark host; a GPU-less cloud/emulated run is only
  a functional check.
