#!/usr/bin/env bash
# Operator-only: deploy the Squeak CLI backend to Catalyst project "squeak-cli", Development environment, in one run:
#   - AppSail service  squeak-cli-api   (cli/cloud/appsail: the API server, ONE instance)
#   - function         squeak_cli       (cli/cloud/functions/squeak_cli: only the hosted-login routes /approve and /account/handoff)
# See cli/docs/adr/0003-catalyst-usage.md. It never touches squeak_relay, the app's AppSail or the project's web client. Copies the two
# sources to a temp dir, fills their env, deploys, checks /health, cleans up.
#
#   SQUEAK_CLI_KEY        default: the key kept in <support dir>/cli-cloud.json. The first deploy of this design ROTATES it (the old one was
#                         exposed once): a new key is generated there (never printed) and every signed-in CLI/browser signs in again.
#                         SQUEAK_CLI_ROTATE_KEY=1 rotates again.
#   SQUEAK_MAIL_FROM      optional; the verified Catalyst Mail sender for invite emails (default: SQUEAK_MAIL_FROM in <support dir>/.env;
#                         unset = no invite email)
#   SQUEAK_CLI_WEB_ORIGIN the CLI web app's origin (the handoff return, and CORS if the API answers it); default: target.json
#   SQUEAK_CLI_PUBLIC_URL the login function's public URL, in the sign-in link (default: target.json publicUrl)
#   SQUEAK_CLI_LOGOUT_URL the hosted login's logout (https://<auth_domain>/accounts/p/<ZAID>/logout, from /__catalyst/sdk/init.js); default: target.json logoutUrl
#   SQUEAK_CLI_API_URL    the AppSail service's public URL (default: target.json apiUrl)
#   SQUEAK_CATALYST_PROJECT_ID  default: projectId in target.json
# Console steps this needs first: see "Before the first deploy" in cli/docs/adr/0003-catalyst-usage.md.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
. "$SRC/deploy-guard.sh"
(cd "$SRC" && deploy_guard) || exit 1
SUPPORT="${SQUEAK_SUPPORT_DIR:-$HOME/Library/Application Support/squeak}"
TARGET="$SRC/target.json"
PROJECT_ID="${SQUEAK_CATALYST_PROJECT_ID:-$(node -p "require('$TARGET').projectId")}"
PUBLIC_URL="${SQUEAK_CLI_PUBLIC_URL:-$(node -p "require('$TARGET').publicUrl")}"
API_URL="${SQUEAK_CLI_API_URL:-$(node -p "require('$TARGET').apiUrl")}"
API_NAME="$(node -p "require('$TARGET').apiName || 'squeak-cli-api'")"
WEB_ORIGIN="${SQUEAK_CLI_WEB_ORIGIN:-$(node -p "require('$TARGET').webOrigin")}"
LOGOUT_URL="${SQUEAK_CLI_LOGOUT_URL:-$(node -p "require('$TARGET').logoutUrl || ''")}"
export SQUEAK_CLI_LOGOUT_URL="$LOGOUT_URL"
export SQUEAK_CLI_PUBLIC_URL="$PUBLIC_URL" SQUEAK_CLI_API_URL="$API_URL" SQUEAK_CLI_WEB_ORIGIN="$WEB_ORIGIN"

