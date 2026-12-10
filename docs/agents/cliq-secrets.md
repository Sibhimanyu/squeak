# Cliq secrets: where each one goes

Audited 2026-12-08 (branch `cliq/audit-module`). Read this before adding a log line, an error text, a route or a file
anywhere near Cliq. No tables, on purpose: each secret is a short paragraph.

## The rules the code follows

- One redaction rule for logs: `src/utils/log-redact.ts`. The logger (`src/utils/logger.ts`) applies it to the message
  and to every metadata value, so an interpolated secret in a log message is caught too (it used to be metadata only).
- The rule has two halves. Shapes are redacted always: `zapikey=`, the `SQUEAK_CLIQ_*` keys with their value, the
  `x-squeak-cliq`, `x-squeak-mac-key`, `x-squeak-sig` headers, `?auth=`, `?token=`, `?ticket=`, `?nonce=`, `Bearer`
  tokens, Telegram bot tokens, Zoho tokens. Exact values are redacted wherever they turn up: `registerSecret(value)`
  remembers a value, and every log line replaces it with `[REDACTED]`.
- Values are registered where they are born or loaded: `loadSqueakConfig` (relay id, relay secret, the Cliq key, the
  webhook URL and its `zapikey`, owner id, owner email), `writeCliqRelay` (a freshly made secret and key) and
  `CliqHandlers.ensureHosted` (a freshly made per-Mac token).
- After the config is read, `loadSqueakConfig` deletes the six `SQUEAK_CLIQ_*` keys from `process.env`. Squeak's own
  Claude and Codex chats, and every command they run, inherit `process.env`; the secrets must not ride along. The session
  host's own `loadSqueakConfig()` call reads the `.env` file again, so nothing else changes.
- Setup text that holds a secret (the three handlers, the `cliq-relay` output) goes only to the token-gated control
  routes, to the owner's terminal for the CLI, or to `cliq-handlers.txt` (0600). Routes answer errors with a fixed
  sentence, never the thrown error (`src/fleet/control/channels.ts`).
- Control routes are token-gated and send no CORS header. `/state` is open on loopback by design and carries two Cliq
  booleans (`oneWay`, `twoWay`) and nothing else.

## Each secret

SQUEAK_CLIQ_RELAY_SECRET signs what the bot's handlers post. It lives in `.env` (0600) and in the handler text. It reaches
the daemon's config and the inbox verifier (`inbox.ts`), which logs fixed wording only ("bad signature dropped").
Redacted by: registered value, and the `SQUEAK_CLIQ_RELAY_SECRET=` shape. Proven by `src/cliq/secret-logs.test.ts` (inbox,
logger, writeCliqRelay), `src/squeak/config.test.ts` (dropped from `process.env`) and `src/squeak/app-wiring.test.ts` (not in
`/state`, nothing on unauthenticated routes).

SQUEAK_CLIQ_KEY is this Mac's write-only key for the relay's Cliq route, sent as `x-squeak-cliq` from the Deluge handlers
and as the token in `POST /account/macs/cliq-token`. Redacted by: registered value, the `x-squeak-cliq` shape. The
registration call logs a status number or "(network)" only. Proven by the "hosted key registration" test in
`secret-logs.test.ts` and the relay test of `failureLine` (below).

SQUEAK_CLIQ_WEBHOOK_URL holds the bot's `zapikey`. It reaches `CliqWebhook` (`client.ts`), whose errors are logged
through `logCliqFailure` and `logger.warn`. Redacted by: the `zapikey=` shape (always), the registered URL and the
registered key. Validation errors name the variable, never the URL. Proven by the "logger" tests in `secret-logs.test.ts`.

The generated handler texts hold the relay secret and, on hosted Macs, the key. They are made by `cliqHandlerBlocks` and
`writeCliqRelay`, written to `cliq-handlers.txt` at 0600, and returned by the token-gated `/control/cliq/handlers` and
`/control/cliq/mirror`. Never logged: the secret in them is registered. Proven by the writeCliqRelay tests in
`secret-logs.test.ts` (mode 0600, and a log of the whole text shows no secret) and the wire test in `app-wiring.test.ts`.

