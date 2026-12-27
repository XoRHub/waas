#!/bin/sh
# Self-test of audit-orphans.sh against a stub kubectl (never a cluster):
# --clean must delete what the listings prove orphaned, and nothing at all
# once a listing it relies on failed. Run by `make test-scripts`.
set -eu

script="$(cd "$(dirname "$0")" && pwd)/audit-orphans.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# The stub logs every call, fails the ones matching KUBECTL_FAIL and
# answers the script's listings: one workspace waas/alive, one managed PVC
# of the workspace named by KUBECTL_PVC_WS, one DeleteWhenEmpty namespace
# holding KUBECTL_CONTENT that no workspace targets. KUBECTL_BACK is what
# the re-check of a workspace just before a delete finds (empty: still gone).
cat > "$tmp/kubectl" <<'EOF'
#!/bin/sh
echo "$*" >> "$KUBECTL_LOG"
if [ -n "$KUBECTL_FAIL" ]; then
    case "$*" in *"$KUBECTL_FAIL"*) echo "stub: forbidden" >&2; exit 1 ;; esac
fi
case "$*" in
    "get workspaces"*targetNamespace*) ;;
    "get workspaces -n "*) printf '%s' "$KUBECTL_BACK" ;;
    "get workspaces"*) printf 'waas/alive\n' ;;
    api-resources*) echo persistentvolumeclaims ;;
    "get persistentvolumeclaims"*) printf 'waas-alice\t%s-home\t%s\twaas\n' "$KUBECTL_PVC_WS" "$KUBECTL_PVC_WS" ;;
    "get namespaces"*) printf 'waas-alice\tDeleteWhenEmpty\n' ;;
    "get deploy,sts,pod,svc,pvc"*) printf '%s' "$KUBECTL_CONTENT" ;;
esac
EOF
chmod +x "$tmp/kubectl"

failed=0
# check <name> <pvc workspace> <namespace content> <failing call> <want exit: ok|fail> <want deletes>
#       [<workspace found by the re-check>] [<wanted on stderr>]
# A wanted stderr line reports a failed listing: "(none)", the empty
# retained list, must then not be printed.
check() {
    : > "$tmp/calls"
    if PATH="$tmp:$PATH" KUBECTL_LOG="$tmp/calls" KUBECTL_PVC_WS="$2" KUBECTL_CONTENT="$3" KUBECTL_FAIL="$4" KUBECTL_BACK="${7:-}" \
        sh "$script" --clean > "$tmp/out" 2> "$tmp/err"; then
        got=ok
    else
        got=fail
    fi
    deletes=$(grep '^delete ' "$tmp/calls" || true)
    said=ok
    if [ -n "${8:-}" ]; then
        grep -qF "$8" "$tmp/err" || said="stderr lacks '$8'"
        if [ "$4" = "get pvc" ] && grep -qF "(none)" "$tmp/out"; then
            said="a failed listing printed (none)"
        fi
    fi
    if [ "$got" = "$5" ] && [ "$deletes" = "$6" ] && [ "$said" = ok ]; then
        echo "ok   $1"
    else
        echo "FAIL $1: exit $got (want $5), deletes '$deletes' (want '$6'), output: $said"
        sed 's/^/     /' "$tmp/out" "$tmp/err"
        failed=1
    fi
}

live=persistentvolumeclaim/alive-home
check "nothing orphaned"        alive "$live" "" ok ""
check "orphaned object"         gone  "$live" "" ok "delete persistentvolumeclaims -n waas-alice gone-home --wait=false"
check "empty namespace"         alive ""      "" ok "delete namespace waas-alice --wait=false"
check "workspace listing fails" gone  ""      "get workspaces" fail ""
check "type listing fails"      gone  ""      "api-resources" fail ""
check "namespace listing fails" alive ""      "get namespaces" fail ""
check "content listing fails"   alive "$live" "get deploy,sts,pod,svc,pvc" fail ""
check "targeting listing fails" alive ""      "targetNamespace" fail ""
# Nothing listed for a type: nothing of that type to delete, and it is said.
check "one type fails to list"  gone  "$live" "get persistentvolumeclaims" ok "" "" "SKIPPED persistentvolumeclaims"
check "retained listing fails"  alive "$live" "get pvc" ok "" "" "SKIPPED persistentvolumeclaims"
# The workspace was created during the sweep: its objects are not orphans.
check "workspace is back"       gone  "$live" "" ok "" "workspace.waas.xorhub.io/gone"
check "re-check fails"          gone  "$live" "--ignore-not-found" fail ""

exit $failed
