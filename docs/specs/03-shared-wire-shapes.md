# 03. Shared wire shapes: one definition per shape, contract-tested

Theme 3. Decided 2026-11-30.

## Problem

The web's `room-format.ts` and `duck-format.ts` are comment-linked twins of the readers in `src/flotilla`; they have
drifted (web `TaskState` has `dropped`, iPhone's has not). `InviteState` is declared three times, `denied`/`declined`
name one state, sealing is written three times. On the relay, `FEED_KINDS` (`feed.js:28`) and `POND_KINDS`
(`client-gate.js:13`) are the same list with up to six partial copies; the Pond id regex is in three places, email in
three regexes and three `normEmail`s, `INVITE_TTL_MS` in two files, `USER_ID` disagrees with the tables. The web's
`relay/fake.ts` is a second relay with no contract test.

## Design

- `src/shared/pond-documents.ts` (Node-free): readers and writers for every cloud document the Host Mac writes and the
  web reads (thread, thread events, Room posts, Tasks, Duck docs, members, meta). The web imports it; its twins go.
- `src/shared/pond-wire.ts`: `Role`, `InviteState` (one name per state), `TaskState`, `ThreadState`, ids and email
  normalising. The relay imports the same constants through a generated `kinds.json` + `ids.js` (it is plain JS).
- Relay `kinds` module derives feed, Pond, write-scope and relay-owned sets from `kinds.json`; `relay-keys` names every
  relay-owned partition key.
- One sealing implementation in `src/shared` used by daemon and web.
- The fake relay moves to `webapp/test/` and runs the same scenario suite as the live relay (contract test).

## Tests

Round trip: daemon writes each document, web reader reads it back equal. Relay: kinds derived from one table; id and
email regex table tests. Contract suite green against fake and live relay.

## Depends on

Independent; do before 05's `FlotillaService` split so the split moves shared shapes once.
