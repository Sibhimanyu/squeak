# Plan: how the specs get built

Decided with the owner 2026-11-30. Not started: work begins only when the owner says go.

## Phases (each ends in one Mac release, then the owner checks spec 24's cases on their Mac)

1. Unblock: 22 Start a Duck, 12 `/compact`, 14 cursors, 15 images, 23 UI polish, 20 Heresay, and the Duck-limits bug
   fix from 07 (07.8, pulled forward: owner report).
2. Foundations: 01 chat status, 02 Pond standing + 13 Ask the Owner, 03 shared formats, 07 small pieces, 06 residue.
3. Ducks and Streams: 08 Closed = tab, 11 sidebar Streams, 21 one conversation, 16 Room as record.
4. Room: 17 cards, 18 polish, 19 threads, reactions, presence.
5. Tools, Canvas and desk: 09 popouts, 10 Memory, 25 Canvas, 27 desk surfaces (menu bar popout, floating duck, Quick message).
6. Structure: 04 route tables, 05 module splits (voice last).
7. Members run their own Ducks (Beta): 26.
   After phase 7: 28 outside triggers (grill first, no slices yet).
   Throughout: 24 acceptance.

## How

- Builders: background Sonnet agents, one slice each in its own worktree, about 4 at a time; slices touching the same
  files run in sequence. The planner reviews every slice before merge.
- Slice map (below, to be filled before go): per spec, its slices, files touched, size S/M/L, dependencies; collisions
  and the critical path visible.
- Data changes: one-time guarded migrations with tests (`host_migrations`), `native.db` backed up first; rollback =
  restore the backup. Known: Closed Ducks keep names; `duck_streams` the only membership; `members-approval` → `room`;
  Memory authorship; Room cards and threads.
- Flags: threads, Room cards and the Canvas rework ship behind a flag, on for the owner's Mac first, then everyone.
  Small fixes ship directly.
- Order across surfaces: relay, then web, then the Mac release; old fields keep working for one release.
- Mock gate: no UI slice starts before its mock is approved (Room, popouts and Memory, Streams, Ask the Owner; a Canvas
  mock with Pads, export sheet, page and live Pads and the docked composer is made in phase 5 prep).
- Releases: one Mac release per phase plus patches for bugs the owner hits, through the `mac-release` agent.
- Tracking: one GitHub parent issue per phase with checkboxes, created at go; a short status per landed slice; the
  spec 24 checklist at each phase end.

## Slice map

Written 2026-11-30 from the specs, ADRs 0007-0010 and the architecture maps; file paths checked against the tree. Revised
the same evening for specs 26-28 and the sections added to 01, 07, 08, 10, 11, 13, 19, 21, 22, 23, 25 and the three
studies in `docs/architecture/`. Line format: `id what. Main files. Size. after: ids. flag. migration. mock gate.` Sizes: S under half a day, M about half a
day, L up to one day (nothing bigger; split further if it grows). Paths are relative to the repo root. Mac Swift lives in
`macos/Sources/SqueakMac/` (views) and `macos/Sources/SqueakMacCore/` (Core); the relay is
`cloud/catalyst-relay/functions/squeak_relay/` (`handler.js`); `decide` is `src/shared/pond-policy.ts`. Flags are the
four the plan names: `room-cards`, `threads`, `canvas`, `own-ducks` (phase 7, replaces `SQUEAK_POND_OWN_THREADS`); "flag: no" ships directly. `[ready]` marks a phase-1 slice with no
dependency and no mock gate: it can start today. Every slice ships with its own tests (vitest, Swift) and, for a shape
change, regenerated fixtures run in both suites.

Notes that change the plan's order, all in Open risks: 21 is split (its routing table, author field, idempotency, mid-turn
routing and Duckling limits in phases 2 and 3, the thread-bound parts in phase 4 after 19.1, the Memory part in phase 5),
and 16 runs before 21 inside phase 3. 07.8 (the Duck-limits bug) moves into phase 1.

### Phase 1: Unblock (22, 12, 14, 15, 23, 20, 07.8)

Spec 22, Start a Duck

- 22.1 [ready] Pond-kind fixture (git, folder, remote, no remote, shared, Viewer) with expected start answers, plus both StuTalk
  bugs (the dead button; the false `LOCAL_ONLY` error with a warning mark) as failing tests on both sides. `src/native/chat-starter.test.ts`, `src/flotilla/mount.test.ts`, Core Pond tests.
  S. after: none. flag: no. migration: no. mock: no.
- 22.2 `ChatStarter.plan(pond, requester, spec)`: may start, which Mac, where (folder by default), default model for a
  brand-new Pond (Settings default, else newest Claude), one refusal sentence plus reason; `/state` carries it per Pond.
  `src/native/chat-starter.ts`, `src/flotilla/mount.ts`, `src/native/server.ts`. L. after: 22.1. flag: no. migration: no.
  mock: no.
- 22.3 A start is one operation with one result: cloud-only steps (`LOCAL_ONLY`, `service.ts:193`) are skipped for a local
  Pond, later-step failures show on their own control, no warning mark. `src/flotilla/service.ts`, `src/flotilla/mount.ts`.
  M. after: 22.1. flag: no. migration: no. mock: no.
- 22.4 Daemon entry points call `plan`: `start_chat` (obeys `decide("start-thread")`), Room decider and Tasks (`modelFor`
  default), Member requests (drop the remote rule copy), Planner folder rule. `src/native/agent-tools.ts`,
  `src/native/room.ts`, `src/native/decider.ts`, `src/flotilla/mount.ts`, `src/native/planner.ts`. M. after: 22.2. flag: no.
  migration: no. mock: no.
- 22.5 Mac one front door: dashboard button, sidebar +, Main row and ⌘N all open the daemon's answer; delete
  `NewThreadTarget` stream rule, `PondThreadEntry`, `PondStartThread.offer`/`places`, `ponds.note` for starts; refusal
  shows under the control (and flips the test at `NewPagesTests.swift:306`). `Ponds/PondLogic.swift`,
  `Ponds/PondDashboard.swift`, `NewPages.swift`, `AppModel.swift`. L. after: 22.2, 22.3. flag: no. migration: no. mock: no.
- 22.6 Delete `startInProject` and the ducks-mode `NewChatIn` place logic; Swift decodes the shared fixture; StuTalk
  end-to-end on the debug build. `src/native/server.ts`, `NewPages.swift`. M. after: 22.4, 22.5. flag: no. migration: no.
  mock: no.
- 22.7 Duck roles as files: loader for plain role files in the Pond (name, short description, model and effort, allowed tool
  kinds, e.g. Reviewer, Designer, Tester), Pond files override personal ones; `ChatStarter.plan` accepts a role.
  `src/native/chat-starter.ts`, `src/native/duck-roles.ts` (new). M. after: 22.2. flag: no. migration: no. mock: no.
- 22.8 Pick a role when starting a Duck (start page and "New Duck in this Stream"), the decider and Tasks may use roles, tool
  kinds are enforced. `NewPages.swift`, `src/native/decider.ts`, `src/native/agent-tools.ts`. M. after: 22.7, 22.5. flag: no.
  migration: no. mock: yes (small: role picker, add to the `streams-and-images` pass).
- 22.9 Model fallback: a pinned model that is unavailable or brand-new falls back to a named second model instead of failing;
  light steps (titles, summaries) use a small model. `src/native/chat-starter.ts`, `src/native/on-device.ts`. M. after: 22.2.
  flag: no. migration: no. mock: no.

Spec 12, `/` list from the daemon

- 12.1 [ready] `GET /native/sessions/<id>/commands` (built-in `/compact` first, then skills and plugins); `/compact [text]` runs
  Compact; a busy Codex chat queues instead of 409. `src/native/server.ts`, `src/native/host.ts`, `src/native/compact.ts`.
  M. after: none. flag: no. migration: no. mock: no.
- 12.2 Mac draws the daemon list; delete disk scan and `slash_commands` parsing. `SessionDetailView.swift`,
  `ComposerPicker.swift`, `NativeHostClient.swift`. S. after: 12.1. flag: no. migration: no. mock: no.

Spec 14, cursors

- 14.1 [ready] Hand cursor from the shared styles (every custom `ButtonStyle`, tappable-row, pill, chip modifier) and the
  source-scan test. `PointerHand.swift`, shared style files. M. after: none. flag: no. migration: no. mock: no.
- 14.2 [ready] Chat text view sets the cursor from tracking (link run hand, text I-beam) incl. file paths, chips, bare URLs.
  `SelectableText.swift`, `SqueakMarkup`. M. after: none. flag: no. migration: no. mock: no.
- 14.3 Room author names and avatars and the rest of the known cases covered by the scan. `Room/RoomFlatRows.swift`.
  S. after: 14.1. flag: no. migration: no. mock: no.

Spec 15, image chips

- 15.1 [ready] One `ImageChip`: click opens `openPondItem(.image(path))` deduped by path, from sent prompt, pending composer image
  and shown-image cards; no Quick Look for images. `InlineChips.swift`, `ArtifactViewer.swift`. M. after: none. flag: no.
  migration: no. mock: no.
- 15.2 Hover preview popover after about 300 ms (240 pt, name and pixel size). `InlineChips.swift`. S. after: 15.1, 14.1.
  flag: no. migration: no. mock: yes (`docs/mocks/2026-11-30/streams-and-images`).

Spec 23, UI polish

- 23.1 [ready] One `TitleBarInset` value read by every page's top bar; delete the six local formulas. `WorkbenchCentre.swift`,
  `ArtifactViewer.swift`, `CanvasViewer.swift`, `PondHome.swift`. M. after: none. flag: no. migration: no. mock: no.
- 23.2 Eased pond wash from the window top, spanning centre and rail; `duckTop` uses the same curve. `Ponds/PondWash.swift`
  (Core), `WorkbenchCentre.swift`. M. after: 23.1. flag: no. migration: no. mock: no.

Spec 23, further items

- 23.3 [ready] "Powered by Flotilla": single-colour Flotilla logo SVG in `brand/logo/` with a provenance note, one
  `PoweredByFlotilla` view on Sharing and People, the Invite sheet footer and the web's shared-Pond footer; remove the
  "· Flotilla" suffix (`PondRoles.swift:3`, `PondOwnThreads.swift:28`). `brand/logo/`, `Ponds/PondRoles.swift`,
  `Ponds/PondOwnThreads.swift`, `webapp/src/pond`. M. after: none. flag: no. migration: no. mock: no.
- 23.4 [ready] "Can Ducks check their work here?": daemon finds tests, lint or a run script and `/state` carries the hint per Pond
  ("No tests found" otherwise). `src/native/server.ts`, `src/fleet/hook-ingress.ts`. S. after: none. flag: no. migration: no.
  mock: no.
- 23.5 Dashboard draws the check-your-work hint. `Ponds/PondDashboard.swift`. S. after: 23.4, 22.5. flag: no. migration: no.
  mock: no.
- 23.6 [ready] Duckling rows show the current step updating in place, a step count and "last update 4s ago" turning amber after 60 s;
  expanding lists the steps. `SessionDetailView.swift`, `Policy/*` Duckling progress. M. after: none. flag: no. migration: no.
  mock: no.
