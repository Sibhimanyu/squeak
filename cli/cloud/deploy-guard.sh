#!/usr/bin/env bash
# Sourced by every CLI deploy (cli/cloud/deploy.sh, cli/web/scripts/deploy.sh): refuses to deploy a tree that is not exactly
# what origin/cli/squeak-cli has or builds on, so an older checkout can never overwrite a newer deploy.
#   - the working tree must be clean (what is deployed is what is committed);
#   - HEAD must contain origin/cli/squeak-cli (equal to it, or ahead of it).
# SQUEAK_DEPLOY_BRANCH names another branch (default origin/cli/squeak-cli); SQUEAK_DEPLOY_NO_FETCH=1 skips the fetch (tests).
deploy_guard() {
  local branch="${SQUEAK_DEPLOY_BRANCH:-origin/cli/squeak-cli}"
  local dirty
  dirty="$(git status --porcelain --untracked-files=no 2>/dev/null || true)"
  if [ -n "$dirty" ]; then
    echo "Refusing to deploy: the working tree has uncommitted changes. Commit them first." >&2
    return 1
  fi
  if [ "${SQUEAK_DEPLOY_NO_FETCH:-}" != "1" ]; then
    git fetch -q origin 2>/dev/null || { echo "Refusing to deploy: could not fetch origin to compare." >&2; return 1; }
  fi
  if ! git rev-parse --verify -q "$branch" >/dev/null; then
    echo "Refusing to deploy: $branch does not exist here." >&2
    return 1
  fi
  if ! git merge-base --is-ancestor "$branch" HEAD; then
    echo "Refusing to deploy: this tree does not contain $branch ($(git rev-parse --short "$branch")). Rebase onto it first." >&2
    return 1
  fi
}