Connect tickets and nonces (`cliq-links.js`, `connect.ts`) are 24 random bytes, kept 5 minutes, single use, held in the
relay's store. The Mac never logs them. The relay's catch-all log line (`failureLine` in `retry.js`) names the route
without its query, hides long path segments, and (since relay 1.10.1) masks long id-like runs and `key=value` pairs in the
error message, because a store error can echo the row key a nonce is stored under. Proven by `cloud/catalyst-relay/test/retry.test.ts`.

CSRF tokens exist only in the relay's Connect page flow (`cliq-connect-page.js`); the relay logs no body, header or cookie.

Catalyst account tokens and the per-Mac relay key (`x-squeak-mac-key`) are sent as headers by the Mac. They are redacted
by shape and, for the key, because the handlers' register call never logs a header or a body. The relay's `log` calls
(`handler.js`) carry fixed sentences, the route and the clipped error.

The owner's Cliq id and email, and linked members' Cliq ids and emails. The owner's two are registered, so a log line that
names them is redacted. Members' ids reach the daemon inside relay records and the link lookups; the code logs only the
record kind ("from another user ignored"), never the id (`channel.ts`, `connect.ts`, `cliq-mirror.ts`). `/state` has no
Cliq identities. Proven by the canary (below), which scans every log line of every test in `src/cliq` and `src/mirror`.

## Places a secret could have gone

Logger output at every level: covered above. `/state` and unauthenticated routes: the wire test. Thrown error text: the
config and webhook errors name the variable, not the value; control routes answer fixed text. Crash and diagnostic
bundles: the Mac's "Copy diagnostics" and the Heresay setup report carry the daemon log tail and run it through
`DiagnosticsRedactor` (URLs, emails, any 24+ character token, `secret=` pairs); the daemon log is already redacted at
write. Files: `.env`, `cliq-handlers.txt`, `cliq-state.json` and the mirror state are written 0600 (tests above).
The relay's logs: `retry.test.ts`. The Mac app's logs: it prints nothing from a Cliq file, and Cliq `AppLog` lines are
fixed wording (`src/cliq/mac-logs.test.ts` reads the Swift sources). Analytics: none touches Cliq.

## The leaks found and fixed

1. The logger redacted metadata but not the message. A secret interpolated into a message went to the log in clear.
   Fixed in `logger.ts`; test in `secret-logs.test.ts`.
2. The logger knew the Telegram token and `zapikey` only. It now also redacts the other Cliq secrets by shape and by value.
3. `.env` was loaded into `process.env` and inherited by Squeak's own agents and every command they ran, so any chat could
   read the relay secret and the Cliq key (and the webhook, which can post as the bot). The config now drops them after
   reading. Test in `config.test.ts`.
4. The relay's failure line echoed up to 120 characters of an error message, which could include a stored row key such
   as a Connect nonce. It now masks them. Test in `retry.test.ts`. Relay version 1.10.1.

Not changed on purpose: the `squeakd cliq-relay` command prints the key and handler paths to the owner's terminal; that is
its job and it is not a log.

## The canary

`src/test-support/log-canary.ts`, installed from `vitest-setup.ts`, keeps everything `console.*` writes while a test
under `src/cliq/` or `src/mirror/` runs and fails that test if a known stand-in (`CANARY`) or an unredacted secret shape
shows up. `secret-logs.test.ts` proves the canary bites. New Cliq tests get the protection with no code. A test that
needs a stand-in secret uses the `CANARY` values.

## When you add something

A new secret: `registerSecret` it where it is loaded, add its key to `CLIQ_SECRET_ENV_KEYS` if it is a `.env` value, and
add a path to `secret-logs.test.ts`. A new log line: wording only, ids and URLs never. A new route that returns secret text:
token-gated, no CORS, fixed error sentences.