- 23.7 [ready] Waits are not Ducklings ("Waiting until 3:40 · Cancel" in the composer strip) and the placeholder names the Duck
  ("Tell Roti what to do next", "Message Roti, reads it when the Duckling reports back"), never the agent. `SessionDetailView.swift`,
  `ComposerPicker.swift`. S. after: none. flag: no. migration: no. mock: no.
- 23.8 A Duckling opens its steps as a read-only popover with Stop for that Duckling (swaps to `.popout` in 09.1).
  `SessionDetailView.swift`, `src/native/ducklings.ts`. M. after: 23.6. flag: no. migration: no. mock: no.

Spec 20, Heresay

- 20.1 [ready] Heresay Swift package 0.2.49 to 0.2.55 in `macos/Package.resolved` only; `npx heresay check` clean. S. after: none.
  flag: no. migration: no. mock: no.
- 20.2 `npx -y heresay@latest connect --update`, agent files in their own commit. S. after: 20.1. flag: no. migration: no.
  mock: no.

Spec 07, Duck limits (pulled forward from phase 2: owner bug, nothing waits on it)

- 07.8 [ready] Joining an existing Stream never counts against any limit; the hourly new-Stream limit (`LIMITS.streamsPerHour`,
  `agent-tools.ts:483`) goes; 4 Streams per Duck and 24 per Pond stay ("leave one first"); test: join after 5 creates
  succeeds. `src/native/agent-tools.ts`. S. after: none. flag: no. migration: no. mock: no.

Spec 24, acceptance

- 24.1 Phase 1 release, then the owner checks the 22, 12, 14, 15, 23, 20 and Duck-limits cases on the real Pond (StuTalk). S. after:
  22.6, 22.9, 12.2, 14.3, 15.2, 23.2, 23.8, 07.8, 20.2. flag: no. migration: no. mock: no.

### Phase 2: Foundations (01, 02, 13, 03, 07, 06; plus 21.6)

Spec 01, chat status

- 01.1 `ChatStatus` in `src/shared/chat-status.ts`: `classify` and `rollup`, one table test each. M. after: none. flag: no.
  migration: no. mock: no.
- 01.2 Daemon callers switch to it: host rows, placement, workspaces, Room, server. `src/native/host.ts`,
  `src/native/placement.ts`, `src/native/workspaces.ts`, `src/native/room.ts`, `src/native/server.ts`. L. after: 01.1.
  flag: no. migration: no. mock: no.
- 01.3 Fleet and channel consumers: one needs-you list, failures and stalls count everywhere (24 h or until opened or
  dismissed), Telegram pushes still only questions and approvals. `src/fleet/types.ts`, `src/fleet/needs-you.ts`,
  `src/fleet/attention.ts`, `src/fleet/native-phone.ts`, Telegram and Cliq. M. after: 01.1. flag: no. migration: no. mock: no.
- 01.4 `/state` and `/native/sessions` carry status on each row and the rollup on each Stream, Duck and Pond; the 24 h
  "recent" flag. `src/fleet/hook-ingress.ts`, `src/native/server.ts`, `src/native/host.ts`. M. after: 01.2, 01.3. flag: no.
  migration: no. mock: no.
- 01.5 Daemon decides notifications: one notice per needs-you transition, none when the chat is open on the Mac.
  `src/native/host.ts`, fleet notify path. M. after: 01.4. flag: no. migration: no. mock: no.
- 01.6 Mac Core decodes `ChatStatus` from fixtures; delete `NeedsYou.reason`, `StatusRollup.of`, `StreamGlyphState.of`,
  `SessionOrdering`, `ClaudeActivity`, `HostStatusMerge`; keep only the optimistic overlay. `SqueakMacCore/Policy/NeedsYou.swift`,
  `Policy/StatusRollup.swift`, `Policy/ChatMarks.swift`, `Adapters/HostStatusMerge.swift`. L. after: 01.4. flag: no.
  migration: no. mock: no.
- 01.7 Views read `status.working` and `status.needsYou`; sweep the ~91 raw state checks in 27 view files; Pin to top
  removed; source-scan test. `macos/Sources/SqueakMac/**`. L. after: 01.6. flag: no. migration: no. mock: no.
- 01.8 Mac shows daemon notices and delete `NotificationPolicy.detect`; quiet when the daemon is down.
  `Policy/NotificationPolicy.swift`, `AppModel.swift`. S. after: 01.5, 01.6. flag: no. migration: no. mock: no.
- 01.9 Web `needsYouOf` reads Duck-document status with the same reasons. `webapp/src/state`, `webapp/src/pond`. M. after: 01.4.
  flag: no. migration: no. mock: no.
- 01.10 Stalled means really stalled: a per-Duck and per-Duckling last-event clock (progress, output, tool result); `stalled` only
  after 3 minutes with no event of any kind; "Keep waiting" route. Table test: a stream of progress events stays working, 3
  minutes of silence flips to stalled. `src/shared/chat-status.ts`, `src/native/host.ts`, `src/native/ducklings.ts`. M. after:
  01.1. flag: no. migration: no. mock: no.
- 01.11 Mac strip "No progress for 3 min · Stop / Keep waiting", counted as "Stopped responding" in Needs you. `SessionDetailView.swift`,
  `Room/*`. S. after: 01.7, 01.10. flag: no. migration: no. mock: no.

Spec 02, Pond standing

- 02.1 `standingOf` and `can(action)` over `decide`, matrix test (Host Mac x role x policy x override x action); unknown
  role is Viewer; ADR 0006 updated. `src/flotilla/standing.ts`, `src/shared/pond-policy.ts`. M. after: none. flag: no.
  migration: no. mock: no.
- 02.2 Route the 59 role checks in `FlotillaService` through standing. `src/flotilla/service.ts`. L. after: 02.1. flag: no.
  migration: no. mock: no.
- 02.3 `mount.ts`, start queue, `commandRefusal` and the phone bridge use standing and `ChatStarter.plan`; remove the
  `caps` flags. `src/flotilla/mount.ts`, `src/fleet/native-phone.ts`, `src/flotilla/permissions.ts`. M. after: 02.1, 22.4.
  flag: no. migration: no. mock: no.
- 02.4 `/state` sends `me.can`, `endOffer`, `statusLine`, `counts`, `canStartHere` as required fields. `src/flotilla/mount.ts`,
  `src/fleet/hook-ingress.ts`. S. after: 02.2. flag: no. migration: no. mock: no.
- 02.5 `Quota(limit, windowMs, now).take(key)` replacing `takeStartSlot`, `takeArtifactSlot`, `RoomSync.takeSlot`,
  `deviceAdds`; limits table in `docs/ponds.md`. `src/utils/quota.ts`, `src/flotilla/room-sync.ts`. M. after: none. flag: no.
  migration: no. mock: no.
- 02.6 Mac `PondChrome` built once from daemon fields; delete `PondCan.roleDefault` and the 12 `PondCan(role:)` sites;
  unknown role draws as Viewer; source scan. `SqueakMacCore/Ponds/*`, 7 role-comparing views. L. after: 02.4. flag: no.
  migration: no. mock: no.
- 02.7 Web uses `canOf` with the real member id and the Mac's wording. `webapp/src/pond/parts.tsx`, `webapp/src/pond/Pond.tsx`.
  S. after: 02.4. flag: no. migration: no. mock: no.
- 02.8 Relay `pond-access` module owning invite, join, leave, remove, delete-pond, revoke in one idempotent order;
  `handler.js` calls it. `squeak_relay/people.js`, new `pond-access.js`, `handler.js`. L. after: none. flag: no. migration: no.
  mock: no.
- 02.9 `acctponds` shrinks to a per-account pointer; people tables always on (drop the `SQUEAK_PEOPLE_TABLES` switch).
  `squeak_relay/people-datastore.js`, `people-memory.js`, `handler.js`. M. after: 02.8. flag: no. migration: yes (relay data;
  deploy relay first, reconcile on read). mock: no.
- 02.10 Remove old Mac invite aliases and git-ignored `client/` residue; relay is the floor, wording in ADR 0006.
  `cloud/catalyst-relay/client`, `macos` invite routes. S. after: 02.3, 02.6. flag: no. migration: no. mock: no.

Spec 13, Ask the Owner

- 13.1 `decide` returns `{ refused, askable }` for grantable actions; `me.can` carries it; `startDucks: members-approval`
  becomes `room`. `src/shared/pond-policy.ts`, `src/flotilla/standing.ts`. M. after: 02.1. flag: no. migration: yes (Ponds on
  `members-approval` set to `room`, guarded by `host_migrations`). mock: no.
- 13.2 `access-request` and `access-answer` command documents (sealed); Host Mac turns a request into an Owner-only ask
  item; Allow once replays through `decide` with a one-time grant; Always allow writes the override; Decline and 24 h
  rule; Withdraw; one open request per person per action; requests and answers carry an idempotency key. `src/flotilla/service.ts`, `src/flotilla/mount.ts`,
  `src/remote/pond-room.ts`, `src/native/room.ts`. L. after: 13.1, 02.5, 02.8, 03.1, 21.6. flag: no. migration: no. mock: no.
- 13.3 Relay holds a request while the Owner's Mac is offline; delivered on reconnect; Member sees "will see this when
  their Mac is back". `squeak_relay/handler.js`, `room-cloud.js`. M. after: 13.2. flag: no. migration: no. mock: no.
- 13.4 Mac: **Ask <Owner>** on every askable refusal, "Asked · waiting" with Withdraw, Needs-you item with notification
  (Allow once, Decline, Open), Always allow in app only. `Ponds/*`, `Room/*`, `AppModel.swift`. L. after: 13.2, 01.7.
  flag: no. migration: no. mock: yes (`docs/mocks/2026-11-30/ask-the-owner`).
- 13.5 Web: Owner sees and answers requests; Member control states. `webapp/src/pond`. M. after: 13.2, 02.7. flag: no.
  migration: no. mock: yes (same mock).
- 13.6 Audit line: Always allow leaves one quiet Room line ("Sibhi let Asha start Ducks") through RoomVoice; Allow once leaves none.
  `src/native/room.ts`, `src/flotilla/service.ts`. S. after: 13.2. flag: no. migration: no. mock: no.
- 13.7 Typed asks with urgency: every ask item (Duck question, access request) carries a format (yes/no, choices, free text) and an
  urgency (now, whenever); the Duck's ask tool takes both; Needs you sorts by urgency; only urgent asks notify. `src/shared/pond-wire.ts`,
  `src/native/agent-tools.ts`, `src/fleet/needs-you.ts`, `src/native/room.ts`. M. after: 13.2, 01.5, 03.1. flag: no. migration:
  no. mock: no.
- 13.8 Mac and web draw choices as one-tap buttons and sort Needs you by urgency (the popout and phone read the same order).
  `Ponds/*`, `Room/*`, `webapp/src/pond`. M. after: 13.7, 01.7, 02.7. flag: no. migration: no. mock: yes (same
  `ask-the-owner` mock; add urgency and choice states).

Spec 21, early piece (13.2 needs it)

