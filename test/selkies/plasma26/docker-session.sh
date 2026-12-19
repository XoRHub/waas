#!/bin/bash
# Disposable loopback browser fixture, never a WaaS workspace entrypoint.
set -euo pipefail
umask 077
export LANG=C.UTF-8 SELKIES_WAYLAND_RENDERER=pixman
mkdir -p /tmp/host /tmp/inner
mkdir -p -m1777 /tmp/.X11-unix
chmod 0700 /tmp/host /tmp/inner
XDG_RUNTIME_DIR=/tmp/host /opt/waas-selkies/bundle/bin/selkies \
  --addr=0.0.0.0 --port=8080 --enable-https=false --enable-basic-auth=true --basic-auth-user=qa \
  --basic-auth-password-file=/run/lab-password --mode=websockets --enable-dual-mode=false \
  --wayland=true --wayland-socket-index=0 --wm=false --desktop='false|locked' --session-switch=false \
  --use-cpu=true --auto-gpu=false --encoder=h264enc --rate-control-mode=crf --video-crf=18 \
  --framerate=30,15-60 --video-bitrate=6000,500-20000 --congestion-control=true \
  --enable-resize='true|locked' --second-screen='true|locked' --audio-enabled='false|locked' \
  --enable-sharing=false --enable-collab=false --enable-shared=false --enable-clipboard='false|locked' \
  --file-transfers=none --file-dialogs=false --printing-enabled=false --command-enabled=false --pelorus=false --enable-metrics-http=false \
  --ui-show-sidebar=true --microphone-enabled='false|locked' --webcam-enabled='false|locked' --gamepad-enabled='false|locked' \
  --keyboard-keys-only=false --mac-option-as-alt=true --resize-min-short-side=720 \
  --ui-unfocused-image=none --video-lossless-still=true \
  --uinput-gamepad=false --publish-input-devices=false >/tmp/selkies.log 2>&1 &
streamer=$!
for ((i=0;i<60;i++)); do
  if [[ -S /tmp/host/wayland-0 ]]; then break; fi
  kill -0 "$streamer" || { cat /tmp/selkies.log; exit 1; }
  sleep 1
done
[[ -S /tmp/host/wayland-0 ]]
export XDG_RUNTIME_DIR=/tmp/inner XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=KDE
export XDG_MENU_PREFIX=plasma- KWIN_COMPOSE=Q QT_QUICK_BACKEND=software SOLID_DISABLE_UDISKS2=1
export LIBGL_ALWAYS_SOFTWARE=1 KWIN_WAAS_FOLLOW_OUTPUTS=1 WAYLAND_DISPLAY=/tmp/host/wayland-0
exec dbus-run-session -- startplasma-wayland
