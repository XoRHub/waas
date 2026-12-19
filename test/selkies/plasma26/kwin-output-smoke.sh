#!/usr/bin/env bash
# Isolated prerequisite check for the packaged KWin Wayland executable.
# The portal test separately checks nested output creation and streaming.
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
    dbus-run-session -- bash -ec '\''
        kwin_wayland --virtual --width 1920 --height 1080 --output-count 2 \
            --socket waas-test > /tmp/kwin-test.log 2>&1 &
        compositor=$!
        trap "kill $compositor 2>/dev/null || true; wait $compositor 2>/dev/null || true" EXIT
        for ((i=0;i<60;i++)); do
            if [[ -S "$XDG_RUNTIME_DIR/waas-test" ]] && \
                WAYLAND_DISPLAY=waas-test wayland-info > /tmp/outputs; then
                if [[ $(grep -c "logical_width: 1920, logical_height: 1080" /tmp/outputs) == 2 ]] &&
                    grep -q "logical_x: 0, logical_y: 0" /tmp/outputs &&
                    grep -q "logical_x: 1920, logical_y: 0" /tmp/outputs; then
                    grep -E "logical_(x|width)" /tmp/outputs
                    exit 0
                fi
            fi
            kill -0 "$compositor" || break
            sleep 1
        done
        cat /tmp/kwin-test.log >&2
        exit 1
    '\''
'
