set -euo pipefail
umask 077
export PATH=/usr/bin:/bin
secrets=/run/waas-selkies
[[ "$(id -u)" == 1000 && "$(id -g)" == 1000 ]] || exit 1
master=$(<"$secrets/master-token")
[[ "$master" =~ ^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$ ]] || exit 1
[[ -s "$secrets/tls.crt" && -s "$secrets/tls.key" ]] || exit 1
for name in $(compgen -e); do
    [[ "$name" == PATH ]] || unset "$name"
done
export SELKIES_MASTER_TOKEN="$master"
unset master
state=/tmp/waas-streamer
export HOME="$state/home" XDG_RUNTIME_DIR="$state/runtime" XDG_CACHE_HOME="$state/cache" XDG_STATE_HOME="$state/state"
export DISPLAY=:1 XAUTHORITY=/run/waas-xauth/Xauthority
mkdir -p "$HOME" "$XDG_RUNTIME_DIR" "$XDG_CACHE_HOME" "$XDG_STATE_HOME"
for ((i=0;i<60;i++)); do
    if /usr/bin/xrandr --query >/dev/null 2>&1; then break; fi
    sleep 1
done
((i<60)) || { echo 'Selkies-only: authenticated Xvfb is unavailable' >&2; exit 1; }
# Stock upstream binary. Lock resolution and display count to avoid the
# external X11 window-manager restart path that needs the managed patch.
exec /opt/waas-selkies/bundle/bin/selkies \
    --addr=0.0.0.0 --port=8080 --enable-https=true \
    --https-cert="$secrets/tls.crt" --https-key="$secrets/tls.key" --frame-ancestors="'none'" \
    --enable-basic-auth=false --mode=websockets --enable-dual-mode=false \
    --enable-cloudflare-turn=false --wayland=false --wm=false --desktop="false|locked" --session-switch=false \
    --use-cpu=true --auto-gpu=false --encoder=h264enc --use-paint-over-quality=false \
    --framerate=60,15-60 --video-bitrate=6000,500-12000 --congestion-control=true \
    --enable-resize="false|locked" --second-screen="false|locked" --manual-resolution="false|locked" \
    --audio-enabled=false --enable-sharing=false --enable-collab=false --enable-shared=false \
    --enable-clipboard=false --clipboard-seamless="false|locked" --enable-binary-clipboard="false|locked" --file-transfers=none --file-dialogs=false \
    --printing-enabled=false --command-enabled=false --pelorus=false --enable-metrics-http=false \
    --apps-catalog= --ui-sidebar-show-apps=false \
    --microphone-enabled=false --webcam-enabled=false --gamepad-enabled=false \
    --uinput-gamepad=false --publish-input-devices=false "$@"
