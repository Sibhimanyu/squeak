#!/usr/bin/env bash
# Operator-only: copy the relay's modules into functions/squeak_upkeep/relay (git-ignored) so the cron function deploys with the
# same code the relay runs, nothing duplicated in git. Run before `catalyst deploy --only functions:squeak_upkeep`.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
FN="$HERE/../functions/squeak_relay"
OUT="$HERE/../functions/squeak_upkeep/relay"
rm -rf "$OUT"; mkdir -p "$OUT"
for f in "$FN"/*.js "$FN"/kinds.json "$FN"/kind-tags.json "$FN"/people-schema.json; do cp "$f" "$OUT/$(basename "$f")"; done
echo "staged $OUT"
