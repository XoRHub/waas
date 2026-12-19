#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin HOME=/home/waas_user
export XDG_RUNTIME_DIR=/tmp/waas-desktop-runtime XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=KDE
export XDG_MENU_PREFIX=plasma- LANG=C.UTF-8
export KWIN_COMPOSE=Q QT_QUICK_BACKEND=software SOLID_DISABLE_UDISKS2=1
export LIBGL_ALWAYS_SOFTWARE=1
export KWIN_WAAS_FOLLOW_OUTPUTS=1
export WAYLAND_DISPLAY=/run/waas-wayland/session/display.sock
unset DISPLAY XAUTHORITY KWIN_WAYLAND_NO_PERMISSION_CHECKS
[[ "$(id -u):$(id -g)" == 1000:1000 ]] || exit 1
mkdir -p "$XDG_RUNTIME_DIR" "$HOME/Desktop"
chmod 0700 "$XDG_RUNTIME_DIR"
# XWayland clients, if launched by the inner KWin, need this private dir.
if [[ -L /tmp/.X11-unix ]]; then
    echo 'Unexpected symlink in the private desktop temporary directory.' >&2
    exit 1
fi
mkdir -p -m1777 /tmp/.X11-unix
for ((i=0;i<120;i++)); do
    if [[ -S "$WAYLAND_DISPLAY" ]]; then
        exec dbus-run-session -- startplasma-wayland
    fi
    sleep 1
done
echo 'The isolated Wayland display was not published.' >&2
exit 1
