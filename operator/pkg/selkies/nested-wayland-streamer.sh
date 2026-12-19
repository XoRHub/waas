set -euo pipefail
umask 077
export PATH=/usr/bin:/bin
[[ "$(id -u):$(id -g)" == 1001:1000 ]] || exit 1
sidebar=${WAAS_SELKIES_SHOW_SIDEBAR:-false}
case "$sidebar" in true|false) ;; *) exit 64 ;; esac
second=false
case "${WAAS_SELKIES_DISPLAY_POLICY:-}" in
    auto) resize=true ;;
    fixed) resize=false ;;
    dual) resize=true; second=true ;;
    *) exit 64 ;;
esac
dpi=${WAAS_SELKIES_SCALING_DPI:-}
crf=${WAAS_SELKIES_VIDEO_CRF:-}
bitrate=6000,500-12000
paint=false
args=(--manual-resolution='false|locked')
if [[ ${WAAS_SELKIES_PLASMA_VIEWER:-false} == true ]]; then
    sidebar=true
    crf=${crf:-18}
    bitrate=12000,500-20000
    paint=true
    # Manual size makes the native viewer fit the fixed framebuffer on window resize.
    args+=(--ui-layout=default --video-paintover-crf=15,5-50)
    if [[ "$resize" == false ]]; then
        args[0]="--manual-resolution=true|locked"
        args+=(--manual-width=1920 --manual-height=1080)
    fi
fi
case "$dpi" in
    '') ;;
    96|120|144|168|192|216|240|264|288) args+=("--scaling-dpi=$dpi") ;;
    *) exit 64 ;;
esac
case "$crf" in
    '') ;;
    [5-9]|[1-4][0-9]|50) args+=("--video-crf=$crf,5-50" "--rate-control-mode=crf,cbr") ;;
    *) exit 64 ;;
esac
case "${WAAS_SELKIES_FORWARD_SHORTCUTS:-false}" in
    true) args+=(--mac-cmd-as-ctrl='false|locked' --keyboard-shortcuts='false|locked') ;;
    false) ;;
    *) exit 64 ;;
esac
secrets=/run/waas-selkies
master=$(<"$secrets/master-token")
[[ "$master" =~ ^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$ ]] || exit 1
[[ -s "$secrets/tls.crt" && -s "$secrets/tls.key" ]] || exit 1
for name in $(compgen -e); do
    [[ "$name" == PATH ]] || unset "$name"
done
export SELKIES_MASTER_TOKEN="$master"
unset master
# Runtime directory remains 0700; only its public Wayland socket is linked
# into the parent. The Desktop gets this volume read-only and has a different UID.
root=/run/waas-wayland/session
[[ ! -L "$root" ]] || exit 1
mkdir -p "$root"
[[ "$(stat -c '%u:%g' "$root")" == 1001:1000 ]] || exit 1
chmod 0750 "$root"
export XDG_RUNTIME_DIR
XDG_RUNTIME_DIR=$(mktemp -d "$root/runtime.XXXXXXXX")
export HOME=/tmp/waas-streamer/home XDG_STATE_HOME=/tmp/waas-streamer/state
export XDG_CACHE_HOME=/tmp/waas-streamer/cache SELKIES_WAYLAND_RENDERER=pixman
mkdir -p "$HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME"
published="$root/display.sock"
rm -f -- "$published"
/opt/waas-selkies/bundle/bin/selkies \
    --addr=0.0.0.0 --port=8080 --enable-https=true \
    --https-cert="$secrets/tls.crt" --https-key="$secrets/tls.key" --frame-ancestors="'none'" \
    --enable-basic-auth=false --mode=websockets --enable-dual-mode=false \
    --wayland=true --wayland-socket-index=0 --wm=false --desktop="false|locked" --session-switch=false \
    --use-cpu=true --auto-gpu=false --encoder=h264enc --use-paint-over-quality="$paint" \
    --framerate=30,15-60 --video-bitrate="$bitrate" --congestion-control=true "${args[@]}" \
    --enable-resize="$resize|locked" --second-screen="$second|locked" \
    --audio-enabled="false|locked" --enable-sharing=false --enable-collab=false --enable-shared=false \
    --enable-clipboard="false|locked" --clipboard-seamless="false|locked" --enable-binary-clipboard="false|locked" --file-transfers=none --file-dialogs=false \
    --printing-enabled=false --command-enabled=false --pelorus=false --enable-metrics-http=false --apps-catalog= \
    --ui-show-sidebar="$sidebar" --ui-sidebar-show-audio-settings="false|locked" \
    --ui-sidebar-show-clipboard=false --ui-sidebar-show-files=false --ui-sidebar-show-apps=false \
    --ui-sidebar-show-sharing=false --ui-sidebar-show-gamepads=false --ui-sidebar-show-webcam=false \
    --computer-use-token= --computer-use-bind= --recording-socket= \
    --microphone-enabled="false|locked" --webcam-enabled="false|locked" --gamepad-enabled="false|locked" \
    --uinput-gamepad=false --publish-input-devices=false "$@" &
pid=$!
cleanup() {
    rm -f -- "$published"
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    rm -rf -- "$XDG_RUNTIME_DIR"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
socket="$XDG_RUNTIME_DIR/wayland-0"
for ((i=0;i<90;i++)); do
    kill -0 "$pid" 2>/dev/null || exit 1
    if [[ -S "$socket" && ! -L "$socket" ]]; then
        chmod 0660 "$socket"
        ln -T -- "$socket" "$published"
        wait "$pid"
        exit $?
    fi
    sleep 1
done
echo 'The Selkies Wayland compositor did not create its private socket.' >&2
exit 1
