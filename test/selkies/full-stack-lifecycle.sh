#!/usr/bin/env bash
# The supplied Kubernetes context and account must be disposable lab resources.
set -euo pipefail
umask 077
: "${WAAS_PRIVATE_LAB:?Set WAAS_PRIVATE_LAB=1 for the disposable private cluster only}"
[[ "$WAAS_PRIVATE_LAB" == 1 ]]
: "${WAAS_LAB_KUBE_CONTEXT:?Choose the disposable cluster's exact kubeconfig context}"
: "${WAAS_STACK_WORKSPACE_ID:?Set the exact disposable workspace UID}"
: "${WAAS_STACK_BROWSER_CERT:?Set the private relay's public certificate path}"
: "${WAAS_STACK_ADMIN_PASSWORD_FILE:?Set the temporary lab admin password file}"
kube=${WAAS_TEST_KUBECTL:-kubectl}
ns=${WAAS_LAB_PLATFORM_NAMESPACE:-waas-stack-lab}
username=${WAAS_STACK_USERNAME:-admin}
expected_name=${WAAS_STACK_WORKSPACE_NAME:-stack-validation}
workspace=$WAAS_STACK_WORKSPACE_ID
port=${WAAS_STACK_RELAY_PORT:-18443}
[[ $workspace =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ && $port =~ ^[0-9]{4,5}$ ]]
(( 10#$port >= 1024 && 10#$port <= 65535 ))
k(){ "$kube" --context "$WAAS_LAB_KUBE_CONTEXT" "$@"; }
api(){ curl --noproxy '*' -sSf --max-time 25 --connect-to "portal.localhost:443:127.0.0.1:$port" --cacert "$WAAS_STACK_BROWSER_CERT" "$@"; }
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
read -r name workload target < <(
 k -n "$ns" get workspaces -o json | python3 -c '
import json,sys
x=next(x for x in json.load(sys.stdin)["items"] if x["metadata"]["uid"]==sys.argv[1])
print(x["metadata"]["name"],x["spec"].get("workloadName") or x["metadata"]["name"],x["spec"]["targetNamespace"])
' "$workspace"
)
[[ $expected_name =~ ^stack-validation(-[a-z0-9]+)?$ && $username =~ ^[a-z0-9-]+$ ]]
[[ $name == "$expected_name" && $target == "waas-$username-$expected_name" ]]
k -n "$target" get pod "$workload" -o json > "$tmp/pod.json"
oldPod=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["metadata"]["uid"])' "$tmp/pod.json")
main=$(python3 -c 'import json,sys;print(next(x["name"] for x in json.load(open(sys.argv[1]))["spec"]["containers"] if x["name"]!="selkies"))' "$tmp/pod.json")
pvc=$(k -n "$ns" get workspace "$name" -o jsonpath='{.status.pvcName}')
[[ -n "$pvc" ]]
oldPVC=$(k -n "$target" get pvc "$pvc" -o jsonpath='{.metadata.uid}')
marker=$(openssl rand -hex 12)
proof="/home/waas_user/.waas-stack-pvc-proof-$marker"
k -n "$target" exec "$workload" -c "$main" -- sh -ec '
 test "$(id -u)" = 1000
 test ! -r /run/waas-selkies/master-token
 printf "%s\n" "$1" > "$2"
' sh "$marker" "$proof"
k -n "$target" exec "$workload" -c selkies -- sh -ec '
 test "$(id -u)" = 1001
 grep -Eq "^CapEff:[[:space:]]+0+$" /proc/1/status
 grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/1/status
 grep -Eq "^Seccomp:[[:space:]]+2$" /proc/1/status
 test -r /run/waas-selkies/master-token
 test ! -w /run/waas-selkies/master-token
'
python3 - "$WAAS_STACK_ADMIN_PASSWORD_FILE" "$username" <<'PY' > "$tmp/login.json"
import json,sys
print(json.dumps(dict(username=sys.argv[2],password=open(sys.argv[1]).read().strip())))
PY
api -c "$tmp/cookie" -H 'Content-Type: application/json' --data "@$tmp/login.json" https://portal.localhost/api/v1/auth/login >/dev/null
api -b "$tmp/cookie" -X POST "https://portal.localhost/api/v1/workspaces/$workspace/pause" >/dev/null
k -n "$target" wait --for=delete "pod/$workload" --timeout=120s
test "$(k -n "$target" get pvc "$pvc" -o jsonpath='{.metadata.uid}')" = "$oldPVC"
api -b "$tmp/cookie" -X POST "https://portal.localhost/api/v1/workspaces/$workspace/resume" >/dev/null
for _ in {1..100}; do
 if k -n "$ns" get workspace "$name" -o json | python3 -c '
import json,sys
s=json.load(sys.stdin).get("status",{})
raise SystemExit(0 if s.get("phase")=="Running" and s.get("selkies",{}).get("containerID") else 1)
'; then break; fi
 sleep 2
done
newPod=$(k -n "$target" get pod "$workload" -o jsonpath='{.metadata.uid}')
[[ -n "$newPod" && "$newPod" != "$oldPod" ]]
test "$(k -n "$ns" get workspace "$name" -o jsonpath='{.status.selkies.podUID}')" = "$newPod"
test "$(k -n "$target" get pvc "$pvc" -o jsonpath='{.metadata.uid}')" = "$oldPVC"
k -n "$target" exec "$workload" -c "$main" -- grep -qx "$marker" "$proof"
k -n "$target" exec "$workload" -c "$main" -- rm -f -- "$proof"
echo 'Actual Pods used separate hardened identities. Pause and resume replaced the Pod, retained the PVC and preserved the saved marker.'
