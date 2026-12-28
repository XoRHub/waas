#!/bin/sh
# Prints a git tree id for the given paths as they are on disk: staged,
# unstaged and untracked files alike, ignored ones left out. Two calls
# around a command tell whether it changed anything there, whatever was
# already uncommitted. Built in a throwaway index: the real one and the
# working tree are never touched. Used by `make generate-check`.
set -eu

index=$(mktemp)
trap 'rm -f "$index"' EXIT
# git refuses an empty file as an index; it creates a missing one.
rm -f "$index"
GIT_INDEX_FILE="$index" git add -A -- "$@"
GIT_INDEX_FILE="$index" git write-tree
