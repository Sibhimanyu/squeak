# 04. Route tables: each route declares its method, path, access and body once

Theme 4. Decided 2026-11-30.

## Problem

Five if-ladders carry the HTTP and command surfaces: `fleet/hook-ingress.ts` (2,569 lines, 40 `split("?")[0] ===`
branches, a 280-line `IngressControl` interface), `native/server.ts` `route()` (1,090 lines, 119 path checks), relay
`handler.js` (2,315 lines, auth as an `if` ladder at `:1895`-`:2095`, two headers can carry a Mac key),
`remote/remote-bridge.ts` (6,463 lines, `handleCommand` dispatch) and `NativeHostClient.swift` (1,464 lines, 74 methods).
Token gating, body caps, JSON parsing and error shapes are repeated per branch.

## Design

- One tiny router (`src/shared/router.ts`): `route(method, pattern, { auth: "token" | "none" | "member" | "owner",
body?: schema }, handler)`; auth, body cap, parse and `HttpError` mapping written once.
- Daemon: `HookIngress` keeps hook + `/state`; control routes register per area (`control/voice.ts`, `power.ts`,
  `accounts.ts`, ...). `NativeServer` keeps start, stop, auth, SSE, MCP; routes per area file (sessions, ducks,
  projects and streams, Room and Tasks, canvases and artifacts, settings).
- `/state` assembled by a `StateAssembler` from named providers with the etag cache (replaces the 8-argument
  `serializeState`); carries 01's status fields.
- Relay: `authenticate(req)` once (one Mac-key header), routes per family (`account`, `invites`, `people`, `devices`,
  `pond-store`, `blobs`, `avatar`, `zoho`, `quota`), calling 02's `pond-access`.
- Phone bridge: one gate (signature, expiry, nonce, size) plus a registry of per-kind handlers; nonces persisted for the
  10-minute window (`NonceLedger`); the phone view builder is a pure `buildPhoneView(snapshot) → PhoneView`.
- Mac: `NativeHostClient` split by route family behind one `Routes` table.

## Tests

A route-coverage test per server listing every method, path and access level (token gating checked by iterating the
table, not by hand). Handler tests without HTTP. Phone gate: replayed nonce refused across a restart.

## Depends on

After 01 (fields) and 02 (`pond-access`), or alongside with the fields added later. Pure moves except the nonce ledger.

## Decisions (2026-11-30)

- `/state` is assembled from named providers (chats, ponds, machine, usage, voice); each owning module adds its own part.
- The Mac's host client is one hand-written route list per family with fixture tests; no Swift code generation.
