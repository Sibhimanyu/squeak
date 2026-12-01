# Phase 2 briefs: Foundations (01, 02, 13, 03, 07, 06, 21.6)

Prepared 2026-11-30 by the phase-2 planner while phase 1 is built. Every slice was checked against master `db5f042a`
(four code surveys; counts re-run by grep). The slice lines live in `PLAN.md` (phase 2); each slice is a sub-issue of #148
with `blocked by` edges matching `after:`. This file is what a builder agent reads: goal, files with lines, the failing test
to write first, done-when and risks. Line numbers are from `db5f042a`; phase 1 moves some of them, so search by symbol.

Rules for every builder (from `AGENTS.md`): one slice per worktree; write the failing test first, beside the code; shape
changes regenerate fixtures and run both suites (`docs/agents/phone-channel.md`); `npm run ci` and, for Mac work,
`macos/scripts/test.sh` green; never `npm run build` in the live checkout, never `squeak start`; relay slices deploy relay
first, then web, then the Mac release; `native.db` migrations back up first under their own `host_migrations` key.

## What changed from the plan

- 53 slices became 94. Splits separate an additive step (can land early) from the visible one, or cut a slice that was more
  than one agent-day or mixed daemon, Mac and relay: 01.2, 01.3, 01.5, 01.6, 01.7 (five, by view folder), 01.9, 01.10, 02.2,
  02.3, 02.6, 02.8, 02.9, 13.1, 13.2 (three), 13.4, 13.7, 13.8, 21.6 (three), 03.2 (three), 03.5, 07.4 (three), 07.9, 06.1
  (three), 06.3 (three), 06.4, 06.6 (three), 06.7, 06.9 (four). A split keeps its id with a letter; the first letter keeps the
  original issue; an `after:` in later phases that names the bare id means the whole family.
- Counts corrected: `service.ts` has 67 role comparisons (42 Host Mac gates, 25 permission checks), not 59; `PondCan(role:)`
  is 22 sites in 14 files, not 12; role-comparing Mac files are 7 Core plus 2 views; relay membership logic is about 14
  functions, not 8, behind 19 real `deps.people` guards (65 uses); git wrappers are about 18, not 10; voice JSON stores are
  11, not 9; the "13 Mac voice atomic-write blocks" do not exist (they were the TS ones), so 07.3 now covers the remaining TS
  writers; "older daemon" fallbacks are 175 lines in Core (208 with views).
- Pointers corrected: `src/flotilla/standing.ts` already exists (the (left) marks), so standing is `pond-standing.ts`; Pond
  fields live on `GET /ponds` and `GET /native/ponds/<id>` (`service.ts`, `mount.ts`), not `/state`/`hook-ingress.ts`; web
  files are `webapp/src/views/*.tsx` and `webapp/src/pond/{can,derive}.ts`; phone status logic is in `remote-bridge.ts`, not
  `native-phone.ts`; the Mac notification call site is `Broker/Broker.swift:357`; `ROOM_READ_KINDS` is in the webapp;
  Terminal replier, Cowork and liveness belong to `addons/claude-external` and `codex-external`, not `addons/conductor`.
- Already half built: a partial single status rule (`fleet/needs-you.ts`, `fleet/status-rollup.ts`, `/state.pondStatus`)
  that 01.1 promotes; pending starts (`pendingStarts`, `holdStart`, Mac `approveStart`) that 13.2 generalises instead of
  building a second request stack; durable `rposts` that make 13.3 small; replay defences (nonce ledger, `m-<id>` posts,
  relay 409) that leave 21.6 only the new-id retry and the Owner-side start.
- Likely root cause of the owner's "stuck Duckling" report: `system/task_progress` rows never advance a Duckling's
  `lastSeenAt` (`ducklings.ts` `feedTask` handles three other subtypes only). 01.10a fixes it with a replay test.

## Planner calls (for the owner's veto)

1. Telegram and Cliq push only approvals, questions and plans (spec 01); today `PUSH_KINDS` also pushes stalls, loops and
   finished-unreviewed (01.3a).
2. Stalled after 3 minutes with no event, but 10 minutes while a tool call is open, so a long silent test run does not read
   as stuck (01.10a).
3. `plan` is its own Needs-you reason on the Mac and web; the phone wire keeps sending it as `question` (01.3b).
4. "Pin to top" removes the chat pin only; stream pins (the P shortcut) stay (01.7b).
5. `members-approval` is retired by read-time normalising in `readPolicy`, not a `host_migrations` step (the policy lives in
   the signed Pond meta, not `native.db`), and only after Ask the Owner ships on Mac and web (13.1b), or Members lose today's
   ask-and-approve flow.
6. Typed asks extend `post_to_room` `kind: needs` and `RoomAsk` with format and urgency instead of adding a new tool;
   a runtime `AskUserQuestion` maps to choices with urgency now (13.7a).
7. 03.4 shares the sealing layout and `signedText`; the daemon keeps synchronous Node crypto (moving it to WebCrypto would
   make `service.ts` async across the board).
8. 07.6 keeps the two hold maxima (call 11 min, memo 10 min) as named values: no number people hear changes.
9. 21.6: the relay cannot see keys inside sealed documents; 21.6c covers unsealed creating routes only.
10. `api-wait.ts` stays (it drives the live retry state); `SQUEAK_CLEAN_START` is deleted (06.9c).
11. 06.5 stops at Ponds and the invite path; the phone channel and Cliq keep Realtime Database and `/firebase/*` control
    routes are left alone.
12. 06.7a removes QR and code pairing for old iPhones (the six-digit code for web approvals stays).
13. 06.6 assumes the app-embedded daemon is never older than the app; the builder checks `DaemonInstaller` first.

## Phase-1 files in flight (do not land phase-2 edits on them before the named phase-1 slice merges)

`src/native/chat-starter.ts`, `planner.ts`, `decider.ts` (22.2, 22.4, 22.7, 22.8); `src/flotilla/service.ts` and
`mount.ts` (22.3, 22.2); `src/native/agent-tools.ts` (07.8, 22.4, 22.8); `src/native/room.ts` (22.4); `src/native/server.ts`
(22.2, 22.6, 23.4, 12.1); `src/native/host.ts` and `compact.ts` (12.1); `src/native/ducklings.ts` (23.8); Mac `AppModel.swift`,
`NewPages.swift`, `Ponds/PondLogic.swift`, `PondDashboard.swift` (22.5, 22.6); `SessionDetailView.swift` (12.2, 23.6, 23.7,
23.8); `ClaudeActivity.swift`/Duckling progress (23.6, 23.8); `NativeHostClient.swift` (12.2); `webapp/src/pond` (23.3).
These edges are in each slice's `after:`.

## Lands before the phase-1 release (behaviour-neutral)

