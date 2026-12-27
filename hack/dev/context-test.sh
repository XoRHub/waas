#!/bin/sh
# Self-test of the Makefile's dev-* targets: every kubectl and helm call
# that reaches a cluster names the k3d dev context, so a dev target can
# never land on whatever cluster the current context points at. Reads
# `make -n` only: nothing is executed. Run by `make test-scripts`.
set -eu

cd "$(dirname "$0")/../.."
# Passed explicitly: the test must not depend on the Makefile's default,
# nor on a CLUSTER_NAME inherited from an outer make.
cluster="waas-dev"
context="k3d-$cluster"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# The chain covers every dev-* recipe that talks to a cluster.
make --no-print-directory -n CLUSTER_NAME="$cluster" dev-bootstrap dev-reload-all dev-status dev-logs C=operator > "$tmp/dev"
# Recipe comments are echoed too: only command lines count.
sed 's/^[[:space:]]*//' "$tmp/dev" > "$tmp/lines"
grep -e '^kubectl ' -e '^helm ' "$tmp/lines" > "$tmp/all" || true
# `helm repo` only touches the local helm config.
grep -v '^helm repo ' "$tmp/all" > "$tmp/calls" || true

failed=0
[ -s "$tmp/calls" ] || { echo "FAIL no kubectl/helm call found in the dev targets: the test reads nothing"; failed=1; }
if grep -v -E -e "^kubectl --context $context " -e "^helm --kube-context $context " "$tmp/calls" > "$tmp/unpinned"; then
    echo "FAIL dev target calls that follow the current context:"
    sed 's/^/     /' "$tmp/unpinned"
    failed=1
fi

# crds-apply alone stays usable on a real cluster: the current context.
make --no-print-directory -n CLUSTER_NAME="$cluster" crds-apply > "$tmp/crds"
if ! grep -q '^kubectl apply ' "$tmp/crds"; then
    echo "FAIL crds-apply alone must use the current context, got:"
    sed 's/^/     /' "$tmp/crds"
    failed=1
fi

[ "$failed" -eq 0 ] && echo "ok   dev targets pinned to $context"
exit $failed