command -v catalyst >/dev/null || { echo "catalyst CLI not found (npm i -g zcatalyst-cli)"; exit 1; }
catalyst whoami >/dev/null 2>&1 || { echo "Not signed in: run 'catalyst login'"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/functions" "$TMP/appsail"
tar -C "$SRC/functions" --exclude=node_modules -cf - . | tar -C "$TMP/functions" -xf -
tar -C "$SRC/appsail" --exclude=node_modules -cf - . | tar -C "$TMP/appsail" -xf -
# One source for the signed calls between the two: the function's copy is overwritten from the API's.
cp "$SRC/appsail/internal-auth.js" "$TMP/functions/squeak_cli/internal-auth.js"
cp "$SRC/catalyst.json" "$TMP/catalyst.json"
chmod 700 "$TMP"

if [ -f "$SUPPORT/catalyst-relay/.catalystrc" ] && grep -q "\"id\": \"$PROJECT_ID\"" "$SUPPORT/catalyst-relay/.catalystrc"; then
  cp "$SUPPORT/catalyst-relay/.catalystrc" "$TMP/.catalystrc"
else
  (cd "$TMP" && catalyst init -p "$PROJECT_ID" -ni >/dev/null)
fi

# Link the AppSail service (writes its entry in catalyst.json), then fill app-config.json: the single source of truth for its
# env on every deploy (Console-set values are replaced).
(cd "$TMP" && catalyst appsail:add --name "$API_NAME" --source "$TMP/appsail" --stack node22 --build ./ -ni)

SUPPORT="$SUPPORT" TMP="$TMP" API_NAME="$API_NAME" node -e '
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const keyFile = path.join(process.env.SUPPORT, "cli-cloud.json");
let saved = {};
try { saved = JSON.parse(fs.readFileSync(keyFile, "utf8")); } catch {}
const EPOCH = "adr-0003";
let key = process.env.SQUEAK_CLI_KEY;
if (!key && saved.cliKey && saved.epoch === EPOCH && process.env.SQUEAK_CLI_ROTATE_KEY !== "1") key = saved.cliKey;
if (!key) {
  key = crypto.randomBytes(48).toString("base64url");
  fs.mkdirSync(process.env.SUPPORT, { recursive: true });
  fs.writeFileSync(keyFile, JSON.stringify({ cliKey: key, epoch: EPOCH }, null, 2) + "\n", { mode: 0o600 });
  console.error("Rotated SQUEAK_CLI_KEY and kept the new one in " + keyFile + " (never printed). Everyone signs in again.");
}
if (key.length < 43) { console.error("SQUEAK_CLI_KEY must be at least 43 characters"); process.exit(1); }
let mailFrom = process.env.SQUEAK_MAIL_FROM;
if (!mailFrom) {
  try {
    const line = fs.readFileSync(path.join(process.env.SUPPORT, ".env"), "utf8").split(/\r?\n/)
      .find((l) => /^\s*SQUEAK_MAIL_FROM\s*=/.test(l));
    mailFrom = line && line.slice(line.indexOf("=") + 1).trim().replace(/^(["\x27])(.*)\1$/, "$2");
  } catch {}
}
if (!mailFrom) console.error("Note: no SQUEAK_MAIL_FROM in env or .env; invite emails stay off.");

// AppSail: app-config.json
const appCfgPath = path.join(process.env.TMP, "appsail", "app-config.json");
const appCfg = {
  command: "node server.js",
  build_path: "./",
  stack: "node22",
  memory: 256,
  env_variables: {
    SQUEAK_CLI_KEY: key,
    SQUEAK_CLI_WEB_ORIGIN: process.env.SQUEAK_CLI_WEB_ORIGIN,
    SQUEAK_CLI_SIGNIN_URL: process.env.SQUEAK_CLI_PUBLIC_URL,
    SQUEAK_CLI_API_URL: process.env.SQUEAK_CLI_API_URL,
    ...(mailFrom ? { SQUEAK_MAIL_FROM: mailFrom } : {}),
  },
  catalyst_auth: false,
};
fs.writeFileSync(appCfgPath, JSON.stringify(appCfg, null, 2) + "\n", { mode: 0o600 });

// Function: catalyst-config.json
const fnCfgPath = path.join(process.env.TMP, "functions", "squeak_cli", "catalyst-config.json");
const fnCfg = JSON.parse(fs.readFileSync(fnCfgPath, "utf8"));
Object.assign(fnCfg.deployment.env_variables, {
  SQUEAK_CLI_KEY: key,
  SQUEAK_CLI_WEB_ORIGIN: process.env.SQUEAK_CLI_WEB_ORIGIN,
  SQUEAK_CLI_API_URL: process.env.SQUEAK_CLI_API_URL,
  SQUEAK_CLI_PUBLIC_URL: process.env.SQUEAK_CLI_PUBLIC_URL,
  SQUEAK_CLI_LOGOUT_URL: process.env.SQUEAK_CLI_LOGOUT_URL,
});
fs.writeFileSync(fnCfgPath, JSON.stringify(fnCfg, null, 2) + "\n", { mode: 0o600 });
'

for dir in "$TMP/appsail" "$TMP/functions/squeak_cli"; do
  (cd "$dir" && if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi) >/dev/null
done

(cd "$TMP" && catalyst deploy --only "functions:squeak_cli,appsail:$API_NAME" -ni)
echo "Deployed $API_NAME (AppSail) and squeak_cli (login function) to project $PROJECT_ID, Development."

echo "Checking $API_URL/health ..."
code="$(curl -s -o /tmp/squeak-cli-health.json -w '%{http_code}' --max-time 30 "$API_URL/health" || true)"
cat /tmp/squeak-cli-health.json 2>/dev/null || true; echo
case "$code" in
  200) echo "API is up and the squeak_docs table answers." ;;
  503) echo "API is up but storage is not ready (store_missing = create the squeak_docs NoSQL table, Development, keys pk/doc strings)." ;;
  *) echo "Got HTTP $code from $API_URL/health. If the AppSail URL differs from target.json, run: node cli/cloud/set-target.mjs <projectId> <loginFunctionUrl> <real AppSail URL>" ;;
esac
