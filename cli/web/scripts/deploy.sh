#!/usr/bin/env bash
# Operator-only: build the CLI web app with the production config and deploy it to its Catalyst Slate app (same steps as
# docs/web-app-v2.md "Deploy to Slate"). Refuses to run unless the tree is clean and contains origin/cli/squeak-cli
# (cli/cloud/deploy-guard.sh), so an older checkout never overwrites a newer deploy.
#   SQUEAK_SLATE_APP  the Slate app name (default squeak-cli)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
. "$ROOT/cli/cloud/deploy-guard.sh"
(cd "$ROOT" && deploy_guard) || exit 1

APP="${SQUEAK_SLATE_APP:-squeak-cli}"
PROJECT_ID="${SQUEAK_CATALYST_PROJECT_ID:-$(node -p "require('$ROOT/cli/cloud/target.json').projectId")}"
command -v catalyst >/dev/null || { echo "catalyst CLI not found (npm i -g zcatalyst-cli)"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
(cd "$ROOT" && SQUEAK_CLI_WEB_ENV=production node cli/web/scripts/build.mjs "$TMP/app")
mkdir -p "$TMP/app/.catalyst"
cp "$ROOT/webapp/slate-config.toml" "$TMP/app/.catalyst/slate-config.toml"
(cd "$TMP" && catalyst init -p "$PROJECT_ID" -ni >/dev/null)
(cd "$TMP" && echo default | catalyst slate:link --name "$APP" --framework static --source app --default)
(cd "$TMP" && catalyst deploy slate "$APP" -m "CLI web $(git -C "$ROOT" rev-parse --short HEAD)")
