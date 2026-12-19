set -euo pipefail
umask 077
export PATH=/usr/bin:/bin HOME=/home/waas_user
export XDG_RUNTIME_DIR=/tmp/waas-desktop-runtime XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=labwc
export WAYLAND_DISPLAY=/run/waas-wayland/session/display.sock WLR_BACKENDS=wayland WLR_RENDERER=pixman WLR_WL_OUTPUTS=1
unset DISPLAY XAUTHORITY
mkdir -p "$XDG_RUNTIME_DIR" "$HOME/Desktop"
chmod 0700 "$XDG_RUNTIME_DIR"
for ((i=0;i<120;i++)); do
    if [[ -S "$WAYLAND_DISPLAY" ]]; then
        exec dbus-run-session -- labwc -C /etc/waas-labwc
    fi
    sleep 1
done
printf '%s\n' 'The isolated Wayland display was not published.' >&2
exit 1
