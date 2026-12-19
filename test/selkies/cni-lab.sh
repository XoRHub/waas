#!/usr/bin/env bash
# Real packet test of the operator ingress spec, not a production deployment.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${WAAS_SELKIES_LAB_CONTEXT:?Name the designated disposable kubectl context}"
: "${WAAS_SELKIES_LAB_ID:?Use the value of the lab-id label on the disposable nodes}"
: "${WAAS_SELKIES_LAB_IMAGE:?Use a preloaded BusyBox lab image (nothing is pulled)}"
[[ "$WAAS_SELKIES_LAB_ID" =~ ^[a-z0-9][a-z0-9-]{0,20}$ ]]
kctl() { "${WAAS_TEST_KUBECTL:-kubectl}" --context "$WAAS_SELKIES_LAB_CONTEXT" "$@"; }
[[ "$(kctl get nodes -l "waas.xorhub.io/selkies-lab=$WAAS_SELKIES_LAB_ID" -o jsonpath='{.items[*].metadata.name}')" == "$(kctl get nodes -o jsonpath='{.items[*].metadata.name}')" ]]
[[ -n "$(kctl get nodes -o jsonpath='{.items[0].metadata.name}')" ]]
run=$(printf '%s-%s' "$WAAS_SELKIES_LAB_ID" "$$")
workspace="selkies-w-$run"
platform="selkies-p-$run"
other="selkies-x-$run"
owned=()
cleanup() {
  for ns in "${owned[@]}"; do kctl delete namespace "$ns" --ignore-not-found --wait=false >/dev/null 2>&1 || true; done
}
trap cleanup EXIT
for ns in "$workspace" "$platform" "$other"; do
  kctl create namespace "$ns"
  owned+=("$ns")
  kctl label namespace "$ns" pod-security.kubernetes.io/enforce=restricted
done
pod() {
  local ns=$1 name=$2 app=$3 instance=$4
  shift 4
  python3 - "$ns" "$name" "$app" "$instance" "$WAAS_SELKIES_LAB_IMAGE" "$@" <<'PY' | kctl create -f -
import json,sys
ns,name,app,release,image,*command=sys.argv[1:]
labels={"app.kubernetes.io/name":app,"app.kubernetes.io/instance":release}
if name=="streamer":
    labels.update({"app":"fake-streamer","waas.xorhub.io/selkies-isolated":"true"})
json.dump(dict(apiVersion="v1",kind="Pod",metadata=dict(name=name,namespace=ns,labels=labels),
spec=dict(automountServiceAccountToken=False,
securityContext=dict(runAsNonRoot=True,runAsUser=65534,seccompProfile={"type":"RuntimeDefault"}),
containers=[dict(name="lab", image=image,imagePullPolicy="Never", command=command,
securityContext=dict(allowPrivilegeEscalation=False,capabilities={"drop":["ALL"]}))])), sys.stdout)
PY
}
pod "$workspace" streamer streamer fixture /bin/sh -ec 'mkdir -p /tmp/www; printf "fixture-ok\n" > /tmp/www/index.html; httpd -p 5901 -h /tmp/www; exec httpd -f -p 8080 -h /tmp/www'
pod "$platform" wwt waas-wwt fixture sleep 300
pod "$platform" api waas-api-server fixture sleep 300
pod "$platform" guacd waas-guacd fixture sleep 300
pod "$platform" other-release waas-wwt foreign sleep 300
pod "$workspace" co-tenant untrusted fixture sleep 300
pod "$other" forged-name waas-wwt fixture sleep 300
for ns in "$workspace" "$platform" "$other"; do
  if ! kctl -n "$ns" wait --for=condition=Ready pod --all --timeout=90s; then
    kctl -n "$ns" get pods -o wide
    kctl -n "$ns" get events --field-selector type=Warning
    exit 1
  fi
done
ip=$(kctl -n "$workspace" get pod streamer -o jsonpath='{.status.podIP}')
[[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
get() {
  kctl --request-timeout=10s -n "$1" exec "$2" -- \
    timeout 4 wget -q -T 2 -O - "http://$ip:$3/" 2>/dev/null
}
# Positive control before the rule: every client can reach both servers,
# so a later network denial cannot be a missing image, DNS or listener.
for peer in "$workspace co-tenant" "$platform wwt" "$platform api" "$platform guacd" "$platform other-release" "$other forged-name"; do
  read -r ns name <<< "$peer"
  for port in 8080 5901; do [[ "$(get "$ns" "$name" "$port")" == fixture-ok ]]; done
done
if [[ -n "${WAAS_TEST_POLICY_GENERATOR:-}" ]]; then
  gen=("$WAAS_TEST_POLICY_GENERATOR")
else
  gen=(go run ./test/smoke/cmd/selkies-policy-lab)
fi
"${gen[@]}" -platform "$platform" -workspace "$workspace" -release fixture | kctl apply -f -
blocked() {
  # A failed exec or stopped client is not a network-denial result.
  kctl --request-timeout=10s -n "$1" exec "$2" -- true >/dev/null &&
    ! get "$1" "$2" "$3" >/dev/null
}
converged=false
for _ in {1..20}; do
  if blocked "$workspace" co-tenant 8080 && blocked "$other" forged-name 8080; then converged=true; break; fi
  sleep 1
done
[[ "$converged" == true ]]
for name in wwt api; do
  [[ "$(get "$platform" "$name" 8080)" == fixture-ok ]]
  blocked "$platform" "$name" 5901
done
[[ "$(get "$platform" guacd 5901)" == fixture-ok ]]
blocked "$platform" guacd 8080
for peer in "$workspace co-tenant" "$platform other-release" "$other forged-name"; do
  read -r ns name <<< "$peer"
  blocked "$ns" "$name" 8080
  blocked "$ns" "$name" 5901
done
echo 'CNI ingress verified: exact WWT/API peers on 8080, guacd only on 5901, all other peers denied.'
