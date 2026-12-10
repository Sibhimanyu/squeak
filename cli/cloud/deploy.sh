#!/usr/bin/env bash
# Operator-only: deploy the Squeak CLI backend (function squeak_cli) to Catalyst project "squeak", Development environment.
# Functions only: it never touches squeak_relay, AppSail or the project's web client. Copies cli/cloud to a temp dir, fills the
# function's env, deploys, cleans up.
#
#   SQUEAK_CLI_KEY        default: the key kept in <support dir>/cli-cloud.json; generated there on the first deploy (never printed)
#   SQUEAK_MAIL_FROM      optional; the verified Catalyst Mail sender for invite emails (default: SQUEAK_MAIL_FROM in <support dir>/.env;
#                         unset = no invite email)
#   SQUEAK_CLI_WEB_ORIGIN the CLI web app's origin (CORS and the handoff return); default from the function's catalyst-config.json
#   SQUEAK_CLI_PUBLIC_URL the function's public URL, so the approve link never depends on a Host header (default: target.json)
#   SQUEAK_CATALYST_PROJECT_ID  default: projectId in target.json
# The CLI backend lives in its own Catalyst project ("squeak-cli"), not the app's "squeak".
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
SUPPORT="${SQUEAK_SUPPORT_DIR:-$HOME/Library/Application Support/squeak}"
# One place for the target: cli/cloud/target.json (set-target.mjs rewrites it with the CLI and web base URLs).
TARGET="$SRC/target.json"
PROJECT_ID="${SQUEAK_CATALYST_PROJECT_ID:-$(node -p "require('$TARGET').projectId")}"
PUBLIC_URL="${SQUEAK_CLI_PUBLIC_URL:-$(node -p "require('$TARGET').publicUrl")}"
WEB_ORIGIN="${SQUEAK_CLI_WEB_ORIGIN:-$(node -p "require('$TARGET').webOrigin")}"
export SQUEAK_CLI_PUBLIC_URL="$PUBLIC_URL" SQUEAK_CLI_WEB_ORIGIN="$WEB_ORIGIN"

command -v catalyst >/dev/null || { echo "catalyst CLI not found (npm i -g zcatalyst-cli)"; exit 1; }
catalyst whoami >/dev/null 2>&1 || { echo "Not signed in: run 'catalyst login'"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
tar -C "$SRC" --exclude=node_modules --exclude=test --exclude=deploy.sh --exclude=set-target.mjs --exclude=target.json -cf - . | tar -C "$TMP" -xf -
chmod 700 "$TMP"

if [ -f "$SUPPORT/catalyst-relay/.catalystrc" ] && grep -q "\"id\": \"$PROJECT_ID\"" "$SUPPORT/catalyst-relay/.catalystrc"; then
  cp "$SUPPORT/catalyst-relay/.catalystrc" "$TMP/.catalystrc"
else
  (cd "$TMP" && catalyst init -p "$PROJECT_ID" -ni >/dev/null)
fi

FN="$TMP/functions/squeak_cli"
SUPPORT="$SUPPORT" FN="$FN" node -e '
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const p = path.join(process.env.FN, "catalyst-config.json");
const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
const keyFile = path.join(process.env.SUPPORT, "cli-cloud.json");
let key = process.env.SQUEAK_CLI_KEY;
if (!key) {
  try { key = JSON.parse(fs.readFileSync(keyFile, "utf8")).cliKey; } catch {}
}
if (!key) {
  key = crypto.randomBytes(48).toString("base64url");
  fs.mkdirSync(process.env.SUPPORT, { recursive: true });
  fs.writeFileSync(keyFile, JSON.stringify({ cliKey: key }, null, 2) + "\n", { mode: 0o600 });
  console.error("Generated SQUEAK_CLI_KEY and kept it in " + keyFile + " (never printed).");
}
if (key.length < 43) { console.error("SQUEAK_CLI_KEY must be at least 43 characters"); process.exit(1); }
const e = cfg.deployment.env_variables;
e.SQUEAK_CLI_KEY = key;
if (process.env.SQUEAK_CLI_WEB_ORIGIN) e.SQUEAK_CLI_WEB_ORIGIN = process.env.SQUEAK_CLI_WEB_ORIGIN;
if (process.env.SQUEAK_CLI_PUBLIC_URL) e.SQUEAK_CLI_PUBLIC_URL = process.env.SQUEAK_CLI_PUBLIC_URL;
let mailFrom = process.env.SQUEAK_MAIL_FROM;
if (!mailFrom) {
  try {
    const line = fs.readFileSync(path.join(process.env.SUPPORT, ".env"), "utf8").split(/\r?\n/)
      .find((l) => /^\s*SQUEAK_MAIL_FROM\s*=/.test(l));
    mailFrom = line && line.slice(line.indexOf("=") + 1).trim().replace(/^(["\x27])(.*)\1$/, "$2");
  } catch {}
}
if (mailFrom) e.SQUEAK_MAIL_FROM = mailFrom;
else console.error("Note: no SQUEAK_MAIL_FROM in env or .env; invite emails stay off.");
fs.writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
'

(cd "$FN" && if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi) >/dev/null
(cd "$TMP" && catalyst deploy --only functions:squeak_cli -ni)
echo "Deployed squeak_cli to project $PROJECT_ID, Development."
