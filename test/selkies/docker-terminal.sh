#!/usr/bin/env bash
# Exercises the CLI as the actual managed desktop user, never as kubectl root.
# Login/start the disposable workspace through the private portal before running.
set -euo pipefail

[[ "${WAAS_PRIVATE_LAB:-}" == 1 ]] || { echo 'Disposable private lab only.' >&2; exit 1; }
: "${WAAS_LAB_KUBE_CONTEXT:?Choose the disposable cluster context.}"
: "${WAAS_DOCKER_TEST_POD:?Set the exact authorized workspace Pod.}"
: "${WAAS_DOCKER_TEST_NAMESPACE:?Set the dedicated workload namespace.}"
: "${WAAS_DOCKER_TEST_WORKSPACE_UID:?Set the Workspace UID used for runner enrollment.}"
: "${WAAS_DOCKER_TEST_BASE:?Set an offline BusyBox fixture digest already loaded in that runner.}"
[[ "$WAAS_DOCKER_TEST_BASE" =~ ^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$ ]] ||
    { echo 'Use an exact container image manifest digest for the test base.' >&2; exit 1; }

k(){ kubectl --context "$WAAS_LAB_KUBE_CONTEXT" "$@"; }
ns=$WAAS_DOCKER_TEST_NAMESPACE
pod=$WAAS_DOCKER_TEST_POD
owner='waas\.xorhub\.io/selkies-namespace-owner'
test "$(k get namespace "$ns" -o "jsonpath={.metadata.labels.$owner}")" = "$WAAS_DOCKER_TEST_WORKSPACE_UID"
test "$(k -n "$ns" get pod "$pod" -o "jsonpath={.metadata.labels.$owner}")" = "$WAAS_DOCKER_TEST_WORKSPACE_UID"

k -n "$ns" exec -i "$pod" -c desktop -- env WAAS_DOCKER_TEST_BASE="$WAAS_DOCKER_TEST_BASE" sh -s <<'DESKTOP'
set -eu
test "$(id -u)" = 1000
grep -Eq '^CapEff:[[:space:]]+0+$' /proc/self/status
grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
test ! -S /var/run/docker.sock
test -r /run/waas-docker-runner/cert.pem
test -n "$WAAS_DOCKER_RUNNER_HOST"
command -v docker
docker image inspect "$WAAS_DOCKER_TEST_BASE" >/dev/null
test "$(docker info --format '{{range .SecurityOptions}}{{println .}}{{end}}' | grep -c 'name=rootless')" -eq 1
t=$(mktemp -d)
image="waas-terminal-smoke:$(basename "$t"|tr '[:upper:]' '[:lower:]')"
cleanup(){ docker image rm "$image" >/dev/null 2>&1 || true; rm -rf "$t"; }
trap cleanup EXIT
printf 'docker workspace terminal passed\n' >"$t/proof"
{
  printf 'FROM %s\n' "$WAAS_DOCKER_TEST_BASE"
  printf '%s\n' 'COPY proof /proof' 'USER 65534:65534'
} >"$t/Dockerfile"
docker build --network=none --pull=false --tag "$image" "$t"
out=$(docker run --rm --pull=never --network=none --read-only --cap-drop=ALL \
    --security-opt no-new-privileges "$image" sh -c 'test "$(id -u)" = 65534 && cat /proof')
test "$out" = 'docker workspace terminal passed'
printf '%s\n' "$out"
DESKTOP

if [[ -n "${WAAS_DOCKER_TEST_UNBOUND_NAMESPACE:-}" && -n "${WAAS_DOCKER_TEST_UNBOUND_POD:-}" ]];then
    [[ "$WAAS_DOCKER_TEST_UNBOUND_NAMESPACE" != "$ns" ]]
    k -n "$WAAS_DOCKER_TEST_UNBOUND_NAMESPACE" exec "$WAAS_DOCKER_TEST_UNBOUND_POD" -c desktop -- sh -ec '
        test ! -r /run/waas-docker-runner/key.pem
        test -z "${WAAS_DOCKER_RUNNER_HOST:-}"
        if docker version >/dev/null 2>&1; then
            echo "Unbound workspace unexpectedly reached a Docker service." >&2; exit 1
        fi
    '
    echo 'Unbound workspace has no Docker identity or service.'
fi
