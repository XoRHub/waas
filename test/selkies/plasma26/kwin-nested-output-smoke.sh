#!/usr/bin/env bash
# Verify the patched nested backend independently of the browser and Kubernetes.
set -euo pipefail
: "${WAAS_PLASMA_IMAGE:?Set the local Plasma image to test}"
: "${WAAS_PLASMA_PLATFORM:?Set the target platform, for example linux/amd64}"
case "$WAAS_PLASMA_PLATFORM" in
    linux/*) ;;
    *) exit 64 ;;
esac

docker run --rm --platform "$WAAS_PLASMA_PLATFORM" --network none \
    --cap-drop ALL --security-opt no-new-privileges \
    --entrypoint /bin/bash "$WAAS_PLASMA_IMAGE" -ec '
    export LANG=C.UTF-8 QT_QPA_PLATFORM=wayland KWIN_COMPOSE=Q
    export QT_QUICK_BACKEND=software LIBGL_ALWAYS_SOFTWARE=1
    XDG_RUNTIME_DIR=$(mktemp -d)
    export XDG_RUNTIME_DIR
    chmod 0700 "$XDG_RUNTIME_DIR"
    outer= inner=
    cleanup() {
        for pid in "$inner" "$outer"; do
            if [[ -n "$pid" ]]; then
                kill "$pid" 2>/dev/null || true
                wait "$pid" 2>/dev/null || true
            fi
        done
    }
    trap cleanup EXIT
    wait_outputs() {
        local socket=$1 log=$2
        for ((i=0;i<60;i++)); do
            if [[ -S "$XDG_RUNTIME_DIR/$socket" ]] && \
                WAYLAND_DISPLAY="$socket" wayland-info > /tmp/outputs; then
                if [[ $(grep -c "logical_width: 1920, logical_height: 1080" /tmp/outputs) == 2 ]] &&
                    grep -q "logical_x: 0, logical_y: 0" /tmp/outputs &&
                    grep -q "logical_x: 1920, logical_y: 0" /tmp/outputs; then
                    printf "%s\n" "$socket"
                    grep -E "logical_(x|width)" /tmp/outputs
                    return 0
                fi
            fi
            sleep 1
        done
        cat "$log" >&2
        return 1
    }
    dbus-run-session -- kwin_wayland --virtual --width 1920 --height 1080 \
        --output-count 2 --socket waas-host > /tmp/kwin-host.log 2>&1 &
    outer=$!
    wait_outputs waas-host /tmp/kwin-host.log
    KWIN_WAAS_FOLLOW_OUTPUTS=1 WAYLAND_DISPLAY=waas-host \
        dbus-run-session -- kwin_wayland --wayland-display waas-host \
        --socket waas-nested > /tmp/kwin-nested.log 2>&1 &
    inner=$!
    wait_outputs waas-nested /tmp/kwin-nested.log
'