- 21.6 Idempotency keys on commands: a client key field on every command document and relay request, a daemon ledger
  (`idempotency_keys`, additive table) so a retry after a Mac wakes is a no-op (never two Ducks); relay passes the key through.
  `src/shared/pond-wire.ts`, `src/flotilla/service.ts`, `src/native/store.ts`, `squeak_relay/handler.js`. L. after: 03.1. flag: no.
  migration: yes (additive table; relay deploys first). mock: no.

Spec 03, shared wire shapes

- 03.1 `src/shared/pond-wire.ts` (`Role`, `InviteState`, `TaskState`, `ThreadState`, id and email normalising; also `access-request`/`access-answer`, the idempotency `key`, `author`, ask `format` and
  `urgency`, Task `paused`) plus
  generated `kinds.json` and `ids.js` for the relay. `src/shared/pond-wire.ts`, `squeak_relay/kinds.json`. M. after: none.
  flag: no. migration: no. mock: no.
- 03.2 `src/shared/pond-documents.ts` readers and writers for every cloud document; web imports them and its twins go.
  `webapp/src/pond/room-format.ts`, `webapp/src/pond/duck-format.ts`, `src/flotilla/*`. L. after: 03.1. flag: no. migration: no.
  mock: no.
- 03.3 Relay `kinds` module derives feed, Pond, write-scope and relay-owned sets; `relay-keys`; one id regex, email
  normaliser and invite TTL. `squeak_relay/feed.js`, `client-gate.js`, `handler.js`. M. after: 03.1. flag: no. migration: no.
  mock: no.
- 03.4 One sealing implementation in `src/shared` for daemon and web. `src/flotilla/crypto.ts`, `src/shared/member-box.ts`,
  `src/shared/box.ts`. M. after: none. flag: no. migration: no. mock: no.
- 03.5 Fake relay moves to `webapp/test/` and the scenario suite runs against fake and live relay. `webapp/src/relay/fake.ts`.
  M. after: 03.3. flag: no. migration: no. mock: no.

Spec 07, small shared pieces

- 07.1 `writeJsonAtomic` and `readJson(file, schema)` in `src/utils/`; adopt in fleet (8). `src/utils`, `src/fleet`. M.
  after: none. flag: no. migration: no. mock: no.
- 07.2 Adopt in the 9 voice stores and remaining TS blocks. `src/voice`. S. after: 07.1. flag: no. migration: no. mock: no.
- 07.3 Mac's 13 voice atomic-write blocks to one helper. `SqueakMacCore` voice stores. M. after: none. flag: no.
  migration: no. mock: no.
- 07.4 One injected `Git` (`run(cwd, args, {timeout})`) replacing about 10 wrappers. `src/native/git-actions.ts`,
  `git-pond.ts`, `src/fleet`. M. after: none. flag: no. migration: no. mock: no.
- 07.5 One `pondOf(session)` by realpath folder, never by name, replacing both `projectOfSession`s and `projectIdOf`.
  `src/native/placement.ts`, `src/native/server.ts`. M. after: 07.4. flag: no. migration: no. mock: no.
- 07.6 Shared constants: `voice-constants.ts` (speech rate, PIN, hold timings), invite TTL, the recent window. `src/voice`,
  `src/flotilla`. S. after: 01.1, 03.1. flag: no. migration: no. mock: no.
- 07.7 One stop-word list and tokenizer for decider and Tasks; one `cleanSummary`. `src/native/decider.ts`,
  `src/native/room-tasks.ts`. S. after: none. flag: no. migration: no. mock: no.