These change nothing people see and may merge to master as soon as their `after:` slices have merged, including phase-1
ones where listed. They ride the phase-1 Mac release harmlessly. Start with the ones that wait on no phase-1 slice:
01.1 (#183), 02.1 (#194), 02.7 (#200), 02.8a (#201), 02.8b (#422), 02.9a (#202), 03.1 (#213), 03.3 (#215), 03.4 (#216), 03.5a (#217), 03.5b (#434), 07.1 (#218), 07.2 (#219), 07.4a (#221), 07.4c (#436), 07.6 (#223), 06.8 (#233), 06.3a (#228), 06.9a (#234), 06.9b (#438), 06.9c (#439).
Then, once the named phase-1 slices merge: 01.2a (#184) (phase 1: 12.1, 22.6), 01.2b (#408) (phase 1: 12.1, 22.6), 01.4 (#186) (phase 1: 12.1, 22.6), 01.5a (#187) (phase 1: 12.1, 22.6), 01.5b (#411) (phase 1: 12.1, 22.6, 12.2), 01.6a (#188) (phase 1: 12.1, 22.6), 01.9a (#191) (phase 1: 12.1, 22.6, 22.3), 02.2a (#195) (phase 1: 22.3), 02.2b (#419) (phase 1: 22.3), 02.3a (#196) (phase 1: 22.3), 02.4 (#197) (phase 1: 22.3, 22.2), 02.5 (#198) (phase 1: 22.3), 13.1a (#204) (phase 1: 22.3), 21.6a (#212) (phase 1: 22.3), 03.2a (#214) (phase 1: 22.3), 03.2b (#432) (phase 1: 22.3), 03.2c (#433) (phase 1: 22.3), 07.3 (#220) (phase 1: 12.1), 07.4b (#435) (phase 1: 12.1, 22.6, 07.8), 07.7 (#224) (phase 1: 22.8).

## Lanes (3 to 4 parallel planners)

Each lane runs about four builders at a time; within a lane, slices that share a file run in the order below.

### Lane A, chat status

Spec 01 and 07.5. Owns `src/shared/chat-status.ts`, `src/native/{host,server,placement,workspaces,ducklings,claude-runner}.ts`, `src/fleet/{attention,radar,runtime,pond-status}.ts`, `src/remote/remote-bridge.ts` (01.3b), Mac `AppModel*`, Policy and the view sweep, `webapp/src/pond/derive.ts` (01.9b).

Order: 01.1 (#183) → 01.2a (#184) → 01.2b (#408) → 01.2c (#409) → 01.3a (#185) → 01.3b (#410) → 01.4 (#186) → 01.5a (#187) → 01.5b (#411) → 01.6a (#188) → 01.6b (#412) → 01.7a (#189) → 01.7b (#413) → 01.7c (#414) → 01.7d (#415) → 01.7e (#416) → 01.8 (#190) → 01.9a (#191) → 01.9b (#417) → 01.10a (#192) → 01.10b (#418) → 01.11 (#193) → 07.5 (#222).

### Lane B, standing, Ask the Owner, idempotency

Specs 02, 13 and 21.6. Owns `src/flotilla/{service,mount,pond-standing,permissions,types}.ts`, `src/shared/pond-policy.ts`, `src/utils/quota.ts`, the relay membership code (`pond-access.js`, `handler.js` people routes), Mac `Ponds/*` and the web Pond views. The longest lane: if it needs a second planner, give 13.x to one and 02.x plus 21.6 to the other.

Order: 02.7 (#200) → 02.1 (#194) → 02.2a (#195) → 02.2b (#419) → 02.3a (#196) → 02.3b (#420) → 02.4 (#197) → 02.5 (#198) → 02.6a (#199) → 02.6b (#421) → 02.9a (#202) → 02.8a (#201) → 02.8b (#422) → 02.9b (#423) → 02.10 (#203) → 13.1a (#204) → 21.6a (#212) → 21.6b (#430) → 13.2a (#205) → 13.2b (#424) → 13.2c (#425) → 13.3 (#206) → 13.4a (#207) → 13.4b (#426) → 13.5 (#208) → 13.6 (#209) → 13.1b (#427) → 13.7a (#210) → 13.7b (#428) → 13.8a (#211) → 13.8b (#429) → 21.6c (#431).

### Lane C, wire shapes and shared pieces

Specs 03 and 07 (not 07.5). Owns `src/shared/{pond-wire,pond-documents,box-layout}.ts`, relay `kinds.js`, `relay-keys.js`, `kinds.json`, `src/utils/{json-file,git}.ts`, `src/voice/*` stores, `src/native/{words,limits}.ts`, the fake relay and the contract suite.

Order: 07.4a (#221) → 03.1 (#213) → 03.3 (#215) → 07.9a (#225) → 03.2a (#214) → 03.2b (#432) → 03.2c (#433) → 03.4 (#216) → 03.5a (#217) → 03.5b (#434) → 07.1 (#218) → 07.2 (#219) → 07.3 (#220) → 07.4b (#435) → 07.4c (#436) → 07.6 (#223) → 07.7 (#224) → 07.9b (#437).

### Lane D, residue

Spec 06. Owns the `conductor*` renames, add-on moves (`addons/*`, `src/addons-guard.test.ts`), Mac Core renames and fallbacks, QR pairing removal, voice gateway renames and the one-shot migration deletions. Its Mac slices run late, after lane A's sweep.

Order: 06.8 (#233) → 06.3a (#228) → 06.9a (#234) → 06.9b (#438) → 06.9c (#439) → 06.5 (#230) → 06.9d (#440) → 06.1a (#226) → 06.1b (#441) → 06.1c (#442) → 06.2 (#227) → 06.3b (#443) → 06.3c (#444) → 06.4a (#229) → 06.4b (#445) → 06.6a (#231) → 06.6b (#446) → 06.6c (#447) → 06.7a (#232) → 06.7b (#448).

### Shared hot files (lock order across lanes)

- `src/flotilla/service.ts`: 22.3 (phase 1) → 02.5, 13.1a, 21.6a → 02.2a → 02.2b → 01.9a → 02.3a → 06.5 → 21.6b → 02.3b, 02.4 →
  13.2a → 13.2b → 13.2c, 13.3, 13.6 → 06.9d → 13.1b.
- Relay `handler.js`: 02.9a → 03.3 → 02.8a → 02.8b → 06.9c → 02.9b → 21.6c → 06.7b. One relay deploy per landed relay slice.
- `src/native/room.ts`: 22.4 (phase 1) → 01.2c → 07.5 → 13.2c → 13.7a (06.9a/b only delete two calls).
- `src/native/agent-tools.ts`: 07.8, 22.4 (phase 1) → 07.4b (one wrapper) → 07.5 → 07.9a → 07.9b → 13.7a.
- `src/native/host.ts`: 12.1 (phase 1) → 01.2a → 01.2b → 01.4 → 01.5a → 01.5b → 01.10a → 01.10b.
- `src/native/server.ts`: 22.6 (phase 1) → 01.2a → 01.4 → 01.5b → 01.10b; 07.5 touches one line.
- Mac `AppModel.swift`: 22.5 (phase 1) → 01.6b → 01.7a → 01.5b → 01.8 → 13.4b → 06.6c.
- Mac `SessionDetailView.swift`: 12.2, 23.6, 23.7, 23.8 (phase 1) → 01.7e → 01.11.
- `src/remote/remote-bridge.ts`: 01.3b → 06.1c → 06.7a (07.3 touches two writers).
- `webapp/src/pond`: 02.7 → 21.6a → 01.9b → 03.2c → 13.5 → 13.8b (13.1a and 13.1b touch `can.ts`).
- `kinds.json`: 03.1 → 06.7b (then 19.1, 26.2 in later phases).
- `native.db` migrations: 06.9a → 06.9b → 21.6b (then 08.1 and the rest); never two untested migrations in one release.

## Briefs

### 01.1 (#183), lane A, M, early

- Goal: `ChatStatus` in `src/shared/chat-status.ts`, promoted from `src/fleet/needs-you.ts` (`needsYouReason`, `failureCounts`) and `src/fleet/status-rollup.ts` (`rollupStatus`), which become re-exports: `classify` (adds the `plan` reason and the 24 h `recent` flag), `rollup`, `isBusyStatus`, and `transition(prev, next)` for notices (not inside `classify`, which stays stateless); one table test each.
- Files: `src/shared/chat-status.ts` (new), `src/fleet/needs-you.ts`, `src/fleet/status-rollup.ts`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `src/shared/chat-status.test.ts`: `classify({status:"awaiting_plan"}, ctx).needsYou.reason === "plan"`; then `rollup` precedence needs-you > working > error > idle (copy the cases from `status-rollup.test.ts`); `transition(working, awaiting_approval)` yields one notice, the same state twice none.
- Done when: `src/fleet/needs-you.ts` and `status-rollup.ts` are re-exports and their 13 importing test files compile unchanged; `src/shared/shared.test.ts` portability guard passes (no Node imports). Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `plan` must not reach the phone wire or Swift decoders yet (01.3b and 01.6a handle it). Take a native status string as input so callers do not map to `FleetState` first.

### 01.2a (#184), lane A, S, early after phase-1 merge

- Goal: One busy/waiting predicate from `chat-status`: replace the four copies (`host.ts:250-251` `NEEDS`/`BUSY`, `placement.ts:586`, `workspaces.ts:71` `BUSY_STATUSES`, the `server.ts:~567-576` directory mapping and `flotilla/directory.ts:233`); guards keep their meaning.
- Files: `src/native/host.ts`, `src/native/placement.ts`, `src/native/workspaces.ts`, `src/native/server.ts`, `src/flotilla/directory.ts`.
- After: 01.1 (#183), 12.1 (#164), 22.6 (#160). Gates: flag no, migration no, mock no.
- First failing test: `src/shared/chat-status.test.ts`: a source scan that no `src/native/*.ts` declares a `new Set(["working", "stopping"` literal.
- Done when: Every `BUSY.has`/`NEEDS.has` in `host.ts` (~37) reads `isBusyStatus`/`isWaitingStatus`; `placement.ts:464`, `workspaces.ts:613`, the server directory mapping and `flotilla/directory.ts` use the same predicates. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Most `host.ts` uses are control flow (is a turn running), not user-facing status: keep the predicate's meaning, `stopping` stays busy.

### 01.2b (#408), lane A, M, early after phase-1 merge

- Goal: Host row projection (`host.ts` `withBackground`, ~745-780) calls `classify` and sends a `status` object beside the old `needsYou`/`busy` fields (additive).
- Files: `src/native/host.ts`.
- After: 01.2a (#184). Gates: flag no, migration no, mock no.
- First failing test: `src/native/host.test.ts`: a row with only a Duckling running has `status.working === true`; a row on `awaiting_plan` has `status.needsYou.reason === "plan"`.
- Done when: `/native/sessions` rows carry `status`; old `needsYou`/`busy`/`helpersWorking` unchanged. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Duckling-only working must match `fleet/ducklings.ts` `DucklingOnlyTracker` and the `native/duckling-only-*` fixtures.

### 01.2c (#409), lane A, M, phase-2 release

- Goal: Room uses `classify`: `threadState` (`room.ts:1514`), `activityOf` (`:1236`), `duckView` (`:1180-1230`); `awaiting_plan` reads `plan`, unseen failures read as failed.
- Files: `src/native/room.ts`.
- After: 01.2b (#408), 22.4 (#158). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room.test.ts`: a Duck on `awaiting_plan` has `needsYouReason: "plan"`; an unseen error 2 h old reads `error`, 25 h old reads idle.
- Done when: `threadState`, `activityOf`, `duckView` call `classify`; `room-roster.test.ts` and `room-voice.test.ts` updated to the new reasons. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `room.ts` is a single-lane file: start only after 22.4 merged; Room voice lines change wording for plan waits.

### 01.3a (#185), lane A, M, phase-2 release

- Goal: Fleet consumers use `chat-status`: `fleet/types.ts:54` `needsYou()`, `attention.ts:99` `classifyAttentions` (errors honour the 24 h window), `radar.ts`, `duck-mood.ts`, `voice/chat-brief.ts`, `squeak/app.ts:1100`; `PUSH_KINDS` (`attention.ts:36`) narrows to approvals, questions and plans so Telegram and Cliq push only those.
- Files: `src/fleet/types.ts`, `src/fleet/attention.ts`, `src/fleet/radar.ts`, `src/fleet/duck-mood.ts`, `src/voice/chat-brief.ts`, `src/squeak/app.ts`.
- After: 01.1 (#183). Gates: flag no, migration no, mock no.
- First failing test: `src/fleet/attention.test.ts`: `classifyAttentions` on an error updated 25 h ago has no `errored` item; `PUSH_KINDS` contains no stalled, looping or finished-unreviewed kind.
- Done when: `needsYou()` callers (`radar.ts:41,237,238`, `duck-mood.ts:41`) and `isStalled`/`isLooping` users read `chat-status`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Telegram and Cliq stop pushing stalls, loops and finished-unreviewed (spec says questions and approvals only): listed for the owner's veto.

### 01.3b (#410), lane A, M, phase-2 release

- Goal: Phone bridge uses `chat-status` (`remote-bridge.ts:2290`, `:5767`, `:2341`, `:2355`, `:6040`); failures and stalls count in the phone flag; `plan` is sent as `question` on the phone wire; phone fixtures regenerated, both suites run.
- Files: `src/remote/remote-bridge.ts`, phone fixtures.
- After: 01.3a (#185). Gates: flag no, migration no, mock no.
- First failing test: `src/remote/remote-bridge.test.ts`: a phone row for an unseen failure has `needsYou: true`; an `awaiting_plan` row's reason is `question`.
- Done when: Phone fixtures regenerated and `(cd ios/SqueakCore && swift test)` green per `docs/agents/phone-channel.md`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `remote-bridge.ts` is 6k lines and also edited by 06.1c and 06.7a; keep edits to the listed lines.

### 01.4 (#186), lane A, M, early after phase-1 merge

- Goal: `/state` and `/native/sessions` carry `status` on each row and the rollup on each Stream, Duck and Pond, plus the 24 h `recent` flag (additive; old fields kept).
- Files: `src/fleet/runtime.ts`, `src/fleet/pond-status.ts`, `src/native/server.ts`, `src/native/host.ts`, `src/shared/shapes.ts`.
- After: 01.2b (#408). Gates: flag no, migration no, mock no.
- First failing test: `src/native/server.test.ts`: `GET /native/sessions` row has `status.working` while only a Duckling runs; `/state` row whose last activity is 25 h old has `recent === false`; each Pond in `/state.pondStatus` and each Stream and Duck has a rollup.
- Done when: Additive fields only; Mac decoders tolerate them (custom `init(from:)`); payload size measured on a 200-chat fixture and noted in the PR. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `/state` is polled often: keep rollups cheap. Clock is the daemon's only.

### 01.5a (#187), lane A, M, early after phase-1 merge

- Goal: Daemon emits notices: `transition(prev, next)` produces one notice per needs-you transition, honouring the daemon's notify settings, published as `notices[]` on `/state`; nothing consumes them yet.
- Files: `src/shared/chat-status.ts`, `src/fleet/runtime.ts`, `src/fleet/fleet-monitor.ts`, `src/native/host.ts`.
- After: 01.4 (#186). Gates: flag no, migration no, mock no.
- First failing test: `src/shared/chat-status.test.ts`: `transition` honours notify settings (a disabled kind yields none); `src/fleet/runtime.test.ts`: `/state.notices` lists one notice after a working → approval change, ids stable across two polls.
- Done when: Notices are published but nothing consumes them; the Mac still detects its own until 01.8. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Must ship in the same release as 01.8 or people get two notifications.

### 01.5b (#411), lane A, S, early after phase-1 merge

- Goal: "Open on this Mac": the Mac tells the daemon which chat is in front (`POST /native/focus`), the daemon drops notices for it.
- Files: `src/native/server.ts`, `src/native/host.ts`, `NativeHostClient.swift`, `AppModel.swift`.
- After: 01.5a (#187), 12.2 (#165). Gates: flag no, migration no, mock no.
- First failing test: `src/native/server.test.ts`: after `POST /native/focus {sessionId}` a transition on that chat produces no notice; after focus moves away it does.
- Done when: Mac calls the route when the front chat changes (`NativeHostClient`), and on app deactivate sends none. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Token-gated like every control route, no CORS. A stale focus (Mac crashed) must expire after a minute.

### 01.6a (#188), lane A, S, early after phase-1 merge

- Goal: Mac Core `ChatStatus` struct decoded from rows (`HostSession`), fixtures written by the daemon tests (`Fixtures/native/status-*.json`); additive, nothing deleted.
- Files: `SqueakMacCore/Model/HostSession.swift`, `SqueakMacCore/Policy/ChatStatus.swift` (new), fixtures.
- After: 01.4 (#186). Gates: flag no, migration no, mock no.
- First failing test: New `macos/Tests/SqueakMacCoreTests/ChatStatusDecodeTests.swift`: decoding `Fixtures/native/status-awaiting-plan.json` gives `status.needsYou?.reason == .plan`.
- Done when: Fixtures are written by a daemon test (pattern of `scripts/make-pond-fixtures.ts`), so the two never drift; `macos/scripts/test.sh` green. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None beyond fixture generation; additive.

### 01.6b (#412), lane A, L, phase-2 release

- Goal: Core and app glue read `status`: delete `NeedsYou.reason`, `StatusRollup.of`, `StreamGlyphState.of`, `SessionOrdering`'s pin, `ClaudeActivity.resolve`, `HostStatusMerge`; keep `OptimisticWork` and `DucklingSurface`; flip `NeedsYouTests`, `LoopingNeedsYouTests`, `StreamGlyphTests`, `HostStatusMergeTests`; add the view source-scan test with an allowlist of today's files.
- Files: `SqueakMacCore/Policy/{NeedsYou,StatusRollup,StreamGlyphState,ChatMarks,SessionOrdering,ClaudeActivity}.swift`, `Adapters/HostStatusMerge.swift`, `AppModel+NeedsYou.swift`.
- After: 01.6a (#188), 23.6 (#176), 23.8 (#178). Gates: flag no, migration no, mock no.
- First failing test: Flip `NeedsYouTests` to decode the fixtures instead of deriving; `StreamGlyphTests` reads `status`; `HostStatusMergeTests` deleted; the new scan test lists today's view files in its allowlist.
- Done when: `NeedsYou.reason`, `StatusRollup.of`, `StreamGlyphState.of`, `HostStatusMerge`, `ClaudeActivity.resolve`, the pin parameter of `SessionOrdering` are gone; `OptimisticWork` still shows Send as working at once. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `ClaudeActivity.swift`/`DockDucklings.swift` are edited by 23.6 and 23.8 in phase 1: start only after both merged. Debug-build check on the owner's chats, no capture windows.

### 01.7a (#189), lane A, M, phase-2 release

- Goal: `AppModel*.swift` reads `status.working`/`status.needsYou` (attention count, blocked filters, finished/error window, `effectiveState`); its files leave the scan allowlist.
- Files: `AppModel.swift`, `AppModel+NeedsYou.swift`, `AppModel+Native.swift`, `AppModel+Home.swift`.
- After: 01.6b (#412), 22.5 (#159). Gates: flag no, migration no, mock no.
- First failing test: The scan test (01.6b) with `AppModel*.swift` removed from the allowlist fails, then passes.
- Done when: Attention count (`AppModel.swift:~1226`), blocked filters (`:1149`, `:1186`), the finished/error window (`:2252`) and `effectiveState` read `status`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `AppModel.swift` (2,700 lines) is the most contended Mac file: hold other Mac work while it runs; start after 22.5.

### 01.7b (#413), lane A, M, phase-2 release

- Goal: Sidebar and navigation views read `status`; chat Pin to top removed (`SessionOrdering.pinned`); stream pins stay.
- Files: `WorkbenchSidebar.swift`, `WorkbenchCentre.swift`, `WorkbenchInspectorTabs.swift`, `ConversationSidebar.swift`, `WorkspaceViews.swift`, `HomePage.swift`, `CommandPaletteView.swift`, `StreamStateMark.swift`, `MenuBarIcon.swift`.
- After: 01.7a (#189). Gates: flag no, migration no, mock no.
- First failing test: Scan test with the sidebar files removed from the allowlist; `SessionOrdering` has no `pinned` parameter (compile).
- Done when: Sidebar and navigation draw from `status`; chat pin gone; stream pin (`ShortcutRegistry` P) kept. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Runs in parallel with 01.7c and 01.7d only because files do not overlap; check before starting.

### 01.7c (#414), lane A, M, phase-2 release

- Goal: Popup and quick surfaces read `status`.
- Files: `PopupHome.swift`, `PopupSession.swift`, `PopupScaffold.swift`, `QuickComposer.swift`, `QuickContext.swift`, `ChatHistoryPopover.swift`, `HistoryViews.swift`, `ThreadPanel.swift`.
- After: 01.7a (#189). Gates: flag no, migration no, mock no.
- First failing test: Scan test with the popup and quick files removed from the allowlist.
- Done when: Popup and Quick surfaces read `status`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `QuickComposer`/`QuickContext` also change in 06.4b later; keep edits to status reads.

### 01.7d (#415), lane A, M, phase-2 release

- Goal: Ponds, Room and WorkPane views read `status`.
- Files: `Ponds/PondHome.swift`, `Ponds/PondDashboard.swift`, `PondsModel.swift`, `PondStateViews.swift`, `Room/RoomTaskViews.swift`, `Room/RoomInspector.swift`, `Room/RoomHeader.swift`, `DuckAvatarRowView.swift`, `WorkPane/*`.
- After: 01.7a (#189). Gates: flag no, migration no, mock no.
- First failing test: Scan test with the Ponds, Room and WorkPane files removed from the allowlist.
- Done when: Pond, Room and WorkPane views read `status`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Room views are a strict single lane (14.3 and 16.x touch them); 02.6b and 13.4a wait for this.

### 01.7e (#416), lane A, M, phase-2 release

- Goal: `SessionDetailView` and the composer and cards read `status`; the scan allowlist is empty.
- Files: `SessionDetailView.swift`, `ChatComposerBox.swift`, `NativeCardsView.swift`, `NeedsYouCards.swift`, `QueueStack.swift`, `MessageViews.swift`.
- After: 01.7a (#189), 23.8 (#178). Gates: flag no, migration no, mock no.
- First failing test: Scan test allowlist is empty; it fails on any `.state == .working` style comparison in `SqueakMac/**`.
- Done when: `SessionDetailView` (8 `liveState == .working`), composer and cards read `status`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `SessionDetailView.swift` order: 12.2, 23.6, 23.7, 23.8, 01.7e, 01.11. Regex allowlist by pattern and type (setup and voice enums are not chat status).

### 01.8 (#190), lane A, M, phase-2 release

- Goal: Mac shows daemon notices and deletes `NotificationPolicy.detect` (call site `Broker/Broker.swift:357`); quiet when the daemon is down; ships in the same release as 01.5a.
- Files: `Broker/Broker.swift`, `Policy/NotificationPolicy.swift`, `AppModel.swift`.
- After: 01.5b (#411), 01.6a (#188), 01.7a (#189). Gates: flag no, migration no, mock no.
- First failing test: New `macos/Tests/SqueakMacCoreTests/BrokerNoticeTests.swift`: a daemon notice list yields exactly one `NotificationEvent`; a poll with the daemon down yields none.
- Done when: `NotificationPolicy.detect` deleted; `NotificationContext`/`NotificationText` reused for the text and reply actions. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Version skew (new Mac, old launchd daemon during an update) must fall back to quiet, not to the old detector.

### 01.9a (#191), lane A, S, early after phase-1 merge

- Goal: Owner's Mac writes `status` (reason, text, since) into each Duck document (additive, sealed).
- Files: `src/flotilla/service.ts` (~3485-3500), `src/shared/shapes.ts`.
- After: 01.4 (#186), 22.3 (#157). Gates: flag no, migration no, mock no.
- First failing test: `src/flotilla/flotilla.e2e.test.ts`: the Owner's Duck document for a Duck waiting on approval carries `status.needsYou.reason === "approval"`.
- Done when: Additive sealed field; older web ignores it. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `service.ts` lane: after 22.3; keep the edit to the Duck document writer.

### 02.7 (#200), lane B, S, early

- Goal: Web passes the real member id and the Pond's policy to `canOf`: `pond/derive.ts:41` `needsYouOf`, `views/People.tsx:113`, `views/parts.tsx:99`, `views/Pond.tsx:432`; strings that already exist on the Mac only.
- Files: `webapp/src/pond/derive.ts`, `webapp/src/state/ponds-store.ts`, `webapp/src/views/{People,parts,Pond}.tsx`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `webapp/test/policy.test.tsx`: `needsYouOf(pond, data, selfId)` for a Member overridden `reachDucks: "direct"` includes the Duck question; with an empty id it does not.
- Done when: `People.tsx:113` passes the Pond's real policy; `ponds-store.ts` gets `selfId` from the session. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Web ships separately (Slate); this is a small visible fix, safe before the phase-1 release.

### 01.9b (#417), lane A, S, phase-2 release

- Goal: Web `needsYouOf` (`webapp/src/pond/derive.ts:40`) reads the Duck document's `status` with the same reasons; Viewers still see none.
- Files: `webapp/src/pond/derive.ts`, `webapp/src/state/ponds-store.ts`.
- After: 01.9a (#191), 02.7 (#200). Gates: flag no, migration no, mock no.
- First failing test: `webapp/test/policy.test.tsx`: a Duck doc with `status.needsYou.reason === "failed"` yields a Needs-you item for the Owner, none for a Viewer.
- Done when: Web Needs you shows approvals, plans, loops, stalls and failures with the Mac's reason words. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Viewers and Members must not see Owner-only approvals: filter through `canOf`.

### 01.10a (#192), lane A, M, phase-2 release

- Goal: Stall clock: `system/task_progress` advances a Duckling's `lastSeenAt` (`ducklings.ts:373` `feedTask`, `claude-runner.ts`), the Duck's clock is `activity().lastAt` (`claude-runner.ts:547`); `stalled` after 3 min with no event (10 min while a tool call is open); the 10/5 min constants in `attention.ts:61` go for native chats.
- Files: `src/shared/chat-status.ts`, `src/native/ducklings.ts`, `src/native/claude-runner.ts`, `src/native/host.ts`, `src/fleet/attention.ts`.
- After: 01.2b (#408), 23.8 (#178). Gates: flag no, migration no, mock no.
- First failing test: `src/shared/chat-status.test.ts` clock table: progress every 8 s for 4 min stays working; 181 s of silence is `stalled`; an open tool call stays working until 10 min. `src/native/ducklings.test.ts`: a `system/task_progress` row (fixture `duckling-model-recorded.json:90`) advances `lastSeenAt`.
- Done when: The owner's report case (30 progress steps in 4 min) reads working in a replay of the recorded fixture. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Reuse the `lastSeenAt` field 23.6 shows (no second clock). Long silent tools: the 10 min open-tool rule is a planner call for veto.

### 01.10b (#418), lane A, S, phase-2 release

- Goal: "Keep waiting": `POST /native/sessions/<id>/keep-waiting` resets the stall clock (in memory).
- Files: `src/native/server.ts`, `src/native/host.ts`.
- After: 01.10a (#192), 01.4 (#186). Gates: flag no, migration no, mock no.
- First failing test: `src/native/server.test.ts`: after `POST /native/sessions/<id>/keep-waiting` a stalled chat reads working until 3 more silent minutes pass.
- Done when: Route is token-gated; snooze lives in memory. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None.

### 01.11 (#193), lane A, S, phase-2 release

- Goal: Mac strip "No progress for 3 min · Stop / Keep waiting", also for a Duckling-only stall (`SessionDetailView.swift:684` hides it today), counted as "Stopped responding" in Needs you; presenter in Core.
- Files: `SessionDetailView.swift`, `ChatExtrasViews.swift`, `NativeHostClient.swift`, `SqueakMacCore/Policy/StallStrip.swift` (new).
- After: 01.7e (#416), 01.10b (#418). Gates: flag no, migration no, mock no.
- First failing test: New `StallStripTests.swift`: `StallStrip.text(since: 190 s ago) == "No progress for 3 min"` with actions Stop and Keep waiting; a Duckling-only stall still yields the strip.
- Done when: Strip shows under the chat (also when Ducklings are present), Keep waiting calls 01.10b, Needs you counts it as "Stopped responding". Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Must not double up with 23.6's amber "last update" on the Duckling row: the row stays, the strip is the one action.

### 07.4a (#221), lane C, M, early

- Goal: One injected `Git` in `src/utils/git.ts` (`run(cwd, args, {timeout})` returning `{ok, stdout, stderr, code}`); adopt in `placement.ts:125-132` (its `Git` type becomes an alias), `git-actions.ts:212`, `git-pond.ts:26` through adapters that keep each caller's old return.
- Files: `src/utils/git.ts` (new), `src/native/placement.ts`, `src/native/git-actions.ts`, `src/native/git-pond.ts`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: New `src/utils/git.test.ts` with an injected runner: `run(cwd, ["status"], {timeout: 1})` resolves `{ok:false, code:"ETIMEDOUT"}`; `placement.test.ts` fakes still typecheck.
- Done when: Three named files adopt it through adapters with the old return values. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Do not change any caller's null-versus-throw contract.

### 07.5 (#222), lane A, M, phase-2 release

- Goal: One `pondOf(session)`: dedupe `projectOfSession` (`placement.ts:146`, `room.ts:272`), `projectIdOf` (`room.ts:1505`), `agent-tools.ts:871` and the raw `getProjectByRoot(s.cwd)` calls first (same answers), then match by `realpath` folder in a second commit; never by name.
- Files: `src/native/placement.ts`, `src/native/room.ts`, `src/native/agent-tools.ts`, `src/native/host.ts`, `src/native/git-actions.ts`, `src/native/server.ts`, `src/native/workspaces.ts`.
- After: 01.2c (#409), 07.4a (#221). Gates: flag no, migration no, mock no.
- First failing test: New `src/native/pond-of.test.ts`: a project at `/tmp/p`, a session with `cwd: "/tmp/link/"` (symlink to `/tmp/p`): `pondOf(store, s)?.id` is the project id; the `room.ts` and `placement.ts` callers agree.
- Done when: Commit 1: one `pondOf` with today's answers (16 direct calls, 11 via `agent-tools.ts:871`, 9 raw `getProjectByRoot(s.cwd)`); commit 2: `realpath` at project registration and in `pondOf` (cached; missing folder falls back to the string). Duplicate rows resolve oldest first. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Commit 2 is visible (a chat behind a symlink joins its Pond). The phone's `matchPond` (`remote-bridge.ts:2371`) stays out.

### 02.1 (#194), lane B, M, early

- Goal: `standingOf(pond, actor)` and `can(action)` over `decide` in `src/flotilla/pond-standing.ts` (`standing.ts` is taken by the (left) marks); `hostMac` checked against `startsOnThisMac` (`service.ts:1041`); matrix test; unknown role is Viewer; ADR 0006 updated (`decide` lives in `src/shared/pond-policy.ts`).
- Files: `src/flotilla/pond-standing.ts` (new), `src/shared/pond-policy.ts`, `docs/adr/0006-pond-policy.md`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: New `src/flotilla/pond-standing.test.ts`: a Member on the default policy gets the `START_FROM_ROOM` sentence for `start-duck`; role `"admin"` behaves as Viewer for every action in `CAN_ACTIONS`; reuse the tables in `permissions.test.ts:201`.
- Done when: Matrix (Host Mac x role x policy x override x action) green; nothing wired yet; ADR 0006 says `decide` lives in `src/shared/pond-policy.ts`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `hostMac` is not role alone: a local Pond and an Owner's second device; match `startsOnThisMac` (`service.ts:1041`) exactly.

### 02.2a (#195), lane B, M, early after phase-1 merge

- Goal: The 42 `pond.role === "owner"` Host Mac gates in `FlotillaService` read `standing.hostMac`; source scan of `service.ts`.
- Files: `src/flotilla/service.ts`.
- After: 02.1 (#194), 22.3 (#157). Gates: flag no, migration no, mock no.
- First failing test: `pond-standing.test.ts`: `hostMac` equals the old `pond.role === "owner"` gate on owner, owner-local, member, viewer and joined-device fixtures; a scan that `service.ts` has no `.role === "owner"` left.
- Done when: The 42 host gates read `standing.hostMac`; `service.test.ts`, `flotilla.e2e.test.ts` green. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Special cases hide in these lines (`|| memberOfDevice(...)`, `pond.local`, `:1458`, `:3635`): do not flatten them.

### 02.2b (#419), lane B, L, early after phase-1 merge

- Goal: The 25 permission-bearing role checks (`applyMemberAct :4735`, `receiveStart :4802`, `takeStart :4834`, `startsView :4919`, `verifyCommand :5067-5086`) and `actorOf`/`memberActor`/`allow`/`allowLive` (:1053-1095) go through standing.
- Files: `src/flotilla/service.ts`, `src/flotilla/pond-standing.ts`.
- After: 02.2a (#195). Gates: flag no, migration no, mock no.
- First failing test: `flotilla.e2e.test.ts`: a Member overridden to `startDucks: members` starts a Duck directly; a Viewer's `start` command is refused with the Viewer sentence (both through standing).
- Done when: No role comparison left in `service.ts` except inside `pond-standing.ts`; `actorOf`, `memberActor`, `allow`, `allowLive` collapsed. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: 13.2 rewrites `receiveStart`/`takeStart` next: land this first. L: if it runs long, stop at the start path and hand the rest back.

### 02.3a (#196), lane B, S, early after phase-1 merge

- Goal: Remove the `caps` flags: `permissions.ts` `Caps`/`capsOf`, `native-phone.ts:587-598` reads `me.can`, `room-sync.ts:50,72,86` port, `PondView.me.caps` (`service.ts:469,531`); phone presence caps in `remote-bridge.ts` untouched.
- Files: `src/flotilla/permissions.ts`, `src/fleet/native-phone.ts`, `src/flotilla/room-sync.ts`, `src/flotilla/service.ts`.
- After: 02.2b (#419). Gates: flag no, migration no, mock no.
- First failing test: `src/fleet/native-phone.test.ts`: a Pond view with `me.can["message-duck"] === true` and no `me.caps` yields `canMessage: true`; `Caps`/`capsOf` no longer exported (compile).
- Done when: `caps.test.ts` rewritten or deleted; `room-sync.ts` port reads `can`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Check `grep -rn caps ios/` first: the iPhone is deferred but its decoders must still compile.

### 02.3b (#420), lane B, M, phase-2 release

- Goal: `mount.ts:106` `canStartHere`, the start queue (`applyMemberAct`, `receiveStart`) and `commandRefusal` (`service.ts:5037`) take `standing` and `ChatStarter.plan`; one start answer.
- Files: `src/flotilla/mount.ts`, `src/flotilla/service.ts`.
- After: 02.3a (#196), 22.4 (#158). Gates: flag no, migration no, mock no.
- First failing test: `src/flotilla/mount.test.ts`: `GET /ponds` `canStartHere` equals `ChatStarter.plan(...).where === "this-mac"` for each Pond kind fixture from 22.1.
- Done when: The four places that answered "may this person start here" call one function. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Needs 22.2's `plan` and 22.4's callers merged.

### 02.4 (#197), lane B, S, early after phase-1 merge

- Goal: `GET /ponds` and `GET /native/ponds/<id>` send `me.can`, `endOffer`, `statusLine`, `counts`, `canStartHere` as required fields (TS types lose `?`, snapshot path too); Swift stays lenient until 02.6a.
- Files: `src/flotilla/service.ts` (types ~420-550), `src/flotilla/mount.ts`.
- After: 02.2b (#419), 22.2 (#156). Gates: flag no, migration no, mock no.
- First failing test: `src/flotilla/mount.test.ts`: every `GET /ponds` row has a boolean `canStartHere`; `GET /native/ponds/<id>` has `me.can` for owner, member and viewer; a `satisfies PondView` with no optional fields.
- Done when: Snapshot path (`snapshotFile`, `service.ts:1441,1478`) also fills them. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Do not touch Swift here (02.6a does).

### 02.5 (#198), lane B, M, early after phase-1 merge

- Goal: `Quota(limit, windowMs, now).take(key, at?)` replacing `takeStartSlot` (`service.ts:4951`), `takeArtifactSlot` (`:4966`), `RoomSync.takeSlot` (`room-sync.ts:531`, keeps its `t <= at` rule), `deviceAdds` (`service.ts:629`); limits table in `docs/ponds.md`.
- Files: `src/utils/quota.ts` (new), `src/flotilla/service.ts`, `src/flotilla/room-sync.ts`, `docs/ponds.md`.
- After: 22.3 (#157). Gates: flag no, migration no, mock no.
- First failing test: New `src/utils/quota.test.ts`: limit 2/h, `take("a")` true, true, false; +1 h true; keys independent; `take(key, at)` with an earlier `at` does not count later entries (the `t <= at` rule at `room-sync.ts:529`).
- Done when: Four limiters replaced; `docs/ponds.md` has one table (starts 10, artifact fetches 30, Room posts 60, device adds) naming 07.8's Duck limits too. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `deviceAdds` has a 60 s window keyed per Pond, not per member; read `service.ts:2142-2160` before choosing the signature.

### 02.6a (#199), lane B, M, phase-2 release

- Goal: Mac Core: `PondCan` built only from daemon verdicts; delete `roleDefault` and `init(role:)` (8 Core sites), unknown role decodes as Viewer (`PondModels`), Core tests updated.
- Files: `SqueakMacCore/Ponds/{PondPolicy,PondAccess,PondEndOffer,PondPeople,PondStates,PondLogic,PondDashboardPlan,PondSharing,PondModels}.swift` + tests.
- After: 02.4 (#197), 22.6 (#160). Gates: flag no, migration no, mock no.
- First failing test: `PondPolicyTests.swift`: role `"admin"` decodes as `.viewer`; a `PondCan` built with no `can` refuses `.startDuck`.
- Done when: `roleDefault` and `PondCan(role:)` gone from Core; 9 test sites (`PondLogicTests:112-114`, `PondPolicyTests:77-78`, `PondPeopleTests:58`) updated; both runners green. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: 22.5 rewrites `PondLogic.swift` and `PondDashboard*`: start after 22.6.

### 02.6b (#421), lane B, M, phase-2 release

- Goal: Mac views take one `PondChrome`: the 8 view `PondCan(role:)` and 8 `?? .owner` sites, `PondHome:25`, `PondSheets:151`; source scan (no `PondCan(role`, no `?? .owner`).
- Files: `PondsModel.swift`, `PondStateViews.swift`, `PondThreadView.swift`, `PondHome.swift`, `PondDashboard.swift`, `PondSettingsView.swift`, `RoomInspector.swift`, `DuckSubheader.swift`, `PondSheets.swift`.
- After: 02.6a (#199), 01.7d (#415). Gates: flag no, migration no, mock no.
- First failing test: Swift source scan: no `PondCan(role` and no `?? .owner` in `macos/Sources`.
- Done when: Views receive one `PondChrome` (type exists, `PondChrome.swift:57`); unknown role draws as Viewer. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Overlaps 01.7d's files: start after it.

### 02.9a (#202), lane B, S, early

- Goal: People tables always on: drop `SQUEAK_PEOPLE_TABLES` (`index.js:243`, `live/app-config.json`) and the 19 `deps.people` guards in `handler.js`; tests always build people.
- Files: `squeak_relay/index.js`, `squeak_relay/handler.js`, `cloud/catalyst-relay/test/*`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `cloud/catalyst-relay/test/people-setup.test.ts`: `peopleFor` returns people with `SQUEAK_PEOPLE_TABLES` unset; a relay built without people is not constructible.
- Done when: Switch and 19 guards gone; `live/app-config.json` drops the key. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Live relay has it on already; deploy order relay-first is still the rule.

### 02.8a (#201), lane B, L, early

- Goal: Relay `pond-access.js` owns the leaving transitions (leave `:1310`, remove `:1427`/`ejectAccount :1265`, delete-pond `:1421`, revoke `:2156`, `revokeAccountIn`, `restoreAccount`, `peopleNote`), one idempotent order; `handler.js` calls it.
- Files: `squeak_relay/pond-access.js` (new), `squeak_relay/handler.js`.
- After: 02.9a (#202). Gates: flag no, migration no, mock no.
- First failing test: New `cloud/catalyst-relay/test/pond-access.test.ts`: `leave` twice leaves tables and the `acctponds` pointer as once; after remove + revoke, `revoked/<pond>` and the `devreqs` note exist exactly once; every leaving transition from every starting state.
- Done when: `handler.js` calls `pond-access.js` for leave, remove, delete-pond, revoke; the 24 relay test files green, also under `RELAY_TRANSPORT=http`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `handler.js` is 2,315 lines and the relay hot file: hold the relay lane while it runs.

### 03.1 (#213), lane C, M, early

- Goal: `src/shared/pond-wire.ts`: `Role`, `InviteState` (one spelling, `declined`), `TaskState` (with `dropped`), `ThreadState`, id and email normalising, all 28 relay kinds tagged (feed, Pond, write scope, relay-owned), and optional `access-request`/`access-answer`, `key`, `author`, ask `format`/`urgency`, Task `paused`; `scripts/gen-relay-wire.ts` writes `kinds.json` (byte-identical today) and `ids.js`; drift test.
- Files: `src/shared/pond-wire.ts` (new), `scripts/gen-relay-wire.ts` (new), `squeak_relay/kinds.json`, `squeak_relay/ids.js` (new).
- After: none. Gates: flag no, migration no, mock no.
- First failing test: New `src/shared/pond-wire.test.ts`: `JSON.parse(kinds.json)` equals the generated list; `POND_ID.test("a".repeat(21))` false, 22 true; `TaskState` includes `dropped`.
- Done when: `scripts/gen-relay-wire.ts` writes `kinds.json` byte-identical to today and a new `ids.js`; a vitest regenerates in memory and compares. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Later-spec fields (`author`, `urgency`, `paused`, access documents) are optional with a one-line doc each; `InviteState` spells `declined`.

### 03.3 (#215), lane C, M, early

- Goal: Relay `kinds.js` derives feed, Pond, write-scope and relay-owned sets from `kinds.json` (`feed.js:28`, `client-gate.js:13`, `scoped.js:16-20`, `blobs.js:23`, `room-cloud.js:17`, `handler.js:106,111`); `relay-keys.js` names every partition key; one Pond id regex (`ids.js`), one null-safe `normEmail`, one `INVITE_TTL_MS`; edits to `handler.js` stay in its declaration block.
- Files: `squeak_relay/kinds.js` (new), `squeak_relay/relay-keys.js` (new), `feed.js`, `client-gate.js`, `scoped.js`, `blobs.js`, `room-cloud.js`, `rules.js`, `handler.js`, `people.js`, `mail.js`, `clean-start.js`.
- After: 03.1 (#213), 02.9a (#202). Gates: flag no, migration no, mock no.
- First failing test: New `cloud/catalyst-relay/test/kinds.test.ts`: `FEED_KINDS` equals `POND_KINDS` (both derived); `scoped.js` guest write scope equals the derived set; id and email regex table tests.
- Done when: One list per set, one Pond id regex, one null-safe `normEmail` (shape regex and the stricter `mail.js` deliverable regex kept as two named ones), one `INVITE_TTL_MS`; partition keys in `relay-keys.js`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Relay hot file: edits to `handler.js` stay in its declaration block (~100-200).

### 02.8b (#422), lane B, L, early

- Goal: `pond-access.js` takes the entering transitions: invite and join (`handleInvitation :1151`), Mac-driven add (`handlePondAccounts :1028`), role (`indexRole`), device add and remove (`:1459-1540`).
- Files: `squeak_relay/pond-access.js`, `squeak_relay/handler.js`.
- After: 02.8a (#201), 03.3 (#215). Gates: flag no, migration no, mock no.
- First failing test: `pond-access.test.ts`: invite then join from each starting state (fresh, left, removed, declined) leaves tables consistent; a retried join is a no-op.
- Done when: Every membership transition lives in `pond-access.js`; `handler.js` only routes. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The Owner's Mac also writes `acctponds` via `POST /ponds/<id>/members/accounts`: keep that response shape.

### 02.9b (#423), lane B, M, phase-2 release

- Goal: `acctponds` shrinks to a per-account pointer (`pondId`, `ownerKey`, `left`, `deleted`), old rows reconciled on read; `/account/ponds` and `/overview` responses unchanged.
- Files: `squeak_relay/handler.js`, `squeak_relay/pond-access.js`, `people-datastore.js`, `people-memory.js`, `clean-start.js`.
- After: 02.8b (#422). Gates: flag no, migration yes (relay data; deploy relay first, reconcile on read), mock no.
- First failing test: `pond-access.test.ts`: an old fat `acctponds` row reads back through the pointer with names and role from the tables; `GET /account/ponds` and `/overview` responses byte-equal before and after.
- Done when: Pointer rows (`pondId`, `ownerKey`, `left`, `deleted`) only; reconcile on read. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Relay data change: deploy relay first; a relay rollback does not undo rewritten rows (write the pointer beside, not over, for one release).

### 02.10 (#203), lane B, S, phase-2 release

- Goal: Remove the relay's old `/invites/<id>/accept|decline` aliases (`cloud/catalyst-relay/functions/squeak_relay/handler.js`, not the daemon) and their Mac callers, and the git-ignored `cloud/catalyst-relay/client/` residue (local `rm`, listed in the PR). Landed as #611.
- Files: `cloud/catalyst-relay/functions/squeak_relay/handler.js` and its relay test, `PondsClient.swift`.
- After: 02.3b (#420), 02.6b (#421). Gates: flag no, migration no, mock no.
- First failing test: the relay handler test flipped: `POST /invites/<id>/accept` returns 404.
- Done when: No Mac caller of the aliases (`PondsClient.swift`); PR lists the local `rm -rf cloud/catalyst-relay/client` step. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Git-ignored files are not in the diff.

### 13.1a (#204), lane B, S, early after phase-1 merge

- Goal: `decide` marks grantable refusals `askable` (`start-duck`, `message-duck`); the Pond view adds `me.askable: string[]` beside `me.can` (values of `can` unchanged); web `can.ts` exposes it.
- Files: `src/shared/pond-policy.ts`, `src/flotilla/pond-standing.ts`, `src/flotilla/service.ts`, `webapp/src/pond/can.ts`.
- After: 02.1 (#194), 22.3 (#157). Gates: flag no, migration no, mock no.
- First failing test: `src/flotilla/permissions.test.ts`: `decide(member, "start-duck", direct, DEFAULT_POLICY)` is refused with `askable: true`; `approve-edit` is refused without `askable`.
- Done when: Pond view has `me.askable`; `me.can` values unchanged (Swift `PondVerdicts` and `native-phone.ts:593` rely on them). Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None; additive.

### 21.6a (#212), lane B, M, early after phase-1 merge

- Goal: Idempotency `key` (8-80 chars) on `CommandDoc`/`readCommand` (`types.ts:242,682`), `MemberAct` (`:718-745`), `RoomInboxDoc` (`room-sync.ts:129,212`), daemon builders (`service.ts:4313,4421`) and web writers (`duck-format.ts:120`, `room-format.ts:121-137`); old documents still read.
- Files: `src/shared/pond-wire.ts`, `src/flotilla/types.ts`, `src/flotilla/room-sync.ts`, `src/flotilla/service.ts`, `webapp/src/pond/{duck,room}-format.ts`.
- After: 03.1 (#213), 22.3 (#157). Gates: flag no, migration no, mock no.
- First failing test: `src/flotilla/thread-shape.test.ts`-style: `readCommand({...valid, key: "k-12345678"}).key === "k-12345678"`; a 200-char key is rejected; a doc without a key still reads.
- Done when: Every writer (daemon `service.ts:4313,4421`, web `commandDoc`, `inboxDoc`, `taskRequestDoc`, `startDuckDoc`, Room `rposts`) sets a key; reuse on retry is 21.7's. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Do this before 03.2a so `CommandDoc` moves once.

### 21.6b (#430), lane B, M, phase-2 release

- Goal: Daemon ledger `idempotency_keys` (additive table, next `store.ts` migration) scoped by sender; checked in `verifyCommand`, `applyMemberAct`/`receiveStart` (a repeated start returns the first Duck) and `room-sync` ingest; key written after success with an in-flight guard; 7-day purge.
- Files: `src/native/store.ts`, `src/flotilla/service.ts`, `src/flotilla/room-sync.ts`, `src/flotilla/bridge.ts`.
- After: 21.6a (#212), 02.2b (#419). Gates: flag no, migration yes (additive table; `native.db` backed up first), mock no.
- First failing test: New `src/flotilla/idempotency.test.ts`: two `start` commands with different nonces and the same key reach `receiveStart`; `ownerStarter` is called once and the second returns the first Duck.
- Done when: `idempotency_keys(key, scope, result, created_at)` migration with a `native.db` backup step; scoped by sender id; purge after 7 days. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Write the key after the start succeeds, guarded by an in-flight map, or a failed start swallows the retry.

### 13.2a (#205), lane B, L, phase-2 release

- Goal: Access requests generalise pending starts (`pendingStarts`, `holdStart`/`takeStart`/`declineStart`, `service.ts:4830-4900`): `MemberAct` `ask` and `withdraw` (in `pond-wire` terms) with idempotency key; one open request per person per action; Decline blocks re-asking for 24 h; Member side `asked`.
- Files: `src/flotilla/types.ts`, `src/flotilla/service.ts`, `src/flotilla/pond-standing.ts`, `src/shared/pond-wire.ts`.
- After: 13.1a (#204), 02.2b (#419), 02.5 (#198), 03.1 (#213), 21.6b (#430). Gates: flag no, migration no, mock no.
- First failing test: `flotilla.e2e.test.ts` (Member start test at `:511`): Member asks `start-duck`; the Owner's Pond view lists one request; a second ask with the same key is a no-op; after Decline a new ask within 24 h is refused.
- Done when: `AccessRequest {key, memberId, action, text, at, state}` replaces `PendingStart`; Member side `asked` shows the request; Withdraw settles it. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The `asked`/`answered` caches are capped at 200 and expire in 24 h: the decline rule must not depend on them. L: split at Withdraw if it runs long.

### 13.2b (#424), lane B, M, phase-2 release

- Goal: Owner answers: Allow once (one-time grant honoured by `decide`, then replays the action; a start uses the Member's message), Always allow (writes the override: `startDucks: members` or `reachDucks: direct` for that person), Decline with reason; an `answer` owner-device act so the web Owner can answer through the Mac; routes in `mount.ts`.
- Files: `src/flotilla/service.ts`, `src/flotilla/mount.ts`, `src/shared/pond-policy.ts`.
- After: 13.2a (#205). Gates: flag no, migration no, mock no.
- First failing test: `flotilla.e2e.test.ts`: Allow once starts exactly one Duck with the Member's message and leaves policy unchanged; Always allow sets that person's `startDucks: members`; Decline delivers the reason.
- Done when: Owner answers also arrive as an owner-device act (for the web Owner) applied by the Mac. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The one-time grant must be consumed by the replayed action only.

### 13.2c (#425), lane B, M, phase-2 release

- Goal: The request is an Owner-only Needs-you ask item (same item shape as a Duck question), never in the Room; notice through 01.5a.
- Files: `src/native/room.ts`, `src/shared/chat-status.ts`, `src/flotilla/service.ts`.
- After: 13.2a (#205), 01.5a (#187), 01.2c (#409). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room.test.ts`: an access request is an Owner-only Needs-you item with Allow once, Decline, Open; it never appears in the Room feed.
- Done when: Notice through 01.5a's rule; counts in the Owner's Needs you. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Same item shape as a Duck question so 13.7 types it once.

### 13.3 (#206), lane B, S, phase-2 release

- Goal: Owner's Mac offline: the request waits in `rposts` (already durable); the Member sees "<Owner> will see this when their Mac is back" from `ownerOnline`; relay test that an ask held 25 h is still listed.
- Files: `src/flotilla/service.ts`, `cloud/catalyst-relay/test/room-cloud.test.ts`.
- After: 13.2a (#205). Gates: flag no, migration no, mock no.
- First failing test: `cloud/catalyst-relay/test/room-cloud.test.ts`: an `rposts` ask doc stays listed after 25 h with the Owner offline; a Viewer's put is refused.
- Done when: Member view reads "<Owner> will see this when their Mac is back" from `ownerOnline`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: No relay change expected; if `rposts` turns out to expire, stop and report.

### 13.4a (#207), lane B, M, phase-2 release

- Goal: Mac Member: **Ask <Owner>** on every askable refusal (from `me.askable`), "Asked · waiting" with Withdraw; reuses `PondChrome.Start.askOwner`.
- Files: `SqueakMacCore/Ponds/PondChrome.swift`, `Ponds/*`, `Room/*`.
- After: 13.2b (#424), 13.3 (#206), 02.6b (#421), 01.7d (#415). Gates: flag no, migration no, mock yes (`docs/mocks/2026-11-30/ask-the-owner`).
- First failing test: `PondPolicyTests.swift` (or new `AskOwnerTests.swift`): a Member `PondCan` with `askable` start-duck yields `.askOwner(label: "Ask Sibhi")`; an Owner-only action yields none.
- Done when: Every askable refusal shows Ask <Owner>; "Asked · waiting" with Withdraw; matches the approved mock. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Hang it off 22.5's single start control; debug build check, no capture windows.

### 13.4b (#426), lane B, M, phase-2 release

- Goal: Mac Owner: Needs-you item with notification (Allow once, Decline, Open), Always allow in the app only; replaces the old `approveStart` list (`PondDashboardPlan.swift:277-305`).
- Files: `AppModel.swift`, `SqueakMacCore/Policy/NotificationContext.swift`, `PondDashboardPlan.swift`, `PondsModel.swift`.
- After: 13.2c (#425), 13.4a (#207), 01.8 (#190). Gates: flag no, migration no, mock yes (same mock).
- First failing test: Core test: an access-request notice builds a notification with Allow once, Decline and Open (no Always allow).
- Done when: Owner Needs-you item; Always allow only in the app; old `approveStart` list replaced. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `AppModel.swift` lane.

### 13.5 (#208), lane B, M, phase-2 release

- Goal: Web: Owner sees and answers requests (answer sent as an owner-device act the Mac applies); Member control states.
- Files: `webapp/src/pond/*`, `webapp/src/views/Pond.tsx`, `webapp/src/views/Duck.tsx`.
- After: 13.2b (#424), 02.7 (#200). Gates: flag no, migration no, mock yes (same mock).
- First failing test: `webapp/test/policy.test.tsx`: the Owner's `needsYouOf` includes a pending access request; a Member's control reads "Asked Sibhi · waiting".
- Done when: Web Owner answers through the owner-device act; Member states match the mock. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The web cannot sign as the Owner's Mac: never write policy from the browser.

### 13.6 (#209), lane B, S, phase-2 release

- Goal: Always allow leaves one quiet Room line ("Sibhi let Asha start Ducks") through `RoomVoice`; Allow once leaves none.
- Files: `src/flotilla/service.ts`, `src/native/room-voice.ts`.
- After: 13.2b (#424). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room-voice.test.ts`: a granted ripple renders "Sibhi let Asha start Ducks"; `flotilla.e2e.test.ts`: Allow once leaves no Room line.
- Done when: One quiet line per Always allow. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Names through `shownName` ((left)/Former marks).

### 13.1b (#427), lane B, M, phase-2 release

- Goal: Retire `startDucks: members-approval`: `readPolicy` (`pond-policy.ts:85`) reads it as `room` (also in per-person overrides), delete the `approval` branches, Swift `StartDucks` enum and picker, web; no `host_migrations` (the policy is in the signed Pond meta).
- Files: `src/shared/pond-policy.ts`, `src/flotilla/service.ts`, `src/flotilla/room-sync.ts`, `SqueakMacCore/Ponds/PondPolicy.swift`, `PondChrome.swift`, `webapp/src/pond/can.ts` + tests.
- After: 13.4a (#207), 13.4b (#426), 13.5 (#208). Gates: flag no, migration yes (read-time: `members-approval` reads as `room`), mock no.
- First failing test: `permissions.test.ts`: `readPolicy({startDucks:"members-approval"}).startDucks === "room"`, also in a per-person override; Swift `PondPolicyTests` has no `.membersApproval`.
- Done when: No `members-approval` left outside docs (12 files today); web and Mac pickers offer room and members only. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Must not land before 13.4a, 13.4b and 13.5: it removes today's ask-and-approve flow.

### 07.9a (#225), lane C, M, phase-2 release

- Goal: `src/native/limits.ts` owns every Duck limit (`LIMITS` from `agent-tools.ts:477-485`, `MAX_STREAMS_PER_DUCK`/`POND` from `placement.ts:57-58`); each refusal says what to do ("leave a Stream first", "wait until 3:40").
- Files: `src/native/limits.ts` (new), `src/native/agent-tools.ts`, `src/native/placement.ts`.
- After: 07.8 (#181). Gates: flag no, migration no, mock no.
- First failing test: New `src/native/limits.test.ts`: for every limit, the refusal says what to do and, for a time window, "wait until" a clock time; `agent-tools.test.ts` greps for old strings updated.
- Done when: `LIMITS` and the Stream caps live in `limits.ts`; same numbers. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Starts from post-07.8 `agent-tools.ts`.

### 13.7a (#210), lane B, M, phase-2 release

- Goal: Typed asks: `RoomAsk` (`room.ts:227`) carries `format` (yes/no, choices, free text) and `urgency` (now, whenever); `post_to_room` `kind: needs` takes them (`agent-tools.ts:312`); a runtime `AskUserQuestion` maps its options to choices with urgency now; access requests carry them too.
- Files: `src/shared/pond-wire.ts`, `src/native/room.ts`, `src/native/agent-tools.ts`, `src/native/room-turns.ts`.
- After: 13.2c (#425), 03.1 (#213), 07.9a (#225). Gates: flag no, migration no, mock no.
- First failing test: `src/native/agent-tools.test.ts`: `post_to_room` `kind: needs` with `format: "choices"` and one choice is refused, two accepted; `urgency` defaults to `now`; `RoomAsk` carries both; an `AskUserQuestion` with options becomes `choices`.
- Done when: Format and urgency on every ask item including access requests; shapes in `pond-wire.ts`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `agent-tools.ts` is hot (07.8, 22.4, 07.9): after 07.9a.

### 13.7b (#428), lane B, S, phase-2 release

- Goal: Daemon orders Needs you by urgency (sent order) and only urgent asks notify, in the one notice rule.
- Files: `src/shared/chat-status.ts`, `src/fleet/runtime.ts`.
- After: 13.7a (#210), 01.5a (#187). Gates: flag no, migration no, mock no.
- First failing test: `src/shared/chat-status.test.ts`: Needs-you order puts `now` before `whenever` (then newest first); `transition` emits no notice for a `whenever` ask.
- Done when: Surfaces receive the order; none sorts on its own. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Phone and Telegram read the same order (fixtures).

### 13.8a (#211), lane B, M, phase-2 release

- Goal: Mac draws choices as one-tap buttons and keeps the daemon's Needs-you order.
- Files: `Ponds/*`, `Room/RoomTaskViews.swift`, `Room/RoomMessageViews.swift`, `NeedsYouCards.swift`.
- After: 13.7b (#428), 13.4b (#426), 01.7e (#416). Gates: flag no, migration no, mock yes (same mock; add urgency and choice states).
- First failing test: Core test: a `choices` ask yields N one-tap actions in order; the Needs-you list keeps the daemon order.
- Done when: Matches the mock's urgency and choice states (add them to the mock first). Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Mock gate: the urgency and choice states are not drawn yet.

### 13.8b (#429), lane B, S, phase-2 release

- Goal: Web draws choices as buttons and keeps the order.
- Files: `webapp/src/pond/*`, `webapp/src/views/*`.
- After: 13.7b (#428), 13.5 (#208). Gates: flag no, migration no, mock yes (same mock).
- First failing test: `webapp/test/policy.test.tsx`: a `choices` ask renders N buttons; order kept.
- Done when: Same states as the Mac. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Mock gate as 13.8a.

### 21.6c (#431), lane B, S, phase-2 release

- Goal: Relay: repeated unsealed creating requests (invites, device requests, access requests' relay leg) with the same key return the first response for 24 h (new partition named in `relay-keys`); sealed documents keep their id and nonce defences.
- Files: `squeak_relay/handler.js`, `squeak_relay/pond-access.js`, `squeak_relay/relay-keys.js`.
- After: 21.6a (#212), 02.8b (#422). Gates: flag no, migration no (new partition; deploy relay first), mock no.
- First failing test: `cloud/catalyst-relay/test/idempotency.test.ts`: a repeated invite create with the same key returns the first response and creates one invite.
- Done when: Key partition named in `relay-keys.js`; 24 h retention. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The relay cannot read keys inside sealed documents; only unsealed creating routes. Relay deploys first.

### 03.2a (#214), lane C, M, early after phase-1 merge

- Goal: `src/shared/pond-documents.ts` (Node-free) takes the Duck document readers and writers (thread, events, command, hold, member act) from `src/flotilla/types.ts`, which re-exports them; a Node-free event reader is extracted from `native/timeline.ts`.
- Files: `src/shared/pond-documents.ts` (new), `src/flotilla/types.ts`, `src/native/timeline.ts`.
- After: 03.1 (#213), 21.6a (#212). Gates: flag no, migration no, mock no.
- First failing test: New `src/shared/pond-documents.test.ts`: the shared `commandDoc` writer's output is read equal by `readCommand` (daemon) and the web reader.
- Done when: Duck document readers and writers in `pond-documents.ts`; `src/flotilla/types.ts` re-exports so imports stay; `shared.test.ts` portability guard green. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `readThreadEvent` pulls `native/timeline.ts`: extract a Node-free reader, check its imports first; `memberIdOf` (Node crypto) must not be needed.

### 03.2b (#432), lane C, M, early after phase-1 merge

- Goal: `pond-documents.ts` takes the Room documents (`readRoomDoc`, `readInboxDoc`, `readRoomTaskDoc`, `roomDocOf`, `taskDocOf` from `room-sync.ts`).
- Files: `src/shared/pond-documents.ts`, `src/flotilla/room-sync.ts`.
- After: 03.2a (#214). Gates: flag no, migration no, mock no.
- First failing test: `pond-documents.test.ts`: a Room post, inbox post and Task written by `roomDocOf`/`taskDocOf` read back equal; `dropped` Tasks survive.
- Done when: `room-sync.ts` imports the shared Room readers. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `room-sync.ts` also changes in 21.6a/b and 02.5: rebase in that order.

### 03.2c (#433), lane C, M, early after phase-1 merge

- Goal: Web `room-format.ts` and `duck-format.ts` become view mappers over the shared readers and writers (twins gone); round-trip test daemon writes, web reads.
- Files: `webapp/src/pond/{room-format,duck-format,feed,session,derive}.ts`, `webapp/test`.
- After: 03.2b (#432). Gates: flag no, migration no, mock no.
- First failing test: Round trip: daemon writes each document, the web reads it back equal (`webapp/test`).
- Done when: `room-format.ts`/`duck-format.ts` are view mappers over the shared readers; twin comments gone. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Web output types change; lossy mappings (web `DuckEvent` subset) explicit and tested.

### 03.4 (#216), lane C, S, early

- Goal: One sealing layout: `src/shared/box-layout.ts` (nonce, tag, x963 key size, HKDF info, `signedText`) used by `flotilla/crypto.ts`, `remote/remote-crypto.ts`, `flotilla/blobs.ts`, `shared/box.ts` and `member-box.ts`; the daemon stays synchronous Node crypto; shared vectors run on both paths.
- Files: `src/shared/box-layout.ts` (new), `src/flotilla/crypto.ts`, `src/flotilla/blobs.ts`, `src/remote/remote-crypto.ts`, `src/shared/box.ts`, `src/shared/member-box.ts`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `src/shared/shared.test.ts`: `signedText` from `flotilla/crypto.ts` and `member-box.ts` is the same function; `crypto.ts` imports `NONCE_BYTES` instead of redeclaring `NONCE`; vectors in `src/flotilla/fixtures/web-vectors.json` pass on both paths.
- Done when: One layout module; no byte changes. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Any byte change breaks live Ponds: do not touch the phone channel layout.

### 03.5a (#217), lane C, S, early

- Goal: Fake relay moves: `webapp/src/relay/fake.ts` to `webapp/test/fake-relay.ts`; six importers fixed.
- Files: `webapp/src/relay/fake.ts`, `webapp/test/*`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: The six importers (`ponds.test.tsx`, `auth.test.ts`, `harness.tsx`, `signin.test.tsx`, `invite.test.tsx`, `owner-mac.ts`) import from `webapp/test/fake-relay.ts`; `webapp/src` has no `relay/fake.ts`.
- Done when: `npm run ci` green. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None.

### 03.5b (#434), lane C, L, early

- Goal: Contract suite: one scenario table run against the fake and the real `handler.js` over its in-memory stores; live-relay leg opt-in by env; mismatches found are `it.fails` with a ticket each.
- Files: `webapp/test/relay-contract.test.ts` (new), vitest config.
- After: 03.5a (#217), 03.3 (#215). Gates: flag no, migration no, mock no.
- First failing test: `webapp/test/relay-contract.test.ts`: "putDoc twice on rposts returns 409" against the real handler passes and against the fake fails (the drift the slice exists for).
- Done when: Scenario table runs on both; live leg skipped unless `SQUEAK_SMOKE_RELAY_URL` is set; mismatches left as `it.fails` with a ticket each. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Importing the CJS relay from `webapp/test` crosses the package boundary: check the vitest include globs first.

### 07.1 (#218), lane C, M, early

- Goal: `writeJsonAtomic(file, value, {mode})` and `readJson(file, schema)` (zod, never throws) in `src/utils/json-file.ts`; adopt in the 8 fleet stores (`usage-stats`, `spawn-parents`, `room-moments`, `notify-settings`, `send-default`, `archived-sessions`, `project-inference`, `chat-presets`); `lid-sleep.writeFileAtomic` re-exports it.
- Files: `src/utils/json-file.ts` (new), `src/fleet/*`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: New `src/utils/json-file.test.ts`: `writeJsonAtomic(f, {a:1}, {mode: 0o600})` leaves mode 0600 and no `.tmp`; a throwing `renameSync` leaves the old file intact; `readJson` returns null for missing and for schema mismatch.
- Done when: 8 fleet stores use it; `hook-install.ts` and `ask-format.ts` (backup writers) untouched. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Each store keeps its own default on null.

### 07.2 (#219), lane C, S, early

- Goal: Adopt in the 11 voice JSON stores (`call-state`, `fillers`, `last-chat`, `settings`, `favorites`, `addon-pairing`, `callbacks`, `clip-store`, `pin-keeper`, `call-trace`, `call-history`); WAV and model-folder moves stay.
- Files: `src/voice/*`.
- After: 07.1 (#218). Gates: flag no, migration no, mock no.
- First failing test: Scan test `src/voice/atomic-write.test.ts`: no non-test voice file outside `natural-setup`/`natural-cache` calls `renameSync`.
- Done when: 11 stores converted; modes stay 0600. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `call-trace` and `clip-store` are hot writers: no extra `mkdir` per call.

### 07.3 (#220), lane C, S, early after phase-1 merge

- Goal: Adopt in the remaining TS JSON writers (`native/project-prefs`, `native/canvases`, `native/compact`, `cloud/config`, `cloud/hosted`, `squeak/orphan-watch`, `squeak/startup`, `remote/remote-bridge` x2, `addon-host`); the "Mac voice blocks" do not exist.
- Files: `src/native/*`, `src/cloud/*`, `src/squeak/*`, `src/remote/remote-bridge.ts`, `src/addon-host.ts`.
- After: 07.1 (#218), 12.1 (#164). Gates: flag no, migration no, mock no.
- First failing test: Extend 07.2's scan to `src/native`, `src/cloud`, `src/squeak`, `src/remote` JSON writers (binary moves excluded).
- Done when: About 11 writers converted. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `compact.ts` is phase-1 12.1's: after it merges.

### 07.4b (#435), lane C, M, early after phase-1 merge

- Goal: Adopt in the rest of `native/`: `workspaces.ts`, `main-place.ts`, `checkpoints.ts`, `pond-changes.ts`, `disk-cleanup.ts`, `workspace-sources.ts`, `clone-deps.ts`, `version-history.ts`, `store.ts`, the one wrapper at `agent-tools.ts:528`; sync callers get `runSync`.
- Files: `src/native/*`.
- After: 07.4a (#221), 01.2a (#184), 07.8 (#181). Gates: flag no, migration no, mock no.
- First failing test: A scan in `git.test.ts`: no `execFile("git"` left in `src/native` outside `src/utils/git.ts`.
- Done when: About 10 native files use it; sync callers use `runSync`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `agent-tools.ts` and `workspaces.ts` are hot: one wrapper each.

### 07.4c (#436), lane C, S, early

- Goal: Adopt in `fleet/` (`spawn-parents.ts:169`, `diff-view.ts:265`, `project-inference.ts:53`, `git-state.ts:152`) and `flotilla/` (`index.ts:83`, `directory.ts`).
- Files: `src/fleet/*`, `src/flotilla/index.ts`, `src/flotilla/directory.ts`.
- After: 07.4a (#221), 07.1 (#218). Gates: flag no, migration no, mock no.
- First failing test: The scan extends to `src/fleet` and `src/flotilla`.
- Done when: Six files use it. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `spawn-parents.ts:169` is synchronous.

### 07.6 (#223), lane C, S, early

- Goal: `src/voice/voice-constants.ts`: PIN format, length and tries, hold timings (call 11 min and memo 10 min stay two named values), sample rate; invite TTL is 03.3's, the recent window 01.1's.
- Files: `src/voice/voice-constants.ts` (new), `src/voice/*`.
- After: 07.2 (#219). Gates: flag no, migration no, mock no.
- First failing test: New `src/voice/voice-constants.test.ts`: `dialog.ts` `MAX_PIN_TRIES` and `inbound-flow.ts` `PIN_TRIES` are the constant module's value (fails today: two literals).
- Done when: PIN, hold timings (two named maxima), sample rate in one module; no number people hear changes. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The HA add-on bundle (`gateway-entry.ts`) must not pull fleet or Cliq code through it.

### 07.7 (#224), lane C, S, early after phase-1 merge

- Goal: One stop-word list and tokenizer (`src/native/words.ts`; `decider.ts:84-91` and `room-tasks.ts:174-181` become wrappers with identical output); the two different `cleanSummary`s (`room-summary.ts:40`, `room-handoff-summary.ts:50`) are renamed `cleanStatusLine` and `cleanHandoffSummary`.
- Files: `src/native/words.ts` (new), `src/native/decider.ts`, `src/native/room-tasks.ts`, `src/native/room-summary.ts`, `src/native/room-handoff-summary.ts`.
- After: 22.8 (#162). Gates: flag no, migration no, mock no.
- First failing test: New `src/native/words.test.ts`: 30 sample texts through the old `words`/`tokens` and the new wrappers give identical output; both consumers import the same `STOP_WORDS`.
- Done when: One list and tokenizer with options; the two `cleanSummary`s renamed (`room.ts:37` and `room-duck-summary.test.ts` follow). Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Do not unify tokenizer behaviour (moves Task scoring); `decider.ts` is phase-1 22.4/22.8's: after them.

### 07.9b (#437), lane C, M, phase-2 release

- Goal: Limit ledgers go through `Quota`; the same refusal twice in a row stops retries and tells the person in one line.
- Files: `src/native/limits.ts`, `src/native/agent-tools.ts`, `src/native/room-voice.ts`.
- After: 07.9a (#225), 02.5 (#198). Gates: flag no, migration no, mock no.
- First failing test: `agent-tools.test.ts`: the same refusal twice in a row returns a stop result and posts one person-facing line; no third retry.
- Done when: Message, start and image ledgers through `Quota`; restart still forgets. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Agents read tool text: keep the stop sentence short and plain.

### 06.8 (#233), lane D, S, early

- Goal: Home Assistant voice "addon" names become "gateway": `src/voice/addon-*.ts` (6 files + tests), the `*_ADDON` constants (`addon-update.ts:56-87`), `AddonUpdater`, `AddonVersionCheck`, `ADDON_OPTIONS`, `OLD_ADDON`, `*AddonMove` (`cloud/move.ts`); HA's own "add-on" wording and Supervisor URLs stay.
- Files: `src/voice/*`, `src/cloud/move.ts`, `src/squeak/app.ts` (imports).
- After: none. Gates: flag no, migration no, mock no.
- First failing test: New `src/voice/naming.test.ts`: no `src/voice` file named `addon-*` and no export matching `/ADDON$|^Addon[A-Z]/`.
- Done when: Six files moved, importers fixed; `OLD_ADDON` text unchanged. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Keep HA's own "add-on" words, Supervisor URLs and `scripts/build-voice-addon.sh`.

### 06.3a (#228), lane D, S, early

- Goal: `utils/workspace-priority.ts`, `utils/branch-name.ts` and `ClaudeCodeAdapter` (`adapters/claude-code.ts`) move into `addons/conductor/` after `toClaudeCliModel` moves to `src/native/claude-model.ts`; `addons-guard.test.ts` snapshots every `src/` module add-ons import.
- Files: `src/utils/*`, `src/adapters/claude-code.ts`, `src/native/claude-runner.ts`, `addons/conductor/*`, `src/addons-guard.test.ts`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `src/addons-guard.test.ts`: "add-ons import only these src modules" snapshot (46 specifiers today); `src/utils/branch-name.ts` no longer exists.
- Done when: Moves done; `toClaudeCliModel` imported from `src/native/claude-model.ts` by `claude-runner.ts`, `import-conductor.ts`, `mirror.ts`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: A bad model alias makes the CLI exit 1 (`docs/agents/conductor.md`).

### 06.9a (#234), lane D, S, early

- Goal: Delete the five shipped `host_migrations` one-shots (`duck-names-no-digits`, `duck-names-are-masks`, `archived-to-off-duty`, `hide-move-notes`, `ducks-to-pond`; all in Mac 2.34.7 or earlier) and their tests; the table stays; `api-wait.ts` stays (it drives the live retry state), only `DEFAULT_AUTO_COMPACT_TOKENS` moves out.
- Files: `src/native/store.ts`, `src/native/stream-migration.ts`, `src/native/host.ts`, `src/native/room.ts`, `src/native/api-wait.ts`, `src/native/project-settings.ts`.
- After: none. Gates: flag no, migration yes (removal; each ran in Mac 2.34.7 or earlier), mock no.
- First failing test: `src/native/store.test.ts`: a new store writes no `host_migrations` row for the five removed names; opening a DB that has them still works.
- Done when: Five migrations and tests gone, table kept; `DEFAULT_AUTO_COMPACT_TOKENS` moved to `project-settings.ts`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: A Mac that jumps from below 2.34.5 keeps old rows (rare with Sparkle). Two call lines in `host.ts`/`room.ts`: rebase over 12.1/22.4.

### 06.9b (#438), lane D, S, early

- Goal: Stop reading `session_ducks` (`duckForSession` old rows, `legacyDuckSessionIds`, `migrateDucks`, `migrateLegacyStateColumn`); the table is left in place.
- Files: `src/native/store.ts`, `src/native/room.ts`.
- After: 06.9a (#234). Gates: flag no, migration yes (removal; migrated since Mac 2.34.6), mock no.
- First failing test: `store.test.ts`: opening a DB with `session_ducks` rows does not throw and nothing reads them.
- Done when: Reads gone, DDL kept, table not dropped. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None.

### 06.9c (#439), lane D, S, early

- Goal: Delete `SQUEAK_CLEAN_START` (`flotilla/index.ts:37-41,321-324`, `service.startClean`, `clean-start.test.ts`), the relay's `clean-start.js` route and the doc lines; relay deployed separately.
- Files: `src/flotilla/index.ts`, `src/flotilla/service.ts`, `squeak_relay/clean-start.js`, `squeak_relay/handler.js`, `docs/flags.md`, `docs/cloud-layer.md`.
- After: 03.3 (#215). Gates: flag no, migration no, mock no.
- First failing test: `src/flotilla/index.test.ts`: `SQUEAK_CLEAN_START=1` no longer calls `startClean`; relay test: the clean-start route is gone.
- Done when: Docs lines removed; relay part deployed with the next relay release. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Dev-only switch; git cannot prove it was ever used (owner veto).

### 06.5 (#230), lane D, S, phase-2 release

- Goal: Firebase leaves Ponds: `legacyRelay` and the `unsupported` path (`service.ts:652,1669,2969`, `invites-port.ts:85-88,249-255`), `location: unknown` becomes `CloudLocation` (`service.ts:249,356,361`), wording (`service.ts:194`, `relay.ts:15`); the phone channel and Cliq stay on Realtime Database; `/firebase/*` control routes untouched.
- Files: `src/flotilla/service.ts`, `src/flotilla/invites-port.ts`, `src/flotilla/relay.ts`, `src/flotilla/mount.ts`, tests.
- After: 02.2b (#419). Gates: flag no, migration no, mock no.
- First failing test: `src/flotilla/pond-ending.test.ts:558`: invite create never sends `pondName`; `invites-port.test.ts`: a 404 on `/share` throws instead of returning `unsupported`.
- Done when: `PondRecord.location` typed `CloudLocation`; wording says relay. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Relay 1.5.0 has the routes; the Firebase provider in `src/cloud/location.ts` stays for the phone channel and Cliq.

### 06.9d (#440), lane D, S, phase-2 release

- Goal: Delete the Pond `repair` plan (`flotilla/repair.ts`, `repair-cli.ts`, `squeak ponds-repair-plan`, `service.repairPonds`, boot call `index.ts:326-336`; shipped since Mac 2.24.0).
- Files: `src/flotilla/repair.ts`, `src/flotilla/repair-cli.ts`, `src/squeak/cli.ts`, `src/flotilla/service.ts`, `src/flotilla/index.ts`.
- After: 06.5 (#230). Gates: flag no, migration yes (removal), mock no.
- First failing test: `src/flotilla/index.test.ts`: `createFlotilla` boots an owner-shape `ponds.json` without a repair pass.
- Done when: Repair code, CLI command and tests gone. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `service.ts` lane: after 06.5.

### 06.1a (#226), lane D, M, phase-2 release

- Goal: Fleet model: `hostSessionId`/`hostWorkspaceId`/`hostWaiting` lead in `fleet/types.ts`, `merge.ts`, `host-fixtures.ts`, `reply-router.ts`, `answer-command.ts`, `active.ts`, `src/types.ts`; `/state` (`runtime.ts:265-284`) sends both names; `withConductorHost` becomes `withHost`; the `conductor_session_id` column stays.
- Files: `src/fleet/{types,merge,host-fixtures,runtime,reply-router,answer-command,active}.ts`, `src/types.ts`, fleet tests.
- After: 01.3a (#185), 02.3a (#196), 07.4c (#436). Gates: flag no, migration no, mock no.
- First failing test: `src/fleet/runtime.test.ts`: a session built with `withHost({hostSessionId: "h1"})` serialises `hostSessionId === "h1"` and `conductorSessionId === "h1"`.
- Done when: Generic names lead; aliases emitted; `withConductorHost` renamed in ~25 test files. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Holds the fleet tree: merge fast, rebase others.

### 06.1b (#441), lane D, M, phase-2 release

- Goal: Fleet and daemon wording: `fleet-controller.ts`, `hook-ingress.ts`, `radar.ts`, `window-tabs.ts`, `reply-types.ts`, the three observers, `squeak/app.ts`, `squeak/uninstall.ts`, `voice/favorites.ts`, `voice/fixtures.ts`, and the `src/native` comments; `conductor.json`, `CONDUCTOR_*` script env and `imported_conductor_sessions` stay (compatibility).
- Files: `src/fleet/*`, `src/squeak/*`, `src/voice/{favorites,fixtures}.ts`, `src/native/*` (comments).
- After: 06.1a (#226), 06.8 (#233). Gates: flag no, migration no, mock no.
- First failing test: A scan in `src/addons-guard.test.ts`: no `conductor` word in `src/fleet` non-test code outside an allowlist of compatibility names.
- Done when: Wording neutral ("a chat"); Conductor words come from the add-on's `rules.label`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Agent system-prompt strings in `app.ts:194-201` stay add-on-sourced.

### 06.1c (#442), lane D, S, phase-2 release

- Goal: Phone side: `remote-bridge.ts` sends `hostSessionId` beside `conductorSessionId` (aliases kept for the iPhone); Swift decode tests both.
- Files: `src/remote/remote-bridge.ts` + tests.
- After: 06.1a (#226), 01.3b (#410). Gates: flag no, migration no, mock no.
- First failing test: `src/remote/remote-bridge.test.ts`: a phone row has both `hostSessionId` and `conductorSessionId`.
- Done when: iPhone decoders unchanged; both suites run. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Phone wire rule (`docs/agents/phone-channel.md`).

### 06.2 (#227), lane D, L, phase-2 release

- Goal: Mac Core rename: `HostSession.conductorSessionId/conductorWorkspaceId` to `hostSessionId/hostWorkspaceId` (decoding both), `DaemonModels`, `DaemonAdapter`, `Answer`, `ChatExtras`, `SidebarTree`/`SidebarSections`, `AgentMarkAsset`, `Broker`, and `macos/Addons/Conductor`; setup names wait for 06.4.
- Files: `SqueakMacCore/Model/HostSession.swift`, `SqueakMacCore/Adapters/*`, `SqueakMacCore/Policy/Sidebar*.swift`, `macos/Addons/Conductor/*`, tests.
- After: 06.1a (#226), 01.7b (#413), 01.7c (#414), 01.7d (#415), 01.7e (#416). Gates: flag no, migration no, mock no.
- First failing test: `DaemonTests.swift` (inline JSON at `:40`, `:60`): a row with only `hostSessionId` maps to `hostSessionId == "c1"`; one with only the old key maps the same.
- Done when: Core and the Swift Conductor add-on use the new names; both keys decode for one release. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: L and wide: run alone after 01.7 lands.

### 06.3b (#443), lane D, M, phase-2 release

- Goal: Terminal replier (`terminal-reply`, `-process`, `-screen`, `terminal-addon-replier`) and Cowork (`observers/claude-cowork.ts`, the `cowork` dep in `fleet-monitor.ts:19,58,476`) move into `addons/claude-external` and `addons/codex-external`; `lastAgentMessage` extracted for `app.ts:75`; `hands.ts` stays.
- Files: `src/fleet/terminal-*.ts`, `src/fleet/observers/claude-cowork.ts`, `src/fleet/fleet-monitor.ts`, `src/squeak/app.ts`, `addons/claude-external/*`, `addons/codex-external/*`.
- After: 06.3a (#228), 06.1a (#226). Gates: flag no, migration no, mock no.
- First failing test: `src/addons-guard.test.ts` snapshot updated; `src/fleet/external-agents.test.ts`: with the add-ons off, `fleet-monitor` has no Cowork observer.
- Done when: Terminal replier and Cowork load only through the external add-ons. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `hands.ts` stays core (used by `hotspot.ts`, `mac-controls.ts`).

### 06.3c (#444), lane D, M, phase-2 release

- Goal: Process liveness observer moves into the external add-ons; `LiveAgentProcess`, `classifyCommand`, `parseLsofOutput` stay in core (`fleet/process-table.ts`).
- Files: `src/fleet/observers/process-liveness.ts`, `src/fleet/process-table.ts` (new), `merge.ts`, `runtime.ts`, `spawn-parents.ts`, `addons/*-external/*`.
- After: 06.3b (#443). Gates: flag no, migration no, mock no.
- First failing test: Guard snapshot updated; `merge.ts` still types `LiveAgentProcess` from core.
- Done when: Observer class in the add-ons; parsers in `fleet/process-table.ts`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None beyond the guard.

### 06.4a (#229), lane D, M, phase-2 release

- Goal: Conductor specials leave Mac Core: `HostSession` extras, `DaemonAdapter.swift:35-64`, `SessionSource`, `AgentMarkAsset`, `NotifySettings` alias, `NewPages` (`.conductorWorkspacePlus` becomes a place kind), `MainPlace.swift:96-100`; setup names (`conductorInstalled`, `restartConductor`) become add-on-generic.
- Files: `SqueakMacCore/Model/*`, `SqueakMacCore/Adapters/DaemonAdapter.swift`, `SqueakMacCore/Policy/NewPages.swift`, `SqueakMacCore/Ponds/MainPlace.swift`, `SetupChecklist.swift`.
- After: 06.2 (#227), 01.8 (#190), 22.6 (#160). Gates: flag no, migration no, mock no.
- First failing test: `NewPagesTests.swift`: `.placeKind(.hostWorkspace(id))` yields the same page as the old `conductorWorkspacePlus`; `HostSession` has no `conductorWorkspaceId` (compile).
- Done when: Conductor identity stays add-on data (`provider == "conductor"`), not core constants. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: After 22.5/22.6 (rewrite `NewPages.swift`) and 01.8 (deletes `NotificationPolicy`).

### 06.4b (#445), lane D, M, phase-2 release

- Goal: Core Mac views use the place kind (`NewChatController.swift:189`, `WorkbenchCentre.swift:599`, `QuickComposer`, `QuickContext`, `NewThreadComposer`, `WorkbenchSidebar`, `ChatActions`, `CommandPaletteView`, `PopupHome`, `AgentMark`, `DemoData`).
- Files: `macos/Sources/SqueakMac/*`.
- After: 06.4a (#229). Gates: flag no, migration no, mock no.
- First failing test: Swift scan: no `conductorWorkspace` in `macos/Sources/SqueakMac` outside `macos/Addons`.
- Done when: Views use the place kind; Conductor add-on regression tests green. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Last of the Mac renames.

### 06.6a (#231), lane D, M, phase-2 release

- Goal: Mac drops "older daemon" fallbacks in Ponds and Room (73 lines in 21 files: `PondModels`, `PondStates`, `PondDashboardPlan`, `PondsClient`, `PondPolicy`, `RoomModels`, ...); genuinely optional fields stay lenient.
- Files: `SqueakMacCore/Ponds/*`, `SqueakMacCore/Room/*`.
- After: 02.6b (#421), 01.7d (#415). Gates: flag no, migration no, mock no.
- First failing test: `PondModelsTests`: a Pond detail missing a required field fails decode (where it was "older daemon" tolerated), optional fields still decode.
- Done when: 73 lines in 21 files reviewed: each fallback deleted or kept with a reason. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Precondition: the app-embedded daemon is never older than the app (`DaemonInstaller`); check and state it in the PR.

### 06.6b (#446), lane D, M, phase-2 release

- Goal: Same in Adapters, Broker and Model (`DaemonModels`, `NativeHostClient`, `DaemonClient`, `HostSession`, `NativeAdapter`) and `NativeStatus` goes (the Conductor add-on's observer emits the new status words only; the `store.ts` positional status migration stays, since deleting it shifts every later `user_version` step).
- Files: `SqueakMacCore/Adapters/*`, `SqueakMacCore/Model/*`, `src/fleet/observers/squeak-native.ts`, `src/native/store.ts`.
- After: 06.2 (#227), 06.6a (#231), 12.2 (#165). Gates: flag no, migration no, mock no.
- First failing test: `NativeStatusTests` deleted; a daemon test shows the Conductor observer emits new status words only.
- Done when: `NativeStatus` gone; the `store.ts` status migration stays (positional). Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `NativeHostClient.swift` order: 12.2, 06.6b, 04.12.

### 06.6c (#447), lane D, M, phase-2 release

- Goal: Same in Channels, Policy, Timeline, Updates and the app views (`VoiceSettings`, `CloudLayer`, `ChannelModels`, `AppModel*.swift`).
- Files: `SqueakMacCore/{Channels,Policy,Timeline,Updates}/*`, `macos/Sources/SqueakMac/*`.
- After: 06.6b (#446). Gates: flag no, migration no, mock no.
- First failing test: Scan: no "older daemon" comment left in `macos/Sources`.
- Done when: Remaining fallbacks removed. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Keep `lenient` for genuinely optional fields; do not bulk-delete `decodeIfPresent`.

### 06.7a (#232), lane D, S, phase-2 release

- Goal: Remove QR and code pairing (`remote-bridge.ts` `startPairing`, `answerPairing`, pairing reads, `app.ts:898` `pair` route, Mac `pairingOpen` decode) keeping the six-digit code web account approvals show; delete `ROOM_READ_KINDS` (`webapp/src/pond/room-format.ts:18`, unused).
- Files: `src/remote/remote-bridge.ts`, `src/remote/remote-crypto.ts`, `src/squeak/app.ts`, `ChannelModels.swift`, `webapp/src/pond/room-format.ts`.
- After: 06.1c (#442). Gates: flag no, migration no, mock no.
- First failing test: `src/squeak` control test: `POST /control/remote {action: "pair"}` refuses; `status()` has no `pairingOpen`; web account approvals still show the six-digit code.
- Done when: QR and code pairing gone; `ROOM_READ_KINDS` deleted. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Old iPhones lose QR pairing (owner veto); keep `pairingCode` for web approvals (`remote-bridge.ts:5388-5416`).

### 06.7b (#448), lane D, S, phase-2 release

- Goal: Relay drops the `pairing` kind (through the 03.1 generator) and its handler notes; deployed with the next relay release.
- Files: `src/shared/pond-wire.ts`, `squeak_relay/kinds.json`, `squeak_relay/handler.js`.
- After: 06.7a (#232), 03.3 (#215). Gates: flag no, migration no, mock no.
- First failing test: `pond-wire.test.ts`: generated `kinds.json` has no `pairing`.
- Done when: Deployed with the next relay release. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `kinds.json` lane: 03.1, 19.1, 26.2.

### 24.2 (#235), lane -, S, phase-2 release

- Goal: Phase 2 release; owner checks invite, join on web, permissions, Delete Pond, the status cases (#141-#144), a long Duckling run never reading as stuck, Duck limits, and Ask the Owner.
- After: 13.1b (#427), 13.6 (#209), 13.8a (#211), 13.8b (#429), 02.10 (#203), 02.9b (#423), 01.9b (#417), 01.11 (#193), 03.2c (#433), 03.5b (#434), 06.4b (#445), 06.6c (#447), 06.7b (#448), 06.9c (#439), 06.9d (#440), 06.3c (#444), 06.1b (#441), 07.3 (#220), 07.5 (#222), 07.6 (#223), 07.7 (#224), 07.9b (#437), 21.6c (#431). Gates: flag no, migration no, mock no.
- First failing test: n/a (acceptance).
- Done when: Mac release through the `mac-release` agent; the owner runs spec 24's phase-2 cases on their Mac. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Daemon, relay and web deploy order: relay first, then web, then the Mac release.
