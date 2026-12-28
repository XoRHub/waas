#!/bin/sh
# Self-test of worktree-tree.sh, the snapshot behind `make generate-check`,
# in a throwaway repository. Run by `make test-scripts`.
set -eu

script="$(cd "$(dirname "$0")" && pwd)/worktree-tree.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Run from a git hook, these would point the throwaway repository's
# commands at the real one.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
cd "$tmp"
git init -q .
mkdir gen other
echo a > gen/tracked
echo ignored > .gitignore
git add .
git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q -m init

failed=0
check() { # check <label> <same|differs> <before> <after>
    if [ "$2" = same ] && [ "$3" != "$4" ]; then echo "FAIL $1: tree changed"; failed=1; fi
    if [ "$2" = differs ] && [ "$3" = "$4" ]; then echo "FAIL $1: tree unchanged"; failed=1; fi
}

base=$(sh "$script" gen)
check "repeated call" same "$base" "$(sh "$script" gen)"

echo b > gen/tracked
edited=$(sh "$script" gen)
check "uncommitted edit" differs "$base" "$edited"
check "uncommitted edit, nothing regenerated" same "$edited" "$(sh "$script" gen)"

echo new > gen/untracked
check "new untracked file" differs "$edited" "$(sh "$script" gen)"

with_new=$(sh "$script" gen)
echo x > gen/ignored
echo x > other/file
check "ignored file and other paths" same "$with_new" "$(sh "$script" gen)"

git diff --cached --quiet || { echo "FAIL the real index was touched"; failed=1; }

[ "$failed" -eq 0 ] && echo "ok   worktree-tree.sh sees edits and new files"
exit $failed