- 07.9 One `limits` module owns every limit a Duck can hit; each refusal says what to do ("leave a Stream first", "wait until
  3:40"); the same refusal twice stops retries and tells the person in one line; messages, starts and images go through
  `Quota`. `src/native/limits.ts` (new), `src/native/agent-tools.ts`, `src/native/room.ts`. M. after: 07.8, 02.5. flag: no.
  migration: no. mock: no.

Spec 06, residue

- 06.1 Rename `conductor*` to `hostSessionId` and neutral names in `fleet/`, phone wire keeps old names as aliases.
  `src/fleet/**`, `src/shared/shapes.ts`. L. after: 01.3, 02.3, 07.5. flag: no. migration: no. mock: no.
- 06.2 Same rename in `native/` and Mac Core; fixtures regenerated, both suites run. `src/native/**`, `SqueakMacCore/**`. L.
  after: 06.1. flag: no. migration: no. mock: no.
- 06.3 Move add-on-only code into `addons/conductor/` (`workspace-priority`, `branch-name`, `ClaudeCodeAdapter`, Terminal
  replier, Cowork, liveness); test lists every `src/` module add-ons import. `src/utils`, `src/fleet`, `addons/conductor`.
  M. after: 06.1. flag: no. migration: no. mock: no.
- 06.4 Conductor specials leave `HostSession` and core Mac views (composer asks for a place kind). `SqueakMacCore`,
  `SqueakMac`. M. after: 06.2, 01.7. flag: no. migration: no. mock: no.
- 06.5 Firebase leaves Ponds and cloud code (`legacyRelay`, `location: unknown`, wording). `src/flotilla`, `src/cloud`. M.
  after: 02.2. flag: no. migration: no. mock: no.
- 06.6 Mac drops every "older daemon" fallback and `NativeStatus` legacy normalisation (about 177). `SqueakMacCore/**`,
  `AppModel*.swift`. L. after: 01.7, 02.6, 12.2. flag: no. migration: no. mock: no.
- 06.7 Remove QR and code pairing, `ROOM_READ_KINDS`. `src/remote`, `squeak_relay`, `macos`. S. after: 02.9. flag: no.
  migration: no. mock: no.
- 06.8 Rename the Home Assistant voice "addon" constants and `src/voice/addon-*` to "gateway". `src/voice`. S. after: none.
  flag: no. migration: no. mock: no.
- 06.9 Delete one-shot migrations, `session_ducks`, `SQUEAK_CLEAN_START`, the `repair` plan that an earlier release already
  ran (guarded by `host_migrations`); check `api-wait.ts` trigger rate and decide. `src/native/store.ts`,
  `src/flotilla/clean-start.test.ts`, `repair.ts`. M. after: none. flag: no. migration: yes (removal; verify each ran in a
  shipped release). mock: no.
- Date-gated, not scheduled here: `CLIQ_KEY` removal 2027-03-01 and the `/token` forward once no Mac needs it.

Spec 24, acceptance

- 24.2 Phase 2 release; owner checks invite, join on web, permissions, Delete Pond, the status cases (#141-#144), a long Duckling run never
  reading as stuck, Duck limits, and Ask the Owner. S. after: 13.5, 13.8, 02.10, 01.9, 01.11, 03.5, 06.9, 07.9. flag: no. migration: no. mock: no.

### Phase 3: Ducks and Streams (08, 11, 21 part 1, 16)

Spec 08, duck lifecycle

- 08.1 Daemon `open` flag is the tab; remove `retireIdleDucks` and `idle-closer.ts`; Closed keeps its name, stays on the
  roster, decider may choose it, hand-offs allowed, being given work opens it. `src/native/room.ts`, `src/native/store.ts`,
  `src/native/placement.ts`, `src/native/agent-tools.ts`, `src/native/idle-closer.ts`. L. after: 01.4. flag: no. migration: yes
  (Closed Ducks recover their names; one guarded `host_migrations` step; `native.db` backed up first). mock: no.
- 08.2 A Closed Duck's question shows in the Room and Needs you without opening its tab; Members open a Duck chat as a
  page without changing the flag. `src/native/room.ts`, `src/native/host.ts`. M. after: 08.1. flag: no. migration: no. mock: no.
- 08.3 Mac tab bar draws the daemon's Open Ducks; closing and opening a tab sends `open`; delete the Mac-only Duck tab list
  (file and item tabs keep theirs). `AppModel+Ducks.swift`, `AppModel.swift`, tab strip views. L. after: 08.1. flag: no.
  migration: no. mock: no.
- 08.4 Roster shows Closed Ducks dimmed; Duck headings use the Duck's name; web matches. `Room/RoomFlatRows.swift`,
  `webapp/src/pond`. S. after: 08.1. flag: no. migration: no. mock: no.
- 08.5 Stop: ends the Duck's current turn and its Ducklings; a Task it holds stays held and reads "Stopped by Sibhi" until
  someone continues or drops it; pending Tasks have the same stated rule. `src/native/host.ts`, `src/native/room-tasks.ts`,
  `src/native/ducklings.ts`. M. after: 08.1. flag: no. migration: no. mock: no.
- 08.6 Mac and web draw "Stopped by Sibhi" on the Task card with Continue and Drop. `Room/*`, `webapp/src/pond`. S. after:
  08.5, 03.2. flag: no. migration: no. mock: no.

Spec 11, Streams in the sidebar

- 11.1 `PondStreams` module: `streamsOf` from git working copies, `duck_streams` and spec 01's rollup; `join`, `leave`,
  `onMergedOrRemoved`. `src/native/pond-streams.ts` (new), `src/native/git-pond.ts`, `src/native/store.ts`. M. after: 01.1.
  flag: no. migration: no. mock: no.
- 11.2 `duck_streams` the only membership: remove the `placeOf` fallback and `ducks.workspace_id`; record implied
  memberships once. `src/native/room.ts`, `src/native/store.ts`. M. after: 11.1, 08.1. flag: no. migration: yes
  (`host_migrations`, backup first). mock: no.
- 11.3 `/state` carries `pond.streams` per Pond; change events on join, leave, working copy appears or goes, merge, status.
  `src/native/server.ts`, `src/fleet/hook-ingress.ts`. M. after: 11.1, 01.4. flag: no. migration: no. mock: no.
- 11.4 Mac sidebar: Main then Streams by activity, one mark slot, "Which Duck?" popout with "New Duck in this Stream",
  non-Git Pond opens its Room; delete the Mac's own grouping. `SqueakMac/Sidebar*`, `Ponds/*`, `AppModel.swift`. L. after:
  11.3, 22.5. flag: no. migration: no. mock: yes (`docs/mocks/2026-11-30/streams-and-images`).
- 11.5 Stream setup file: a shared file in the Pond's repository (branch naming, files to copy into a new Stream such as
  `.env.example`, setup commands) plus an uncommitted per-Mac override; reader and merge rule, file name fixed in the slice.
  `src/native/stream-setup.ts` (new), `src/native/git-pond.ts`. M. after: 11.1. flag: no. migration: no. mock: no.
- 11.6 A new Stream runs the setup file on its Mac (copies, then commands, under the Duck's own approvals); any Mac, including a
  Member's later, sets up a Stream by itself. `src/native/pond-streams.ts`, `src/native/agent-tools.ts`. L. after: 11.5, 11.2.
  flag: no. migration: no. mock: no.

Spec 16, Room and Duck chats (runs before 21)

- 16.1 Remove `send_to_chat`; an @mention in `post_to_room` reaches the Duck's chat as a message from the Room with a link,
  reply goes back; keep `list_chats` and `read_chat`. `src/native/agent-tools.ts`, `src/native/room.ts`. M. after: 08.1.
  flag: no. migration: no. mock: no.
- 16.2 `RoomTrace`: a direct turn that changed something (edit, push, shown artifact) writes one collapsed plain-words
  line, coalesced within 30 minutes per Duck and person, names the sender, none for a solo one-Duck Pond or private Duck;
  uses today's writer and RoomVoice. `src/native/room-trace.ts` (new), `src/native/room.ts`, `src/native/room-finish.ts`.
  L. after: 16.1. flag: no. migration: no. mock: no.
- 16.3 `start_chat` follows `startDucks` and posts "Upma started Kiwi to check the tests". `src/native/agent-tools.ts`. S.
  after: 22.4, 02.3, 16.1. flag: no. migration: no. mock: no.
- 16.4 Wake rule: Ducks wake only on an @mention, the decider's pick or a change to their own Task; a direct chat never
  makes a Task. `src/native/room.ts`, `src/native/decider.ts`, `src/native/room-tasks.ts`. M. after: 16.1. flag: no.
  migration: no. mock: no.
- 16.5 Mac and web draw trace lines collapsed with Details to the turn; Duck-to-Duck lines collapsed by default.
  `Room/RoomFlatRows.swift`, `webapp/src/pond`. M. after: 16.2, 03.2. flag: no. migration: no. mock: yes
  (`docs/mocks/2026-11-30/room`).
- 16.6 Wake cap: Ducks waking each other with no person in between stop after 8 in a row; the Room shows "Ducks paused,
  waiting for a person"; a person's message resumes. `src/native/room.ts`, `src/native/conversation.ts`. S. after: 16.4. flag: no.
  migration: no. mock: no.

Spec 21, one conversation, part 1

- 21.1 `Conversation` module with the one routing table (thread reply to that thread's Duck, @mention to the named Duck,
  work-like message to the decider, else nobody) taking over mention delivery; table test over every case. `src/native/conversation.ts`
  (new), `src/native/room.ts`, `src/native/room-tasks.ts`. M. after: 16.1, 16.4. flag: no. migration: no. mock: no.
- 21.7 Idempotency on Room actions: posts, reactions, Task actions and Ask answers carry the client key; Mac and web attach it
  and reuse it on retry. `src/native/room.ts`, `src/flotilla/room-sync.ts`, `Room/*`, `webapp/src/pond`. M. after: 21.6, 21.1.
  flag: no. migration: no. mock: no.
- 21.8 `author` as a field on every chat item (messages, steers, approvals), never as text; stored in `native.db`. `src/native/host.ts`,
  `src/native/store.ts`, `src/shared/pond-wire.ts`. M. after: 03.1, 21.1. flag: no. migration: yes (additive column; old items
  read as unknown author). mock: no.
- 21.9 Mac and web read `author`; no parsing of "Asha (in the thread):" prefixes. `SqueakMacCore/**`, `SessionDetailView.swift`,
  `webapp/src/pond`. M. after: 21.8, 01.7. flag: no. migration: no. mock: no.
- 21.10 Pure `routeIncoming(message, turn)` rule: a message to a working Duck steers, queues, stops or is dropped, by who sent it and
  who started the turn; table test of every case. `src/native/route-incoming.ts` (new). M. after: 21.8. flag: no. migration: no.
  mock: no.
- 21.11 Wire it into the host: queue store, withdraw, edit and promote-to-steer routes. `src/native/host.ts`, `src/native/server.ts`,
  `src/native/conversation.ts`. L. after: 21.10, 12.1. flag: no. migration: no. mock: no.
- 21.12 Mac and web show queued messages with Withdraw, Edit, Send now. `SessionDetailView.swift`, composer, `webapp/src/pond`. M.
  after: 21.11, 21.9. flag: no. migration: no. mock: yes (small: queued chip and its menu).
- 21.13 Ducklings never exceed their Duck: same or fewer permissions, no questions to people (they surface through the Duck), no
  Ducklings of their own. `src/native/ducklings.ts`, `src/native/agent-tools.ts`. M. after: none. flag: no. migration: no. mock: no.

Spec 24, acceptance

- 24.3 Phase 3 release; owner checks Closed equals tab closed, nothing closes on a timer, Streams live, trace lines, no
  stray Stream lines, Stop, Stream setup, queued messages. S. after: 08.4, 08.6, 08.3, 11.4, 11.6, 16.5, 16.6, 21.1, 21.7, 21.9, 21.12, 21.13. flag: no. migration: no. mock: no.

### Phase 4: Room (17, 18, 19, 21 part 2)

Spec 17, cards (flag `room-cards`, on for the owner's Mac first)

- 17.1 `RoomCard` shape in `src/shared/pond-documents.ts`, RoomVoice `check(card)` per field, `card` JSON column on
  `room_posts` with `text` kept as plain rendering. `src/shared/pond-documents.ts`, `src/native/store.ts`,
  `src/native/room.ts`. M. after: 03.2. flag: yes. migration: yes (additive column; old prose posts still render).
  mock: no.
- 17.2 `post_to_room` takes `headline`, `status`, `points[]`, `forYou`, `details`; rejects prose and over-long fields with
  a rewrite reason. `src/native/agent-tools.ts`. M. after: 17.1, 16.1. flag: yes. migration: no. mock: no.
- 17.3 Model-written lines (finish, direct-chat trace, hand-off summary) produce cards, regenerate once on a failed parse.
  `src/native/room-finish.ts`, `src/native/room-handoff-summary.ts`, `src/native/room-trace.ts`. M. after: 17.1, 16.2.
  flag: yes. migration: no. mock: no.
- 17.4 Stop posting Stream set-up/leave and progress lines; keep small Task-state lines. `src/native/room.ts`,
  `src/native/ducklings.ts`. S. after: 11.4. flag: no. migration: no. mock: no.
- 17.5 Mac card view with Details opening `full_body`; old posts as text. `Room/*`, `PondRoomView.swift`. M. after: 17.1.
  flag: yes. migration: no. mock: yes (`docs/mocks/2026-11-30/room`).
- 17.6 Web renders the same card fixture. `webapp/src/pond`. M. after: 17.1, 03.2. flag: yes. migration: no. mock: yes.

Spec 18, Room polish (all Mac slices touch the Room views; run in order)

- 18.1 Floating hover pill top-right that never moves rows, 5-minute grouping, hover time, first-of-group time, Duck name
  headings; `RoomRowPlan` layout test. `Room/RoomFlatRows.swift`. M. after: 17.5. flag: no. migration: no. mock: yes.
- 18.2 Findings 1 and 2: loading skeleton, failed state with Try again, older-pages spinner; plain first-run and failure copy.
  `PondRoomView.swift`. M. after: 18.1. flag: no. migration: no. mock: yes.
- 18.3 Findings 3 and 4: stable per-person tint and "You" treatment; mention picker empty state and inline mention chip.
  `PondRoomView.swift`, composer. M. after: 18.2. flag: no. migration: no. mock: yes.
- 18.4 Findings 5, 6, 7: failed row with Retry, "Waiting for <Owner>'s Mac", always-on jump-to-latest with count, unread
  divider both sides. `PondRoomView.swift`. M. after: 18.3. flag: no. migration: no. mock: yes.
- 18.5 Findings 8 and 9: only name, avatar and explicit Open chat act; keyboard focus reveals the bar; VoiceOver actions.
  `Room/RoomFlatRows.swift`. S. after: 18.4. flag: no. migration: no. mock: no.
- 18.6 Findings 10, 11, 12, 20: `Theme` tokens in light mode, one card width and inset, one alignment, real buttons, type
  scale and `Radius` tokens. `Room/*`, `Theme`. M. after: 18.5. flag: no. migration: no. mock: yes.
- 18.7 Findings 13 to 17: Task card wording and Drop undo, plain place wording, ask-card "Sent to Pixel" and failure
  restore, retry tile, inline Show more, locale times. `Room/*`. M. after: 18.6. flag: no. migration: no. mock: no.
- 18.8 Web parity, part 1: shared wording tables, mentions, reply, raw "Task: working" text gone. `webapp/src/pond`. M.
  after: 17.6, 18.1. flag: no. migration: no. mock: no.
- 18.9 Web parity, part 2: attachments, unread, jump to latest. `webapp/src/pond`. M. after: 18.8. flag: no. migration: no.
  mock: no.

Spec 19, collaborative Room (flag `threads`)

- 19.1 Data: `replyTo`/`threadOf`, `reactions`, `editedAt`, `deletedAt` on posts (a Task's thread id is its card post);
  shapes, store, relay kinds. `src/shared/pond-documents.ts`, `src/native/store.ts`, `squeak_relay/kinds.json`. L. after:
  17.1, 03.3. flag: yes. migration: yes (additive columns; Room cards and threads migration listed in PLAN). mock: no.
- 19.2 Task updates, hand-offs and questions post into the Task's thread; the card shows latest state and reply count;
  👀 and ✅ reactions replace "took it" lines; RoomVoice on thread posts. `src/native/room-tasks.ts`, `src/native/room.ts`.
  L. after: 19.1, 21.1. flag: yes. migration: no. mock: no.
- 19.3 Relay: per-person `readUpTo` (private) and short-lived presence and typing signals. `squeak_relay/handler.js`,
  `live/hub.js`, `live/fanout.js`. L. after: 03.3, 02.8. flag: yes. migration: no. mock: no.
- 19.4 Edit and delete your own posts ("(edited)", "Message deleted"); a Duck sees an edit only when mentioned in it.
  `src/native/room.ts`, `src/flotilla/room-sync.ts`. M. after: 19.1. flag: yes. migration: no. mock: no.
- 19.5 Mac thread side panel, "3 replies" line, reactions (six plus picker). `Room/*`. L. after: 19.2, 18.6. flag: yes.
  migration: no. mock: yes (`docs/mocks/2026-11-30/room`).
- 19.6 Mac presence avatars and typing ("Asha is typing…", "Upma is working on it…"). `Room/*`. M. after: 19.3, 19.5.
  flag: yes. migration: no. mock: yes.
- 19.7 Mac unread: "New" divider and count from `readUpTo`, sidebar Pond unread count (not red), @mention highlight and
  notification (daemon on the Owner's Mac, relay notice for Members). `Room/*`, `AppModel.swift`, `src/native/room.ts`. L.
  after: 19.3, 18.4. flag: yes. migration: no. mock: yes.
- 19.8 Mac date dividers, ⌘F search across messages and Tasks, file and image thumbnail chips. `Room/*`. M. after: 19.5.
  flag: yes. migration: no. mock: yes.
- 19.9 Web: threads panel and reactions. `webapp/src/pond`. M. after: 19.2, 18.9. flag: yes. migration: no. mock: yes.
- 19.10 Web: presence, typing, unread, mention notice. `webapp/src/pond`. M. after: 19.3, 19.9. flag: yes. migration: no.
  mock: yes.
- 19.11 `notifiedUpTo` per person beside `readUpTo`, so a mention notifies once across Mac, web and phone. `squeak_relay/handler.js`,
  `src/native/room.ts`. M. after: 19.3. flag: yes. migration: no. mock: no.
- 19.12 Task documents: the card lists plan, research notes, Pads and Changes beside its Ducks (daemon list, `task.documents`).
  `src/native/room-tasks.ts`, `src/shared/pond-documents.ts`. M. after: 19.2. flag: yes. migration: no. mock: no.
- 19.14 Notification choices per person: mentions, Needs you, my Tasks finishing, any Task finishing (defaults: mentions, Needs you, my
  Tasks); the daemon filters notices by them. `src/native/host.ts`, `src/native/room.ts`, relay notice. M. after: 01.5, 19.11.
  flag: yes. migration: no. mock: no.
- 19.15 Mac Settings section for those choices; web notices follow the same choice. `SqueakMac/Settings*`, `webapp/src/pond`. S. after:
  19.14. flag: yes. migration: no. mock: yes (small: Settings rows).
- 19.16 Task folder (plans, notes, findings, deliverables) any Duck on the Task reads and adds to, through Duck tools; the card
  shows it as Files. `src/native/room-tasks.ts`, `src/native/agent-tools.ts`. L. after: 19.2. flag: yes. migration: no. mock: no.
- 19.17 A Task that fails 3 times becomes needs-you; `paused` Task state with Pause and Resume routes. `src/native/room-tasks.ts`,
  `src/native/host.ts`. M. after: 19.2, 01.4. flag: yes. migration: no. mock: no.
- 19.18 Mac and web draw the Task's failure state, Pause, Resume and Files on the card. `Room/*`, `webapp/src/pond`. M. after: 19.17,
  19.16, 19.5. flag: yes. migration: no. mock: yes (`docs/mocks/2026-11-30/room`, add the states).

Spec 21, one conversation, part 2 (needs 19.1; routing table is 21.1)

- 21.2 `threadId` on Duck chat messages; a Duck turn's cards, questions and answers mirror into the active thread; thread
  reply goes to the Task's holder, to the new holder after hand-off. `src/native/conversation.ts`, `src/native/host.ts`,
  `src/native/room-tasks.ts`. L. after: 21.1, 19.2. flag: yes. migration: no. mock: no.
- 21.3 A direct message to a Duck on a Task shows in the thread credited to its sender; untasked direct work gets a thread
  rooted at its trace line. `src/native/conversation.ts`, `src/native/room-trace.ts`. M. after: 21.2, 16.2. flag: yes.
  migration: no. mock: no.
- 21.4 Mac Task dividers in the Duck's chat linking to the thread; "Open Pixel's chat" and "View in Room" zoom links.
  `SessionDetailView.swift`, `Room/*`. M. after: 21.2, 19.5. flag: yes. migration: no. mock: yes.
- 21.5 Web zoom links. `webapp/src/pond`. S. after: 21.2, 19.9. flag: yes. migration: no. mock: no.
- 21.14 Plan-first Tasks: the Duck posts a short plan card in the Task thread and works only after a person approves; the decider
  picks plan-first for big or risky Tasks (many files, touching Main); the mode switches on the card. `src/native/room-tasks.ts`,
  `src/native/decider.ts`, `src/native/conversation.ts`. L. after: 21.2, 17.1. flag: yes. migration: no. mock: no.
- 21.15 Mac and web draw the plan card with Approve plan and the mode switch. `Room/*`, `webapp/src/pond`. M. after: 21.14, 19.9.
  flag: yes. migration: no. mock: yes (`docs/mocks/2026-11-30/room`, add the plan card).
- 21.16 Before a Duck compacts, hands off or restarts on another Mac it writes decisions and open questions into the Task thread;
  `/state` carries a context percentage per Duck. `src/native/host.ts`, `src/native/compact.ts`, `src/native/room-handoff-summary.ts`. L.
  after: 21.2. flag: yes. migration: no. mock: no.
- 21.17 Duck header shows the context meter ("context 72%"). `SessionDetailView.swift`. S. after: 21.16, 01.7. flag: yes.
  migration: no. mock: yes (small: header meter).

Spec 24, acceptance

- 24.4 Phase 4 release (flags on for the owner's Mac first); owner checks cards, threads, reactions, pill placement,
  grouping, unread, notification choices, plan-first, Pause. Then flags on for everyone. S. after: 19.10, 19.15, 19.18, 18.9, 21.5, 21.15, 21.17, 17.4. flag: yes. migration: no. mock: no.

### Phase 5: Tools, Canvas and desk (09, 10, 25, 27; plus 19.13 and 21.18)

Spec 09, popouts

- 09.1 `ToolHost` view and the one `.popout` presentation with preview and Expand-to-tab; popout closes on outside click.
  `WorkPane/WorkPaneRail.swift`, `WorkbenchCentre.swift`. L. after: 23.1. flag: no. migration: no. mock: yes
  (`docs/mocks/2026-11-30/popouts-and-memory`).
- 09.2 Changes, Files, Artifacts and Tasks move to popout-then-tab; Tasks keep "Open Duck". `WorkPane/*`, `Ponds/*`. M.
  after: 09.1. flag: no. migration: no. mock: yes.
- 09.3 Terminal session owned by a store; popout and Expand move the same process; side pane deleted.
  `WorkPane/WorkPanePane.swift`, Terminal store. L. after: 09.1. flag: no. migration: no. mock: yes.
- 09.4 PDFs and documents open in Squeak's viewer instead of Quick Look. `ArtifactViewer.swift`, `InlineChips.swift`. S.
  after: 09.2, 15.1. flag: no. migration: no. mock: no.

Spec 10, Memory

- 10.1 Entries carry `by`, `createdAt`, `lastUsedAt`, `pinned`; per-entry list, add, edit, delete routes; people's entries
  never dropped past the caps. `src/native/pond-notebook.ts`, `src/native/store.ts`, `src/native/server.ts`. L. after: none.
  flag: no. migration: yes (existing lessons become Duck entries, authorship unknown; `host_migrations`, backup first).
  mock: no.
- 10.2 Tool renamed `remember` (old name still readable in transcripts), plain-words description. `src/native/agent-tools.ts`,
  `GLOSSARY.md`. S. after: 10.1. flag: no. migration: no. mock: no.
- 10.3 `memory.unseen` per person in `/state` and `me.can` `edit-memory` (Owner only). `src/native/server.ts`,
  `src/flotilla/standing.ts`. M. after: 10.1, 02.4. flag: no. migration: no. mock: no.
- 10.4 Mac Memory list (add field, edit in place, delete, empty state, rail dot) inside the popout. `Ponds/PondNotebookSection.swift`,
  `WorkPane/*`. M. after: 10.3, 09.1. flag: no. migration: no. mock: yes.
- 10.5 Web Memory list (read only for Members). `webapp/src/pond`. S. after: 10.3. flag: no. migration: no. mock: yes.
- 10.6 Instruction files: nested `AGENTS.md` and `CLAUDE.md` load when a Duck works in that folder, with a size cap; the person's
  request in the moment outranks standing rules. `src/native/thread-context.ts`, `src/native/agent-tools.ts`. M. after: none.
  flag: no. migration: no. mock: no.

Spec 21 and 19, parts that need Memory and popouts

- 21.18 Before compaction or hand-off a Duck also writes lasting lessons into Memory through `remember`. `src/native/compact.ts`,
  `src/native/agent-tools.ts`. S. after: 21.16, 10.2. flag: no. migration: no. mock: no.
- 19.13 Task card documents (19.12) each open as a popout, plus the comment counter ("3 of 5 resolved"). `Room/*`, `WorkPane/*`. M.
  after: 19.12, 09.1, 25.16. flag: yes. migration: no. mock: yes (`docs/mocks/2026-11-30/popouts-and-memory`).

Spec 25, Canvas (flag `canvas`; "Canvas · Beta" everywhere)

- 25.0 Canvas HTML mock (Pads, export sheet, page and live Pads, docked composer, Pad easter egg) in `docs/mocks/`; owner
  approves. S. after: none (phase 5 prep, start during phase 4). flag: no. migration: no. mock: it is the gate.
- 25.1 Daemon canvas format: title plus artboards of any size, no kinds in code, tool schemas, `CANVAS_LINE` or docs.
  `src/native/canvases.ts`, `src/native/thread-context.ts`, `src/native/agent-tools.ts`, `docs/ponds.md`; scan test: no kind in any schema, prompt or card. L. after: 25.0.
  flag: yes. migration: yes (existing `canvas.json` kinds dropped, artboards kept). mock: no.
- 25.2 Artboard source module: design (scripts off), page (multi-file, scripts on, viewport size), live (localhost servers a
  Duck in this Pond started, never relayed). `src/native/canvases.ts`, `src/native/canvas-sources.ts` (new). L. after: 25.1.
  flag: yes. migration: no. mock: no.
- 25.3 Mac: blank canvas with one artboard, size presets as shortcuts, rename, reorder, delete from a menu, Pad wording and
  "Canvas · Beta" on the tab title, rail popout and + New menu. `SqueakMacCore/Ponds/Canvases.swift`, `Ponds/CanvasesSection.swift`, `AppModel+Canvas.swift`. L. after: 25.1.
  flag: yes. migration: no. mock: yes.
- 25.4 Delete the hand editor: `CanvasEditor.swift`, `canvas-edit.js`, edit history and `EditMerge` in `CanvasEdit.swift`,
  the whole-HTML save route (`server.ts:1508-1553` area), `canvas-edit.test.ts`; keep artboard management and bundle,
  split by concern. `CanvasEditor.swift`, `Ponds/CanvasEdit.swift`, `src/native/server.ts`. M. after: 25.3. flag: yes.
  migration: no. mock: no.
- 25.5 Export module in the daemon: PNG, JPG, WebP, PDF, SVG, one artboard, a selection or all, 1x to 4x; golden files
  from a fixture canvas. `src/native/canvas-export.ts` (new). L. after: 25.1. flag: yes. migration: no. mock: no.
- 25.6 Export HTML (folder or ZIP) and PPTX (full-slide picture, text as notes). `src/native/canvas-export.ts`. L. after: 25.5.
  flag: yes. migration: no. mock: no.
- 25.7 `export` Duck tool and daemon route; results land as artifacts. `src/native/agent-tools.ts`, `src/native/server.ts`. M.
  after: 25.5. flag: yes. migration: no. mock: no.
- 25.8 Mac Export sheet ("Canvas · Beta") over the daemon route (Mac render path removed). `CanvasRender.swift`, `Ponds/CanvasesSection.swift`.
  M. after: 25.5, 25.3. flag: yes. migration: no. mock: yes.
- 25.9 `canvas_open` folds into `show`; Room canvas cards drop the kind and carry "Canvas · Beta". `src/native/agent-tools.ts`,
  `src/native/room-canvas-cards.test.ts`. M. after: 25.1, 17.1. flag: yes. migration: no. mock: no.
- 25.10 Page artboards on the Mac at desktop, tablet and phone viewports. `CanvasRender.swift`, `CanvasViewer.swift`. M.
  after: 25.2, 25.3. flag: yes. migration: no. mock: yes.
- 25.11 Live artboards (localhost only, refuses other URLs, reload). `src/native/canvas-sources.ts`, `CanvasViewer.swift`. M.
  after: 25.2, 25.10. flag: yes. migration: no. mock: yes.
- 25.12 Docked `ItemComposer` over `Conversation` on every item tab (canvas, file, image, changes, expanded tools): "To
  Upma", context chip, progress strip with Open chat. `Room/*`, `AppModel.swift`, `src/native/conversation.ts`. L. after:
  21.2, 09.1. flag: yes. migration: no. mock: yes.
- 25.13 Pins: click to drop a pin, the message refers to it, the pin stays until the Duck resolves it. `Ponds/CanvasesSection.swift`,
  `src/native/canvases.ts`. M. after: 25.12. flag: yes. migration: no. mock: yes.
- 25.14 Web Canvas viewer drawn from snapshots ("Updated 2 min ago", "Canvas · Beta"), pins and prompts per policy, PNG and PDF from
  snapshots when the Owner's Mac is offline, other exports through the daemon. `webapp/src/pond`. M. after: 25.17, 25.5, 02.7.
  flag: yes. migration: no. mock: yes.
- 25.15 Pad easter egg lines in one list (moves into Words later) and three-click duck hop with reduced-motion ripple.
  `Ponds/CanvasesSection.swift`. S. after: 25.3. flag: yes. migration: no. mock: yes.
- 25.16 Pins and comments reach the Duck, which marks each resolved; the Canvas and its Task card show "3 of 5 resolved". `src/native/canvases.ts`,
  `Ponds/CanvasesSection.swift`. M. after: 25.13. flag: yes. migration: no. mock: yes.
- 25.17 Snapshots for Members: the Host Mac renders each Pad to a 2x snapshot (at most 5 MB), uploaded sealed to the Pond's blob store
  when it changes (debounced); the last snapshots stay when the Mac is offline; Canvases made by a Private Duck never upload.
  `src/native/canvas-snapshots.ts` (new), `src/flotilla/service.ts`, `CanvasRender.swift`. L. after: 25.5, 25.2. flag: yes.
  migration: no. mock: no.
- 25.18 Mac Member and Viewer Canvas viewer from snapshots; Members view, zoom, pin and prompt through the docked composer per policy
  (`room` to the Canvas's thread, `direct` to the Duck); Viewers view, zoom and export PNG or PDF only; the `.canvasbundle` to Members
  goes. `Ponds/CanvasesSection.swift`, `CanvasViewer.swift`, `src/flotilla/service.ts`. L. after: 25.17, 25.12. flag: yes.
  migration: no. mock: yes.
- 25.19 Page Pads "Interact": the sealed page bundle loads in a sandboxed frame, scripts on, no network (strict CSP); live Pads stay
  snapshot-only remotely. `CanvasViewer.swift`, `webapp/src/pond`. M. after: 25.17, 25.10. flag: yes. migration: no. mock: yes.
- 25.20 Snapshot storage quota: past 500 MB per Pond the oldest snapshots are removed, keeping each Pad's latest; relay blob quota
  matches. `squeak_relay/handler.js`, `src/native/canvas-snapshots.ts`. M. after: 25.17. flag: yes. migration: no. mock: no.

Spec 27, desk surfaces (menu bar popout, floating duck, Quick message; phase 5 beside the item-tab composer)

- 27.0 Desk surfaces mock (popout in both anchors, floating duck states, Quick message panel, light and dark) in `docs/mocks/`; owner
  approves. S. after: none (phase 5 prep, start during phase 4). flag: no. migration: no. mock: it is the gate.
- 27.1 `/state` carries the `DeskGlance` data (needs you, working grouped by Pond, Rooms with unread and mentions) and one duck mood
  value (asleep, working, needs you, offline, finished). `src/fleet/hook-ingress.ts`, `src/native/server.ts`. M. after: 01.4,
  19.7, 13.2. flag: no. migration: no. mock: no.
- 27.2 Shared glass style: Liquid Glass on macOS 26, system material before, soft depth, continuous corners, spring open; used by the
  popout and Quick message. `SqueakMac/DeskGlass.swift` (new). S. after: 27.0. flag: no. migration: no. mock: yes (27.0).
- 27.3 One `DeskGlance` view under the menu bar icon: Needs you first (answer inline), Working now by Pond, Rooms, composer slot, usage
  and controls in a ⋯ menu; delete the old popup session and chat-list views. `MenuBarPanel.swift`, `Popup*.swift`, new
  `DeskGlance.swift`. L. after: 27.1, 27.2, 27.0. flag: no. migration: no. mock: yes (27.0).
- 27.4 Same `DeskGlance` anchored to the floating duck, arrow on the side with room. `FloatingDuck.swift`. M. after: 27.3. flag: no.
  migration: no. mock: yes.
- 27.5 Floating duck animation from `brand/mood-sprites/`: idle bob and blink, working paddle, needs-you hop with count badge and a
  gentle repeat every 30 s until seen, offline dims and sleeps; mood-table test; Reduce Motion cross-fades. `FloatingDuck.swift`,
  `brand/mood-sprites/`. L. after: 27.1, 27.0. flag: no. migration: no. mock: yes.
- 27.6 Duck interactions: hover lean, click squish, drag tilt and release wobble, happy flap when a Duck finishes. `FloatingDuck.swift`. M.
  after: 27.5. flag: no. migration: no. mock: yes.
- 27.7 Duck behaviour: never takes focus, follows across Spaces, hides in full-screen apps unless something needs you, ⌃⌥H shows or hides.
  `FloatingDuck.swift`. S. after: 27.4. flag: no. migration: no. mock: no.
- 27.8 Quick message composer: the shared `ItemComposer` in a floating glass style, "To Poppy · StuTalk" (Duck name and avatar, Pond muted,
  no agent tag), ▾ lists Ducks newest first, "The Room" per Pond and "New Duck in…", @ switches target; delete the old target code.
  `QuickComposer.swift`, `QuickContext.swift`, `Room/*`. L. after: 25.12, 27.2, 27.0. flag: no. migration: no. mock: yes (27.0).
- 27.9 Context chips offered, never attached silently: selected text in any app, the front window's title or URL, a screenshot capture
  button. `QuickContext.swift`. M. after: 27.8. flag: no. migration: no. mock: yes.
- 27.10 Send feedback and finish: "Sent to Poppy · working…" fading after 2 s, ⌘↩ sends and opens the chat, one accent ring (moves
  gently while dictating, no yellow breathing glow), hints inside the panel, one crisp placeholder. `QuickComposer.swift`. M. after:
  27.8. flag: no. migration: no. mock: yes.
- 27.11 Drop a file or image on the duck to open the popout composer with it attached; a reply within a few seconds of a Quick message
  shows in the duck's bubble. `FloatingDuck.swift`, `DeskGlance.swift`. M. after: 27.4, 27.8. flag: no. migration: no. mock: yes.
- 27.12 A Needs you row anywhere (popout, main list) opens the Duck's chat with the question pinned. `SessionDetailView.swift`,
  `DeskGlance.swift`, `Room/*`. M. after: 27.3, 13.8. flag: no. migration: no. mock: no.

Spec 24, acceptance

- 24.5 Phase 5 release (Canvas flag on for the owner first); owner checks popouts, Terminal, Memory, Canvas export,
  docked composer, Members' Canvas viewer and the desk surfaces. S. after: 09.4, 10.5, 10.6, 19.13, 21.18, 25.15, 25.16, 25.18, 25.19, 25.20, 25.14, 25.8, 25.11, 27.7, 27.6, 27.10, 27.11, 27.12. flag: yes. migration: no. mock: no.

### Phase 6: Structure (04, 05)

Spec 04, route tables (pure moves except the nonce ledger)

- 04.1 `src/shared/router.ts` (method, pattern, auth, body, handler) plus the route-coverage test helper. M. after:
  none. flag: no. migration: no. mock: no.
- 04.2 `NativeServer` routes per area, part 1: sessions and ducks. `src/native/server.ts`, `src/native/routes/*`. M. after:
  04.1. flag: no. migration: no. mock: no.
- 04.3 `NativeServer` part 2: projects and streams, Room and Tasks. `src/native/server.ts`. L. after: 04.2. flag: no.
  migration: no. mock: no.
- 04.4 `NativeServer` part 3: canvases and artifacts, settings; coverage test lists every route. `src/native/server.ts`. M.
  after: 04.3. flag: no. migration: no. mock: no.
- 04.5 `HookIngress` keeps hook and `/state`; control routes for voice and power. `src/fleet/hook-ingress.ts`,
  `src/fleet/control/*`. L. after: 04.1. flag: no. migration: no. mock: no.
- 04.6 Control routes for accounts and the rest; delete the 280-line `IngressControl` interface. `src/fleet/hook-ingress.ts`.
  M. after: 04.5. flag: no. migration: no. mock: no.
- 04.7 `StateAssembler` from named providers (chats, ponds, machine, usage, voice) with the etag cache. `src/fleet/hook-ingress.ts`,
  `src/native/server.ts`. L. after: 04.4, 04.6. flag: no. migration: no. mock: no.
- 04.8 Relay `authenticate(req)` once, one Mac-key header (old header accepted one release). `squeak_relay/handler.js`. M.
  after: 02.9, 03.3. flag: no. migration: no. mock: no.
- 04.9 Relay routes per family (`account`, `invites`, `people`, `devices`, `pond-store`, `blobs`, `avatar`, `zoho`, `quota`).
  `squeak_relay/handler.js`, new family files. L. after: 04.8. flag: no. migration: no. mock: no.
- 04.10 Phone bridge: one gate and a per-kind handler registry; `NonceLedger` persisted for the 10-minute window. `src/remote/remote-bridge.ts`,
  `src/fleet/native-phone.ts`. M. after: 02.3. flag: no. migration: no. mock: no.
- 04.11 Pure `buildPhoneView(snapshot)` and the `handleCommand` registry split. `src/remote/remote-bridge.ts`. L. after: 04.10.
  flag: no. migration: no. mock: no.
- 04.12 Mac `NativeHostClient` split by route family behind one `Routes` table with fixture tests. `SqueakMacCore/Adapters/NativeHostClient.swift`.
  L. after: 04.4. flag: no. migration: no. mock: no.

Spec 05, module splits

- 05.1 Words module (Core and `src/shared`): counts, plurals, relative time, status lines, Pad lines; Mac wording wins. M.
  after: none. flag: no. migration: no. mock: no.
- 05.2 Adopt Words in Mac and web; delete the five relative-time formatters. `SqueakMac/**`, `webapp/src`. M. after: 05.1.
  flag: no. migration: no. mock: no.
- 05.3 `store.ts` schema module, private `db`, named methods (`planner.ts`, `pond-notebook.ts`, fleet observer query).
  `src/native/store.ts`, `src/native/planner.ts`, `src/fleet`. L. after: 10.1. flag: no. migration: no. mock: no.
- 05.4 `host.ts` list-row projection and compaction policy out. `src/native/host.ts`. M. after: 01.2, 12.1. flag: no.
  migration: no. mock: no.
- 05.5 `room-tasks.ts` split. `src/native/room-tasks.ts`. M. after: 21.2. flag: no. migration: no. mock: no.
- 05.6 `agent-tools.ts` split; tools become thin adapters (Room's `agentPost` owns rate limit and writing check).
  `src/native/agent-tools.ts`, `src/native/room.ts`. L. after: 17.2, 25.9, 05.5. flag: no. migration: no. mock: no.
- 05.7 One model-writer port for titles, decider, finish, summaries, cards and trace lines (on-device then Haiku, RoomVoice); keeps 22.9's fallback and small-model rule.
  `src/native/on-device.ts`, `auto-title.ts`, `decider.ts`, `room-finish.ts`. M. after: 17.3. flag: no. migration: no. mock: no.
- 05.8 Rename `job` to `task` in code (no wire or database change). `src/native/room-tasks.ts`, fleet. M. after: 05.5.
  flag: no. migration: no. mock: no.
- 05.9 `FlotillaService` split 1: `PondRegistry` (local Ponds, `ponds.json`, snapshot) behind a facade for `mount.ts`.
  `src/flotilla/service.ts`. L. after: 02.2, 03.2. flag: no. migration: no. mock: no.
- 05.10 Split 2: `Membership` and `Invites`; `people-journey.relay.e2e.test.ts` is the gate. `src/flotilla/service.ts`. L. after: 05.9.
  flag: no. migration: no. mock: no.
- 05.11 Split 3: `Sync`, `ThreadHub`, `StartQueue`; the prototype patching at `service.ts:5190-5215` becomes explicit wrapping.
  `src/flotilla/service.ts`. L. after: 05.10. flag: no. migration: no. mock: no.
- 05.12 `SqueakApp` composition root only: voice wiring to `src/voice/voice-host.ts`, channels to their folders,
  `addonConfigFor` once. `src/app.ts` (the `SqueakApp` file). L. after: 04.11. flag: no. migration: no. mock: no.
- 05.13 Keep-awake, lid, heat, hotspot and power to `src/machine/`; usage to `src/usage/`; `native-phone.ts` to `src/remote/`.
  `src/fleet/native-phone.ts`. M. after: 04.5, 05.12. flag: no. migration: no. mock: no.
- 05.14 `FleetMonitor` stages declared with their ordering. `src/fleet`. S. after: 05.13. flag: no. migration: no. mock: no.
- 05.15 Telegram and Cliq each in their own folder over one chat-app command layer and a "who handles this chat" model.
  `src/channels/*`. L. after: 04.11, 01.3. flag: no. migration: no. mock: no.
- 05.16 Cliq card tables leave `FleetStore`. `src/fleet`, Cliq. S. after: 05.15. flag: no. migration: no. mock: no.
- 05.17 Mac `AppModel` feature models, Ponds first, injected by environment. `AppModel*.swift`, `SqueakMacCore/Ponds`. L. after:
  04.12, 08.3. flag: no. migration: no. mock: no.
- 05.18 Feature models: Chats and Room (move `PondRoomStore`, `ArtifactsStore`, `HistoryModel` to Core). L. after: 05.17.
  flag: no. migration: no. mock: no.
- 05.19 Feature models: Settings, Updates, Voice; settings views split by section. L. after: 05.18. flag: no. migration: no.
  mock: no.
- 05.20 One `ChatFeed` over a Core `FeedSource` for chat, Pond thread, Room and popup. `SqueakMac/**`. L. after: 05.18, 19.8.
  flag: no. migration: no. mock: no.
- 05.21 Voice cut: drop pick-by-voice (`voice-pick.ts`) and talk mode (`talk-flow.ts`). `src/voice`. S. after: none. flag: no.
  migration: no. mock: no.
- 05.22 `Prompts` catalog owns every spoken line and computes the prewarm list. `src/voice`. M. after: 05.21, 07.6. flag: no.
  migration: no. mock: no.
- 05.23 `MemoInbox` into `CallInSession` (directory, intake, confirm, hold, new-chat). `src/voice`. L. after: 05.22. flag: no.
  migration: no. mock: no.
- 05.24 One `SipLine` replacing `baresip-line.ts` and `sip-phone.ts`; `NaturalVoice` into engine runtime, sentence cache, call
  audio. `src/voice`. L. after: 05.23. flag: no. migration: no. mock: no.
- 05.25 Phone-call readiness computed by the daemon (`GET /control/voice` `setup`); `PhoneCallsChecklist.swift` draws it.
  `src/voice`, `SqueakMac`. M. after: 05.24, 04.5. flag: no. migration: no. mock: no.

Spec 24, acceptance

- 24.6 Phase 6 release; owner re-runs the whole spec 24 list once on the real Mac as the regression pass. S. after: 05.25,
  05.20, 05.19, 05.11, 04.7, 04.9. flag: no. migration: no. mock: no.

### Phase 7: Members run their own Ducks, Beta (26; flag `own-ducks`)

Built after phase 5 (it needs the Room threads, presence, Streams in the sidebar and the Canvas snapshots). Labelled Beta
everywhere it shows; Git Ponds only.

Spec 26, members own ducks

- 26.1 Policy `runOwnDucks` (off by default, or Members, with per-person overrides) in `decide`, `me.can` and the Pond meta; Ask the Owner
  works for it; replaces `SQUEAK_POND_OWN_THREADS`. `src/shared/pond-policy.ts`, `src/flotilla/standing.ts`, `src/flotilla/mount.ts`.
  M. after: 02.1, 13.1, 13.2. flag: yes. migration: yes (additive meta default off). mock: no.
- 26.2 Relay lets a Member's Mac write its own Duck documents, Room posts and presence (write scope per person in `kinds.json`); Viewers
  still write nothing. `squeak_relay/kinds.json`, `client-gate.js`, `handler.js`. L. after: 03.3, 19.3, 26.1. flag: yes. migration: no
  (three-step deploy: relay, web, Mac). mock: no.
- 26.3 A Member's Mac starts a Duck on its own Stream in a joined Git Pond, runs it with the Member's own Claude or Codex account and
  pushes the Stream to the remote; `ChatStarter.plan` answers `where: member-mac`; the Owner's Mac never runs it. `src/native/chat-starter.ts`,
  `src/flotilla/mount.ts`, `src/native/pond-streams.ts`. L. after: 22.2, 26.1, 11.6. flag: yes. migration: no. mock: no.
- 26.4 The Member's Duck joins the sealed Room (posts, questions, Tasks, threads) as "Asha's Kiwi" with `hostMac` set (`room.ts:174`);
  Private Ducks leave no lines. `src/native/room.ts`, `src/flotilla/room-sync.ts`, `src/shared/pond-documents.ts`. L. after: 26.2, 26.3,
  19.2. flag: yes. migration: no. mock: no.
- 26.5 The approver of a step is the account whose credentials it runs on: a Member's Duck is approved by that Member on their Mac,
  never asked of the Owner; the Owner sees its chat unless the Member makes it Private; ADR 0006 addendum becomes code. `src/native/host.ts`,
  `src/flotilla/standing.ts`. M. after: 26.3, 21.8. flag: yes. migration: no. mock: no.
- 26.6 "Add Asha to the GitHub repository" when the Owner allows `runOwnDucks` for someone (the Owner's GitHub sign-in sends the
  invitation). `src/flotilla/github-access.ts` (new), `Ponds/*`. M. after: 26.1. flag: yes. migration: no. mock: yes (26.15).
- 26.7 A Member who cannot push gets a read-only Duck that says why; a folder Pond shows "Put on GitHub to let people run their own Ducks"
  (existing Put on GitHub flow). `src/native/chat-starter.ts`, `Ponds/PondDashboard.swift`. M. after: 26.3, 26.6. flag: yes. migration:
  no. mock: yes (26.15).
- 26.8 "My Ducks take Room Tasks" setting per Member and a readiness signal per Mac (online, holds the repository, setting on, policy
  allows); the daemon keeps the ready list per Pond; Room header "3 Macs ready". `src/flotilla/service.ts`, `src/native/room.ts`,
  `Room/*`. L. after: 26.4, 19.3. flag: yes. migration: no. mock: yes (26.15).
- 26.9 Task `runsOn` Mac: default order (the picked existing Duck's Mac, else the maker's Mac if ready, else the Owner's), maker or Owner may
  change it among ready Macs, a Mac whose person has not turned on "take Room Tasks" is refused, "run it on my Mac" understood by the
  decider; the Task says "uses Asha's Claude". `src/native/room-tasks.ts`, `src/native/decider.ts`. L. after: 26.8, 21.2. flag: yes.
  migration: no. mock: no.
- 26.10 Placement by load: the decider picks the ready Mac with the fewest working Ducks, cap 3 per Mac by default; offline Macs skipped,
  never woken. `src/native/decider.ts`, `src/native/placement.ts`. M. after: 26.8, 26.9. flag: yes. migration: no. mock: no.
- 26.11 Claims: one claimant Mac per Task at a time; a claim lapses when that Mac sleeps or goes away and the Task returns to the decider.
  `src/native/room-tasks.ts`, `src/flotilla/room-sync.ts`. M. after: 26.9, 21.10. flag: yes. migration: no. mock: no.
- 26.12 A chosen Mac with no free slot or away before starting: the Task waits 5 minutes then falls back to the Owner's Mac with a thread
  line ("Asha's Mac is away; Sibhi's Mac took it"); after 30 minutes the decider may offer to hand a waiting Task on. `src/native/room-tasks.ts`,
  `src/native/decider.ts`. M. after: 26.10, 26.11. flag: yes. migration: no. mock: no.
- 26.13 Mac Task card "Runs on: Asha's Mac ▾" before it starts and "uses Asha's Claude". `Room/*`. M. after: 26.9, 19.5. flag: yes.
  migration: no. mock: yes (26.15).
- 26.14 Mac sidebar lists a Member's Streams under "Asha's Mac", "Asha's Mac is away" state, pushes show as Stream changes, "on Asha's Mac"
  replaces the old powered-by line. `SqueakMac/Sidebar*`, `Ponds/PondOwnThreads.swift`. L. after: 26.4, 11.4. flag: yes. migration: no.
  mock: yes (26.15).
- 26.15 Beta panel (Pond settings and Member settings: Owner allows per person, Member turns on own Ducks and Room Tasks) with the
  Powered by Flotilla mark and the Beta label; the Beta mock (panel, Task card menu, away state, sidebar) is the gate for 26.6 to 26.14. `Ponds/*`,
  `docs/mocks/`. M. after: 26.1, 23.3. flag: yes. migration: no. mock: it is the gate (make it in phase 5 prep).
- 26.16 A Member's Mac sets up a Stream from the shared setup file and its per-Mac override (test, no new code beyond fixes). `src/native/stream-setup.ts`.
  S. after: 11.6, 26.3. flag: yes. migration: no. mock: no.
- 26.17 Web: Owner and Members see Member Ducks ("on Asha's Mac"), ready Macs and the Beta panel. `webapp/src/pond`. M. after: 26.4, 26.8, 02.7.
  flag: yes. migration: no. mock: yes (26.15).

Spec 24, acceptance

- 24.7 Phase 7 release (flag on for the owner's Mac first); owner checks a second Mac and account: start a Duck as a Member, a Room Task
  placed on it, away and fallback, the Beta panel. The owner adds these cases to spec 24 when phase 7 starts. S. after: 26.12, 26.13, 26.14, 26.16,
  26.17, 26.7, 26.5. flag: yes. migration: no. mock: no.

### After phase 7: Outside triggers (28)

- 28.0 Grill before slicing: a schedule, webhook or GitHub event posts a Room message the decider judges like any other (ADR 0009 holds); the
  owner's questions (who the author is, what may trigger, caps, the Host Mac offline, sealed content) are answered and slices written
  here first. `docs/specs/28-outside-triggers.md`. S. after: 26.12. flag: no. migration: no. mock: no.

### Collisions

Slices that touch the same hot file run in sequence, in this order (or one agent holds the file for the run):

- `src/native/room.ts`: 01.2, 22.4, 08.1, 08.2, 11.2, 16.1, 16.2, 16.4, 16.6, 13.6, 13.7, 21.7, 17.2/17.3/17.4, 19.2, 19.4, 19.7, 19.11, 19.14,
  21.x, 26.4, 26.8. Phase 3 and 4 on this file are one lane; never two of them in flight.
- `src/native/server.ts`: 12.1, 22.2, 22.6, 01.2, 01.4, 23.4, 11.3, 10.1, 10.3, 21.11, 25.4, 25.7, 27.1, then 04.2 to 04.4 (the split lands
  after every feature slice; do not start 04.x while any of these is open).
- `src/native/store.ts`: 08.1, 11.1, 11.2, 17.1, 19.1, 21.6, 21.8, 10.1, then 05.3.
- `src/native/agent-tools.ts`: 22.4, 22.8, 07.8, 08.1, 16.1, 16.3, 17.2, 13.7, 11.6, 19.16, 21.13, 10.2, 10.6, 25.1, 25.7, 25.9, 21.18, then 05.6.
  `limits.ts` (07.9) is taken out of this file in the same lane.
- `src/native/host.ts`: 12.1, 01.2, 01.4, 01.5, 01.10, 08.2, 08.5, 21.2, 21.8, 21.11, 21.16, 19.14, 19.17, 26.5, then 05.4. `placement.ts`: 01.2, 07.5,
  08.1, 26.10. `ducklings.ts`: 23.8, 01.10, 08.5, 21.13.
- `src/native/room-tasks.ts`: 16.4, 19.2, 19.12, 19.16, 19.17, 21.14, 26.9, 26.11, 26.12, then 05.5; one lane with `room.ts`.
- `src/native/decider.ts`: 22.4, 22.8, 21.14, 26.9, 26.10, 26.12. `chat-starter.ts`: 22.2, 22.7, 22.9, 26.3, 26.7.
- `src/flotilla/service.ts`: 22.3, 02.2, 13.2, 13.6, 21.6, 06.5, 25.17, 25.18, then 05.9 to 05.11 as one chain. `mount.ts`: 22.2, 22.4, 02.3, 02.4, 13.2, 26.1, 26.3.
- `src/fleet/hook-ingress.ts`: 01.4, 02.4, 23.4, 11.3, 27.1, then 04.5 to 04.7.
- Relay `handler.js`: 02.8, 02.9, 03.3, 21.6, 13.3, 19.3, 19.11, 25.20, 26.2, 06.7, then 04.8 and 04.9. Relay `kinds.json`: 03.1, 19.1, 26.2.
- `AppModel.swift` and its extensions: 22.5, 01.7, 01.8, 13.4, 08.3, 11.4, 19.7, 25.12, 27.x, then 05.17 to 05.19. The Mac splits wait
  for every Mac feature slice; if one is late, the split goes after it, not before.
- Room views (`PondRoomView.swift`, `Room/RoomFlatRows.swift`): 14.3, 16.5, 17.5, 18.1 to 18.7, 08.6, 13.8, 19.5 to 19.8, 19.13, 19.18, 21.4, 21.12,
  21.15, 26.13; strictly one at a time. Web `webapp/src/pond`: 02.7, 08.6, 17.6, 18.8, 18.9, 19.9, 19.10, 19.15, 21.15, 25.14, 25.19, 26.17.
- `SessionDetailView.swift`: 12.2, 23.6, 23.7, 23.8, 01.7, 01.11, 21.9, 21.12, 21.17, 21.4, 27.12 (the chat page and its composer; one at a time).
- `PondDashboard.swift`: 22.5, 23.5, 26.7. `FloatingDuck.swift`: 27.4 to 27.7, 27.11 in order. `QuickComposer.swift`: 27.8, 27.10.
- `WorkbenchCentre.swift`: 23.1, 23.2, 09.1. `CanvasRender.swift`/`CanvasViewer.swift`: 25.8, 25.10, 25.11, 25.17, 25.18, 25.19.
- `NativeHostClient.swift`: 12.2, 06.6, then 04.12.
- Wide renames and sweeps (01.7, 06.1, 06.2, 06.6, 05.2) hold the tree: run each alone, merge it first, and rebase everything
  else after.

### Critical path

To the end of phase 5 the longest dependency chain is: 03.1, 03.2, 17.1, 19.1, 19.2, 21.2, 25.12, then 25.13, 25.16 and 24.5. The desk surfaces hang
off the same node: 25.12, 27.8, 27.10, 27.11, then 24.5. Alongside it, 25.0 (the Canvas mock) and 27.0 (the desk mock) need the owner's approval
before 25.3 and 27.2, and 09.1 (needs the popouts mock) before 25.12.
With collisions the practical chain is the `room.ts` lane: 01.2, 08.1, 16.1, 16.2, 16.4, 16.6, 21.7, 17.2, 19.2, 21.2, which is 10 serial slices of
S to L, roughly 9 to 10 working days of agent time before the Canvas composer (25.12) can start; Canvas format and export (25.1, 25.5, 25.6) run in
parallel with it and are not the bottleneck. Snapshots for Members (25.17, 25.18) add a second chain after 25.5 and 25.12.
Phase 7 is its own chain: 26.1, 26.2, 26.3, 26.4, 26.8, 26.9, 26.10, 26.12, then 24.7, about 8 serial M or L slices; 26.15 (the Beta mock) is
the gate for most Mac and web slices there and is made in phase 5 prep. Phase 1 and the Foundations slices without dependencies start together
on day one: 22.1, 12.1, 14.1, 14.2, 15.1, 23.1, 23.3, 23.4, 23.6, 23.7, 20.1, 07.8 (phase 1) and 01.1, 02.1, 02.8, 03.1, 03.4, 07.x, 06.8 (phase 2).

### Open risks

- Order conflict: the plan puts 21 in phase 3 before 16, but 21 routes Room threads that only exist after 19.1. The map splits it (21.1 and the
  author, idempotency, queue and Duckling-limit slices in phases 2 and 3; 21.2 to 21.5 and 21.14 to 21.17 in phase 4; 21.18 in phase 5). The
  alternative is to pull 19.1 forward into phase 3 behind the flag.
- 21.6 (idempotency, L) sits in phase 2 because 13.2 needs the key from the start; it touches `service.ts`, the relay and `native.db` and must land
  before 13.2 can start. If it slips, 13.2 ships without keys and retrofits them in 21.7.
- 13 (Ask the Owner, phase 2) adds `access-request` documents before 03's shared shapes land; they must be defined in `pond-wire.ts` terms from the
  start (03.1 now lists them), or 03.2 has one more twin to remove.
- Several migrations touch `native.db` in a row (08.1, 11.2, 10.1, 17.1, 19.1, 21.6, 21.8, 25.1, 06.9, 26.1); each needs its own backup and
  `host_migrations` key, and phases must not release two untested migrations together. Phase 3 has two (08.1, 11.2) plus 21.8; consider
  moving 21.8 to phase 4.
- Phase 1 grew: 22.7 to 22.9 (roles, model fallback) and 23.3 to 23.8 are new. 22.7 and 22.8 can slip to phase 3 without blocking the StuTalk
  fix; if they do, drop them from 24.1's dependencies.
- 25.5 needs "headless WebKit in the daemon" for export and page and live artboards, but the daemon is Node and the render path is Mac WebKit
  today; per the plan decisions the render runs in the Mac app asked by the daemon, so Duck and web exports need the Owner's Mac running (else
  snapshots). A spike opens phase 5 and may split 25.5. 25.17 (snapshots) inherits this: no Mac, no new snapshots.
- Member Canvas snapshots (25.17) put up to 5 MB per Pad into the relay's blob store; 25.20 caps a Pond at 500 MB, but the relay's own blob limits
  and cost have not been checked.
- Cross-surface order (relay, web, Mac, old fields kept one release) makes 02.9, 03.3, 19.1, 19.3, 21.6, 25.20 and 26.2 each a three-step deploy; a
  relay slice cannot be reverted by restoring the `native.db` backup.
- The status sweep (01.7, 27 view files) and the `conductor*` renames (06.1, 06.2) touch most of the tree; any late feature slice will conflict.
  Hold other Mac work while each runs. 01.11, 21.9, 21.17 and 23.6 to 23.8 all edit `SessionDetailView.swift`; run them in the listed order.
- Mock gates: Room, streams-and-images, popouts-and-memory and ask-the-owner were approved 2026-11-30. Not made yet: the Canvas mock (25.0), the desk
  surfaces mock (27.0) and the Beta panel mock (26.15). New small mocks to fold into existing ones: role picker (22.8), queued messages (21.12),
  context meter (21.17), notification Settings rows (19.15), Task-card plan, failure and Pause states (21.15, 19.18), urgency and choice states
  (13.8). A missing approval stalls 25.3, 27.2 and most of phase 7 no matter how ready the daemon side is.
- Phase 7 depends on things the owner has not decided: how a Member's Mac proves readiness over a relay that sees only sealed documents (26.8),
  and GitHub invitations need the Owner's GitHub sign-in to have repository admin rights (26.6). Spike both before 26.2.
- The Task folder (19.16) lives on the Host Mac; Members can reach it only through the card's document list (19.12) unless it is also sealed to the
  relay; decide before 19.16.
- Phase 5 is now the largest (09, 10, 25, 27 plus 19.13, 21.18); if it must split, release 09, 10 and 25 first and 27 as phase 5b.
- `PLAN.md` says the iPhone is deferred, but `src/remote` and the phone wire change in 01, 06, 04 and 13.7 (urgency sort); fixtures must stay
  compatible and both suites run on each of those slices.

## Plan decisions (owner, 2026-11-30)

- Spec 21 splits: routing (21.1) in phase 3; thread-bound parts (21.2-21.5) in phase 4 after threads (19.1).
- Canvas export rendering runs in the Mac app (WebKit), asked by the daemon; Duck and web exports need the Owner's Mac
  app running, else snapshots. A spike opens phase 5.
- Spec 13's documents are defined in `pond-wire` shapes from the start.
- Mocks approved 2026-11-30: Room, streams-and-images, popouts-and-memory, ask-the-owner (`docs/mocks/2026-11-30/`).
  The Canvas mock (25.0) is still to make.
- Spec 26 (Members run their own Ducks, Beta) is phase 7, after phase 5, behind the `own-ducks` flag.
- Spec 27 (desk surfaces) lands in phase 5 with spec 25's composer; its mock (27.0) is made in phase 5 prep.
- Spec 28 (outside triggers) is planned after phase 7 and has one placeholder slice (28.0): grill first, then slice.
- Planner's calls for the owner's veto: 07.8 (joins never count, hourly limit gone) moves into phase 1 as a bug fix; 21.6 (idempotency keys) moves
  into phase 2 because 13.2 needs it; Duck roles (22.7 to 22.9) stay in phase 1 but may slip to phase 3.
