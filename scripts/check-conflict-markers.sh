#!/bin/bash
# Fails when a text file holds a merge-conflict marker (`<<<<<<< ` or `>>>>>>> ` at line start).
# `=======` is not matched on purpose: it is also a markdown setext heading underline.
#
# Two modes:
#   check-conflict-markers.sh            scans every tracked file (used by `npm run ci`)
#   check-conflict-markers.sh --staged   scans only the staged added/copied/modified files, from the index
#
# As a git pre-commit hook, install it as a symlink; no wrapper is needed because the script switches to --staged
# by itself when it is run under the name `pre-commit`:
#   ln -sf ../../scripts/check-conflict-markers.sh "$(git rev-parse --git-path hooks)/pre-commit"
# (run from the repo root; use an absolute target if you install into a shared hooks directory).
#
# Exit codes: 0 clean (including nothing staged to check), 1 marker found, 2 git grep itself failed.
cd "$(git rev-parse --show-toplevel)" || exit 1

PATTERN='^(<<<<<<< |>>>>>>> )'
MESSAGE="check-conflict-markers: merge-conflict markers found above; resolve them before committing."

mode="${1:-}"
[ "$(basename "$0")" = "pre-commit" ] && mode="--staged"

# Runs git grep and maps its exit code: 0 = match (fail the check), 1 = no match (clean), anything else = error.
scan() {
  git grep "$@"
  case $? in
    0) echo "$MESSAGE" >&2; exit 1 ;;
    1) return 0 ;;
    *) echo "check-conflict-markers: git grep failed" >&2; exit 2 ;;
  esac
}

if [ "$mode" = "--staged" ]; then
  # NUL-separated names read into an array, so spaces and newlines in names survive; bash 3.2 has no mapfile.
  # `:(literal)` stops names like `[x].txt` being read as globs.
  paths=()
  while IFS= read -r -d '' f; do
    [ "$f" = "package-lock.json" ] && continue
    paths+=(":(literal)$f")
  done < <(git diff --cached --name-only --diff-filter=ACM -z)
  [ "${#paths[@]}" -eq 0 ] && exit 0
  scan --cached -nIE "$PATTERN" -- "${paths[@]}"
else
  scan -nIE "$PATTERN" -- . ':(exclude)package-lock.json'
fi
