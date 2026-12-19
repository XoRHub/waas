set -euo pipefail
umask 077
export PATH=/usr/bin:/bin HOME=/home/waas_user DISPLAY=:1 XDG_SESSION_TYPE=x11
export XAUTHORITY=/run/waas-xauth/Xauthority
export XDG_RUNTIME_DIR=/tmp/waas-desktop-runtime
bundle=/opt/waas-selkies/bundle
mkdir -p "$XDG_RUNTIME_DIR" "$HOME/Desktop"
chmod 0700 "$XDG_RUNTIME_DIR"
if [[ ! -e "$HOME/.profile" ]]; then
    cp -rT /etc/skel "$HOME" 2>/dev/null || true
fi
auth=$(mktemp /run/waas-xauth/.authority.XXXXXXXX)
xauth -f "$auth" add "$DISPLAY" MIT-MAGIC-COOKIE-1 "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
chmod 0600 "$auth"
mv -fT "$auth" "$XAUTHORITY"
# The private emptyDir is shared only with the streamer. No TCP or VNC server.
# This container is the sole owner of display :1 in this Pod.
rm -f -- /tmp/.X1-lock /tmp/.X11-unix/X1
export LD_LIBRARY_PATH="$bundle/lib/selkies"
"$bundle/libexec/selkies/Xvfb" "$DISPLAY" -auth "$XAUTHORITY" -screen 0 1920x1080x24 \
    -nolisten tcp -noreset -s 0 -dpms -xkbdir "$bundle/share/selkies/xkb" &
xpid=$!
unset LD_LIBRARY_PATH
desk=
cleanup() {
    kill "$xpid" ${desk:+"$desk"} 2>/dev/null || true
    wait "$xpid" ${desk:+"$desk"} 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
for ((i=0;i<60;i++)); do
    kill -0 "$xpid" 2>/dev/null || exit 1
    if /usr/bin/xrandr --query >/dev/null 2>&1; then break; fi
    sleep 1
done
((i<60)) || { echo 'Selkies-only: authenticated Xvfb did not start' >&2; exit 1; }
dbus-run-session -- xfce4-session &
desk=$!
wait -n "$xpid" "$desk"
