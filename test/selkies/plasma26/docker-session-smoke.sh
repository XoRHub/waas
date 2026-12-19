#!/usr/bin/env bash
# Real Selkies browser test in a disposable local-only Docker fixture.
set -euo pipefail
: "${WAAS_PLASMA_IMAGE:?Set the local Plasma image to test}"
: "${WAAS_PLASMA_PLATFORM:?Set the target platform, for example linux/amd64}"
case "$WAAS_PLASMA_PLATFORM" in
    linux/*) ;;
    *) exit 64 ;;
esac
lab=$(cd -- "$(dirname -- "$0")" && pwd)
state=$(mktemp -d)
arch=${WAAS_PLASMA_PLATFORM#linux/}
name="waas-kwin-docker-$arch-$(openssl rand -hex 6)"
started=false
cleanup() {
    if [[ "$started" == true ]]; then docker stop "$name" >/dev/null 2>&1 || true; fi
    rm -rf "$state"
}
trap cleanup EXIT
umask 077
openssl rand -hex 32 > "$state/password"
# The private parent directory protects the temporary bind mount on the host.
chmod 0444 "$state/password"

docker run -d --rm --name "$name" --platform "$WAAS_PLASMA_PLATFORM" \
    --cap-drop ALL --security-opt no-new-privileges --read-only \
    --tmpfs /tmp:uid=1000,gid=1000,mode=1777 \
    --tmpfs /home/waas_user:uid=1000,gid=1000,mode=0700 --shm-size 256m \
    --memory 4g --cpus 2 --publish 127.0.0.1::8080 \
    --mount "type=bind,source=$lab/docker-session.sh,target=/run/lab-session.sh,readonly" \
    --mount "type=bind,source=$state/password,target=/run/lab-password,readonly" \
    --entrypoint /bin/bash "$WAAS_PLASMA_IMAGE" /run/lab-session.sh >/dev/null
started=true
binding=$(docker port "$name" 8080/tcp)
[[ "$binding" =~ ^127\.0\.0\.1:[0-9]+$ ]]
export WAAS_DOCKER_SMOKE_PORT=${binding##*:}
export WAAS_DOCKER_SMOKE_CONTAINER=$name WAAS_DOCKER_SMOKE_PASSWORD=$state/password
for ((i=0;i<90;i++)); do
    if docker exec "$name" pgrep -u 1000 -x plasmashell >/dev/null 2>&1; then break; fi
    sleep 1
done
docker exec "$name" pgrep -u 1000 -x plasmashell >/dev/null
docker exec "$name" /opt/waas-selkies/bundle/bin/selkies --version
docker exec "$name" bash -ec 'uname -m; grep -E "CapEff:|NoNewPrivs:|Seccomp:" /proc/1/status'
node "$lab/docker-session-browser.cjs"
