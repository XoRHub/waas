#!/usr/bin/env bash
# Runs only on a disposable Linux lab. No production cluster, credential or
# listener is ever used. For the media test the X11 connection must be local.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
: "${WAAS_TEST_SELKIES_BIN:?Set this to the verified Selkies 2.3.0 binary}"
command -v Xvfb >/dev/null
command -v node >/dev/null
d=$(mktemp -d)
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  rm -rf "$d"
}
trap cleanup EXIT
mkdir -p "$d"/{home,runtime,cache,state}
export WAAS_SELKIES_BROWSER_LAB="$d"
lab_clipboard=${WAAS_SELKIES_TEST_CLIPBOARD_MODE:-false}
case "$lab_clipboard" in false|in|out|true) ;; *) echo 'Invalid lab clipboard mode' >&2; exit 1 ;; esac
if [[ "$lab_clipboard" != false ]]; then command -v xclip >/dev/null; fi

openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
  -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 \
  -keyout "$d/streamer.key" -out "$d/streamer.crt" >/dev/null 2>&1
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
  -subj /CN=portal.localhost -addext subjectAltName=DNS:portal.localhost,DNS:*.stream.portal.localhost \
  -keyout "$d/browser.key" -out "$d/browser.crt" >/dev/null 2>&1
export XAUTHORITY="$d/Xauthority"
: > "$XAUTHORITY"
n=$((50 + RANDOM % 880))
local_addr=:
listener=(-nolisten tcp)
if [[ "${WAAS_SELKIES_LAB_HANDSHAKE_ONLY:-}" == 1 ]]; then
  # Only in a private local namespace: Xvfb's TCP listener uses Xauthority
  # but is not guaranteed to bind only loopback on other Linux hosts.
  : "${WAAS_TEST_ISOLATED_NETNS:?Use an isolated network namespace for the TCP-only handshake smoke}"
  local_addr=127.0.0.1:
  listener=(-listen tcp -nolisten unix)
fi
export DISPLAY="$local_addr$n"
xauth -f "$XAUTHORITY" add "$DISPLAY" MIT-MAGIC-COOKIE-1 "$(openssl rand -hex 16)"
Xvfb ":$n" -screen 0 1920x1080x24 "${listener[@]}" -auth "$XAUTHORITY" > "$d/xvfb.log" 2>&1 &
pids+=("$!")
for _ in {1..30}; do xdpyinfo >/dev/null 2>&1 && break; sleep .1; done
xdpyinfo >/dev/null
if [[ "${WAAS_SELKIES_LAB_HANDSHAKE_ONLY:-}" == 1 ]]; then
  xsetroot -solid '#224488'
  xmessage -geometry 460x320+440+300 -buttons OK:0 'XORHub Selkies lab desktop' >/dev/null 2>&1 &
  pids+=("$!")
else
  probe=${WAAS_TEST_DISPLAY_PROBE:-}
  if [[ -z "$probe" ]]; then
    cc -O2 -Wall -Wextra -Werror -o "$d/probe" test/selkies/display-probe.c -lX11
    probe="$d/probe"
  fi
  export WAAS_SELKIES_LAB_PROBE_LOG="$d/probe.log"
  "$probe" > "$WAAS_SELKIES_LAB_PROBE_LOG" 2>&1 &
  pids+=("$!")
  for _ in {1..30}; do grep -qx ready "$WAAS_SELKIES_LAB_PROBE_LOG" && break; sleep .1; done
  grep -qx ready "$WAAS_SELKIES_LAB_PROBE_LOG"
fi
python3 -c 'import secrets; print(secrets.token_urlsafe(32))' > "$d/master-token"
export SELKIES_MASTER_TOKEN
SELKIES_MASTER_TOKEN=$(cat "$d/master-token")
HOME="$d/home" XDG_RUNTIME_DIR="$d/runtime" XDG_CACHE_HOME="$d/cache" XDG_STATE_HOME="$d/state" \
  "$WAAS_TEST_SELKIES_BIN" --addr=127.0.0.1 --port=8080 --enable-https=true \
  --https-cert="$d/streamer.crt" --https-key="$d/streamer.key" --frame-ancestors="'none'" \
  --enable-basic-auth=false --mode=websockets --enable-dual-mode=false \
  --enable-cloudflare-turn=false --wayland=false --wm=false --desktop="false|locked" --session-switch=false \
  --use-cpu=true --auto-gpu=false --encoder=h264enc --use-paint-over-quality=false \
  --framerate=60,15-60 --video-bitrate=6000,500-12000 --congestion-control=true \
  --enable-resize="false|locked" --second-screen="false|locked" \
  --audio-enabled=false --enable-sharing=false --enable-collab=false --enable-shared=false \
  --enable-clipboard="$lab_clipboard" --clipboard-seamless="false|locked" --enable-binary-clipboard="false|locked" --file-transfers=none \
  --printing-enabled=false --command-enabled=false --pelorus=false --enable-metrics-http=false \
  --apps-catalog= --ui-sidebar-show-apps=false \
  --microphone-enabled=false --webcam-enabled=false --gamepad-enabled=false \
  --uinput-gamepad=false --publish-input-devices=false > "$d/streamer.log" 2>&1 &
pids+=("$!")
unset SELKIES_MASTER_TOKEN
for _ in {1..60}; do
  if curl -fsS --noproxy '*' --cacert "$d/streamer.crt" https://127.0.0.1:8080/api/health >/dev/null 2>&1; then break; fi
  sleep .2
done
curl -fsS --noproxy '*' --cacert "$d/streamer.crt" https://127.0.0.1:8080/api/health
go test ./wwt/internal/selkies -run '^TestLiveEmbeddedSelkies$' -v -count=1 -timeout 180s
