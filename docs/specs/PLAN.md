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

Checked against master `db5f042a` on 2026-11-30 and split where a slice was more than one Sonnet agent's day or mixed an
additive step with a visible one; agent briefs, lanes and the early-landing list are in `docs/specs/phase-2-briefs.md`.
`[early]` marks a slice that changes nothing people see: it may land on master before the phase-1 release once its `after:`
slices have merged. `lane:` is the planner lane (A status, B standing, Ask the Owner and idempotency, C wire and shared
pieces, D residue). A split slice keeps its id with a letter; an `after:` elsewhere in this plan that names the unsplit id
(e.g. `01.7`, `02.2`, `03.2`, `21.6`) means every slice of that family.

Spec 01, chat status

- 01.1 [early] `ChatStatus` in `src/shared/chat-status.ts`, promoted from `src/fleet/needs-you.ts` (`needsYouReason`,
  `failureCounts`) and `src/fleet/status-rollup.ts` (`rollupStatus`), which become re-exports: `classify` (adds the `plan` reason
  and the 24 h `recent` flag), `rollup`, `isBusyStatus`, and `transition(prev, next)` for notices (not inside `classify`, which
  stays stateless); one table test each. `src/shared/chat-status.ts` (new), `src/fleet/needs-you.ts`, `src/fleet/status-rollup.ts`.
  M. after: none. flag: no. migration: no. mock: no. lane: A.
- 01.2a [early] One busy/waiting predicate from `chat-status`: replace the four copies (`host.ts:250-251` `NEEDS`/`BUSY`,
  `placement.ts:586`, `workspaces.ts:71` `BUSY_STATUSES`, the `server.ts:~567-576` directory mapping and
  `flotilla/directory.ts:233`); guards keep their meaning. `src/native/host.ts`, `src/native/placement.ts`,
  `src/native/workspaces.ts`, `src/native/server.ts`, `src/flotilla/directory.ts`. S. after: 01.1, 12.1, 22.6. flag: no. migration:
  no. mock: no. lane: A.
- 01.2b [early] Host row projection (`host.ts` `withBackground`, ~745-780) calls `classify` and sends a `status` object beside the
  old `needsYou`/`busy` fields (additive). `src/native/host.ts`. M. after: 01.2a. flag: no. migration: no. mock: no. lane: A.
- 01.2c Room uses `classify`: `threadState` (`room.ts:1514`), `activityOf` (`:1236`), `duckView` (`:1180-1230`); `awaiting_plan`
  reads `plan`, unseen failures read as failed. `src/native/room.ts`. M. after: 01.2b, 22.4. flag: no. migration: no. mock: no.
  lane: A.
- 01.3a Fleet consumers use `chat-status`: `fleet/types.ts:54` `needsYou()`, `attention.ts:99` `classifyAttentions` (errors honour
  the 24 h window), `radar.ts`, `duck-mood.ts`, `voice/chat-brief.ts`, `squeak/app.ts:1100`; `PUSH_KINDS` (`attention.ts:36`)
  narrows to approvals, questions and plans so Telegram and Cliq push only those. `src/fleet/types.ts`, `src/fleet/attention.ts`,
  `src/fleet/radar.ts`, `src/fleet/duck-mood.ts`, `src/voice/chat-brief.ts`, `src/squeak/app.ts`. M. after: 01.1. flag: no.
  migration: no. mock: no. lane: A.
- 01.3b Phone bridge uses `chat-status` (`remote-bridge.ts:2290`, `:5767`, `:2341`, `:2355`, `:6040`); failures and stalls count
  in the phone flag; `plan` is sent as `question` on the phone wire; phone fixtures regenerated, both suites run.
  `src/remote/remote-bridge.ts`, phone fixtures. M. after: 01.3a. flag: no. migration: no. mock: no. lane: A.
- 01.4 [early] `/state` and `/native/sessions` carry `status` on each row and the rollup on each Stream, Duck and Pond, plus the
  24 h `recent` flag (additive; old fields kept). `src/fleet/runtime.ts`, `src/fleet/pond-status.ts`, `src/native/server.ts`,
  `src/native/host.ts`, `src/shared/shapes.ts`. M. after: 01.2b. flag: no. migration: no. mock: no. lane: A.
- 01.5a [early] Daemon emits notices: `transition(prev, next)` produces one notice per needs-you transition, honouring the
  daemon's notify settings, published as `notices[]` on `/state`; nothing consumes them yet. `src/shared/chat-status.ts`,
  `src/fleet/runtime.ts`, `src/fleet/fleet-monitor.ts`, `src/native/host.ts`. M. after: 01.4. flag: no. migration: no. mock: no.
  lane: A.
- 01.5b [early] "Open on this Mac": the Mac tells the daemon which chat is in front (`POST /native/focus`), the daemon drops
  notices for it. `src/native/server.ts`, `src/native/host.ts`, `NativeHostClient.swift`, `AppModel.swift`. S. after: 01.5a, 12.2.
  flag: no. migration: no. mock: no. lane: A.
- 01.6a [early] Mac Core `ChatStatus` struct decoded from rows (`HostSession`), fixtures written by the daemon tests
  (`Fixtures/native/status-*.json`); additive, nothing deleted. `SqueakMacCore/Model/HostSession.swift`,
  `SqueakMacCore/Policy/ChatStatus.swift` (new), fixtures. S. after: 01.4. flag: no. migration: no. mock: no. lane: A.
- 01.6b Core and app glue read `status`: delete `NeedsYou.reason`, `StatusRollup.of`, `StreamGlyphState.of`, `SessionOrdering`'s
  pin, `ClaudeActivity.resolve`, `HostStatusMerge`; keep `OptimisticWork` and `DucklingSurface`; flip `NeedsYouTests`,
  `LoopingNeedsYouTests`, `StreamGlyphTests`, `HostStatusMergeTests`; add the view source-scan test with an allowlist of today's
  files. `SqueakMacCore/Policy/{NeedsYou,StatusRollup,StreamGlyphState,ChatMarks,SessionOrdering,ClaudeActivity}.swift`,
  `Adapters/HostStatusMerge.swift`, `AppModel+NeedsYou.swift`. L. after: 01.6a, 23.6, 23.8. flag: no. migration: no. mock: no. lane:
  A.
- 01.7a `AppModel*.swift` reads `status.working`/`status.needsYou` (attention count, blocked filters, finished/error window,
  `effectiveState`); its files leave the scan allowlist. `AppModel.swift`, `AppModel+NeedsYou.swift`, `AppModel+Native.swift`,
  `AppModel+Home.swift`. M. after: 01.6b, 22.5. flag: no. migration: no. mock: no. lane: A.
- 01.7b Sidebar and navigation views read `status`; chat Pin to top removed (`SessionOrdering.pinned`); stream pins stay.
  `WorkbenchSidebar.swift`, `WorkbenchCentre.swift`, `WorkbenchInspectorTabs.swift`, `ConversationSidebar.swift`,
  `WorkspaceViews.swift`, `HomePage.swift`, `CommandPaletteView.swift`, `StreamStateMark.swift`, `MenuBarIcon.swift`. M. after:
  01.7a. flag: no. migration: no. mock: no. lane: A.
- 01.7c Popup and quick surfaces read `status`. `PopupHome.swift`, `PopupSession.swift`, `PopupScaffold.swift`,
  `QuickComposer.swift`, `QuickContext.swift`, `ChatHistoryPopover.swift`, `HistoryViews.swift`, `ThreadPanel.swift`. M. after:
  01.7a. flag: no. migration: no. mock: no. lane: A.
- 01.7d Ponds, Room and WorkPane views read `status`. `Ponds/PondHome.swift`, `Ponds/PondDashboard.swift`, `PondsModel.swift`,
  `PondStateViews.swift`, `Room/RoomTaskViews.swift`, `Room/RoomInspector.swift`, `Room/RoomHeader.swift`,
  `DuckAvatarRowView.swift`, `WorkPane/*`. M. after: 01.7a. flag: no. migration: no. mock: no. lane: A.
- 01.7e `SessionDetailView` and the composer and cards read `status`; the scan allowlist is empty. `SessionDetailView.swift`,
  `ChatComposerBox.swift`, `NativeCardsView.swift`, `NeedsYouCards.swift`, `QueueStack.swift`, `MessageViews.swift`. M. after:
  01.7a, 23.8. flag: no. migration: no. mock: no. lane: A.
- 01.8 Mac shows daemon notices and deletes `NotificationPolicy.detect` (call site `Broker/Broker.swift:357`); quiet when the
  daemon is down; ships in the same release as 01.5a. `Broker/Broker.swift`, `Policy/NotificationPolicy.swift`, `AppModel.swift`. M.
  after: 01.5b, 01.6a, 01.7a. flag: no. migration: no. mock: no. lane: A.
- 01.9a [early] Owner's Mac writes `status` (reason, text, since) into each Duck document (additive, sealed).
  `src/flotilla/service.ts` (~3485-3500), `src/shared/shapes.ts`. S. after: 01.4, 22.3. flag: no. migration: no. mock: no. lane: A.
- 01.9b Web `needsYouOf` (`webapp/src/pond/derive.ts:40`) reads the Duck document's `status` with the same reasons; Viewers still
  see none. `webapp/src/pond/derive.ts`, `webapp/src/state/ponds-store.ts`. S. after: 01.9a, 02.7. flag: no. migration: no. mock:
  no. lane: A.
- 01.10a Stall clock: `system/task_progress` advances a Duckling's `lastSeenAt` (`ducklings.ts:373` `feedTask`,
  `claude-runner.ts`), the Duck's clock is `activity().lastAt` (`claude-runner.ts:547`); `stalled` after 3 min with no event (10 min
  while a tool call is open); the 10/5 min constants in `attention.ts:61` go for native chats. `src/shared/chat-status.ts`,
  `src/native/ducklings.ts`, `src/native/claude-runner.ts`, `src/native/host.ts`, `src/fleet/attention.ts`. M. after: 01.2b, 23.8.
  flag: no. migration: no. mock: no. lane: A.
- 01.10b "Keep waiting": `POST /native/sessions/<id>/keep-waiting` resets the stall clock (in memory). `src/native/server.ts`,
  `src/native/host.ts`. S. after: 01.10a, 01.4. flag: no. migration: no. mock: no. lane: A.
- 01.11 Mac strip "No progress for 3 min · Stop / Keep waiting", also for a Duckling-only stall (`SessionDetailView.swift:684`
  hides it today), counted as "Stopped responding" in Needs you; presenter in Core. `SessionDetailView.swift`,
  `ChatExtrasViews.swift`, `NativeHostClient.swift`, `SqueakMacCore/Policy/StallStrip.swift` (new). S. after: 01.7e, 01.10b. flag:
  no. migration: no. mock: no. lane: A.

Spec 02, Pond standing

- 02.1 [early] `standingOf(pond, actor)` and `can(action)` over `decide` in `src/flotilla/pond-standing.ts` (`standing.ts` is
  taken by the (left) marks); `hostMac` checked against `startsOnThisMac` (`service.ts:1041`); matrix test; unknown role is Viewer;
  ADR 0006 updated (`decide` lives in `src/shared/pond-policy.ts`). `src/flotilla/pond-standing.ts` (new),
  `src/shared/pond-policy.ts`, `docs/adr/0006-pond-policy.md`. M. after: none. flag: no. migration: no. mock: no. lane: B.
- 02.2a [early] The 42 `pond.role === "owner"` Host Mac gates in `FlotillaService` read `standing.hostMac`; source scan of
  `service.ts`. `src/flotilla/service.ts`. M. after: 02.1, 22.3. flag: no. migration: no. mock: no. lane: B.
- 02.2b [early] The 25 permission-bearing role checks (`applyMemberAct :4735`, `receiveStart :4802`, `takeStart :4834`,
  `startsView :4919`, `verifyCommand :5067-5086`) and `actorOf`/`memberActor`/`allow`/`allowLive` (:1053-1095) go through standing.
  `src/flotilla/service.ts`, `src/flotilla/pond-standing.ts`. L. after: 02.2a. flag: no. migration: no. mock: no. lane: B.
- 02.3a [early] Remove the `caps` flags: `permissions.ts` `Caps`/`capsOf`, `native-phone.ts:587-598` reads `me.can`,
  `room-sync.ts:50,72,86` port, `PondView.me.caps` (`service.ts:469,531`); phone presence caps in `remote-bridge.ts` untouched.
  `src/flotilla/permissions.ts`, `src/fleet/native-phone.ts`, `src/flotilla/room-sync.ts`, `src/flotilla/service.ts`. S. after:
  02.2b. flag: no. migration: no. mock: no. lane: B.
- 02.3b `mount.ts:106` `canStartHere`, the start queue (`applyMemberAct`, `receiveStart`) and `commandRefusal` (`service.ts:5037`)
  take `standing` and `ChatStarter.plan`; one start answer. `src/flotilla/mount.ts`, `src/flotilla/service.ts`. M. after: 02.3a,
  22.4. flag: no. migration: no. mock: no. lane: B.
- 02.4 [early] `GET /ponds` and `GET /native/ponds/<id>` send `me.can`, `endOffer`, `statusLine`, `counts`, `canStartHere` as
  required fields (TS types lose `?`, snapshot path too); Swift stays lenient until 02.6a. `src/flotilla/service.ts` (types
  ~420-550), `src/flotilla/mount.ts`. S. after: 02.2b, 22.2. flag: no. migration: no. mock: no. lane: B.
- 02.5 [early] `Quota(limit, windowMs, now).take(key, at?)` replacing `takeStartSlot` (`service.ts:4951`), `takeArtifactSlot`
  (`:4966`), `RoomSync.takeSlot` (`room-sync.ts:531`, keeps its `t <= at` rule), `deviceAdds` (`service.ts:629`); limits table in
  `docs/ponds.md`. `src/utils/quota.ts` (new), `src/flotilla/service.ts`, `src/flotilla/room-sync.ts`, `docs/ponds.md`. M. after:
  22.3. flag: no. migration: no. mock: no. lane: B.
- 02.6a Mac Core: `PondCan` built only from daemon verdicts; delete `roleDefault` and `init(role:)` (8 Core sites), unknown role
  decodes as Viewer (`PondModels`), Core tests updated.
  `SqueakMacCore/Ponds/{PondPolicy,PondAccess,PondEndOffer,PondPeople,PondStates,PondLogic,PondDashboardPlan,PondSharing,PondModels}.swift`
  + tests. M. after: 02.4, 22.6. flag: no. migration: no. mock: no. lane: B.
- 02.6b Mac views take one `PondChrome`: the 8 view `PondCan(role:)` and 8 `?? .owner` sites, `PondHome:25`, `PondSheets:151`;
  source scan (no `PondCan(role`, no `?? .owner`). `PondsModel.swift`, `PondStateViews.swift`, `PondThreadView.swift`,
  `PondHome.swift`, `PondDashboard.swift`, `PondSettingsView.swift`, `RoomInspector.swift`, `DuckSubheader.swift`,
  `PondSheets.swift`. M. after: 02.6a, 01.7d. flag: no. migration: no. mock: no. lane: B.
- 02.7 [early] Web passes the real member id and the Pond's policy to `canOf`: `pond/derive.ts:41` `needsYouOf`,
  `views/People.tsx:113`, `views/parts.tsx:99`, `views/Pond.tsx:432`; strings that already exist on the Mac only.
  `webapp/src/pond/derive.ts`, `webapp/src/state/ponds-store.ts`, `webapp/src/views/{People,parts,Pond}.tsx`. S. after: none. flag:
  no. migration: no. mock: no. lane: B.
- 02.8a [early] Relay `pond-access.js` owns the leaving transitions (leave `:1310`, remove `:1427`/`ejectAccount :1265`,
  delete-pond `:1421`, revoke `:2156`, `revokeAccountIn`, `restoreAccount`, `peopleNote`), one idempotent order; `handler.js` calls
  it. `squeak_relay/pond-access.js` (new), `squeak_relay/handler.js`. L. after: 02.9a. flag: no. migration: no. mock: no. lane: B.
- 02.8b [early] `pond-access.js` takes the entering transitions: invite and join (`handleInvitation :1151`), Mac-driven add
  (`handlePondAccounts :1028`), role (`indexRole`), device add and remove (`:1459-1540`). `squeak_relay/pond-access.js`,
  `squeak_relay/handler.js`. L. after: 02.8a, 03.3. flag: no. migration: no. mock: no. lane: B.
- 02.9a [early] People tables always on: drop `SQUEAK_PEOPLE_TABLES` (`index.js:243`, `live/app-config.json`) and the 19
  `deps.people` guards in `handler.js`; tests always build people. `squeak_relay/index.js`, `squeak_relay/handler.js`,
  `cloud/catalyst-relay/test/*`. S. after: none. flag: no. migration: no. mock: no. lane: B.
- 02.9b `acctponds` shrinks to a per-account pointer (`pondId`, `ownerKey`, `left`, `deleted`), old rows reconciled on read;
  `/account/ponds` and `/overview` responses unchanged. `squeak_relay/handler.js`, `squeak_relay/pond-access.js`,
  `people-datastore.js`, `people-memory.js`, `clean-start.js`. M. after: 02.8b. flag: no. migration: yes (relay data; deploy relay
  first, reconcile on read). mock: no. lane: B.
- 02.10 Remove the daemon's old `/invites/<id>/accept|decline` aliases (`mount.ts`, flip `old-invites.test.ts`) and their Mac
  callers, and the git-ignored `cloud/catalyst-relay/client/` residue (local `rm`, listed in the PR). `src/flotilla/mount.ts`,
  `src/flotilla/old-invites.test.ts`, `PondsClient.swift`. S. after: 02.3b, 02.6b. flag: no. migration: no. mock: no. lane: B.

Spec 13, Ask the Owner

- 13.1a [early] `decide` marks grantable refusals `askable` (`start-duck`, `message-duck`); the Pond view adds `me.askable:
  string[]` beside `me.can` (values of `can` unchanged); web `can.ts` exposes it. `src/shared/pond-policy.ts`,
  `src/flotilla/pond-standing.ts`, `src/flotilla/service.ts`, `webapp/src/pond/can.ts`. S. after: 02.1, 22.3. flag: no. migration:
  no. mock: no. lane: B.
- 13.2a Access requests generalise pending starts (`pendingStarts`, `holdStart`/`takeStart`/`declineStart`,
  `service.ts:4830-4900`): `MemberAct` `ask` and `withdraw` (in `pond-wire` terms) with idempotency key; one open request per person
  per action; Decline blocks re-asking for 24 h; Member side `asked`. `src/flotilla/types.ts`, `src/flotilla/service.ts`,
  `src/flotilla/pond-standing.ts`, `src/shared/pond-wire.ts`. L. after: 13.1a, 02.2b, 02.5, 03.1, 21.6b. flag: no. migration: no.
  mock: no. lane: B.
- 13.2b Owner answers: Allow once (one-time grant honoured by `decide`, then replays the action; a start uses the Member's
  message), Always allow (writes the override: `startDucks: members` or `reachDucks: direct` for that person), Decline with reason;
  an `answer` owner-device act so the web Owner can answer through the Mac; routes in `mount.ts`. `src/flotilla/service.ts`,
  `src/flotilla/mount.ts`, `src/shared/pond-policy.ts`. M. after: 13.2a. flag: no. migration: no. mock: no. lane: B.
- 13.2c The request is an Owner-only Needs-you ask item (same item shape as a Duck question), never in the Room; notice through
  01.5a. `src/native/room.ts`, `src/shared/chat-status.ts`, `src/flotilla/service.ts`. M. after: 13.2a, 01.5a, 01.2c. flag: no.
  migration: no. mock: no. lane: B.
- 13.3 Owner's Mac offline: the request waits in `rposts` (already durable); the Member sees "<Owner> will see this when their Mac
  is back" from `ownerOnline`; relay test that an ask held 25 h is still listed. `src/flotilla/service.ts`,
  `cloud/catalyst-relay/test/room-cloud.test.ts`. S. after: 13.2a. flag: no. migration: no. mock: no. lane: B.
- 13.4a Mac Member: **Ask <Owner>** on every askable refusal (from `me.askable`), "Asked · waiting" with Withdraw; reuses
  `PondChrome.Start.askOwner`. `SqueakMacCore/Ponds/PondChrome.swift`, `Ponds/*`, `Room/*`. M. after: 13.2b, 13.3, 02.6b, 01.7d.
  flag: no. migration: no. mock: yes (`docs/mocks/2026-11-30/ask-the-owner`). lane: B.
- 13.4b Mac Owner: Needs-you item with notification (Allow once, Decline, Open), Always allow in the app only; replaces the old
  `approveStart` list (`PondDashboardPlan.swift:277-305`). `AppModel.swift`, `SqueakMacCore/Policy/NotificationContext.swift`,
  `PondDashboardPlan.swift`, `PondsModel.swift`. M. after: 13.2c, 13.4a, 01.8. flag: no. migration: no. mock: yes (same mock). lane:
  B.
- 13.5 Web: Owner sees and answers requests (answer sent as an owner-device act the Mac applies); Member control states.
  `webapp/src/pond/*`, `webapp/src/views/Pond.tsx`, `webapp/src/views/Duck.tsx`. M. after: 13.2b, 02.7. flag: no. migration: no.
  mock: yes (same mock). lane: B.
- 13.6 Always allow leaves one quiet Room line ("Sibhi let Asha start Ducks") through `RoomVoice`; Allow once leaves none.
  `src/flotilla/service.ts`, `src/native/room-voice.ts`. S. after: 13.2b. flag: no. migration: no. mock: no. lane: B.
- 13.1b Retire `startDucks: members-approval`: `readPolicy` (`pond-policy.ts:85`) reads it as `room` (also in per-person
  overrides), delete the `approval` branches, Swift `StartDucks` enum and picker, web; no `host_migrations` (the policy is in the
  signed Pond meta). `src/shared/pond-policy.ts`, `src/flotilla/service.ts`, `src/flotilla/room-sync.ts`,
  `SqueakMacCore/Ponds/PondPolicy.swift`, `PondChrome.swift`, `webapp/src/pond/can.ts` + tests. M. after: 13.4a, 13.4b, 13.5. flag:
  no. migration: yes (read-time: `members-approval` reads as `room`). mock: no. lane: B.
- 13.7a Typed asks: `RoomAsk` (`room.ts:227`) carries `format` (yes/no, choices, free text) and `urgency` (now, whenever);
  `post_to_room` `kind: needs` takes them (`agent-tools.ts:312`); a runtime `AskUserQuestion` maps its options to choices with
  urgency now; access requests carry them too. `src/shared/pond-wire.ts`, `src/native/room.ts`, `src/native/agent-tools.ts`,
  `src/native/room-turns.ts`. M. after: 13.2c, 03.1, 07.9a. flag: no. migration: no. mock: no. lane: B.
- 13.7b Daemon orders Needs you by urgency (sent order) and only urgent asks notify, in the one notice rule.
  `src/shared/chat-status.ts`, `src/fleet/runtime.ts`. S. after: 13.7a, 01.5a. flag: no. migration: no. mock: no. lane: B.
- 13.8a Mac draws choices as one-tap buttons and keeps the daemon's Needs-you order. `Ponds/*`, `Room/RoomTaskViews.swift`,
  `Room/RoomMessageViews.swift`, `NeedsYouCards.swift`. M. after: 13.7b, 13.4b, 01.7e. flag: no. migration: no. mock: yes (same
  mock; add urgency and choice states). lane: B.
- 13.8b Web draws choices as buttons and keeps the order. `webapp/src/pond/*`, `webapp/src/views/*`. S. after: 13.7b, 13.5. flag:
  no. migration: no. mock: yes (same mock). lane: B.

Spec 21, early piece (13.2 needs it)

- 21.6a [early] Idempotency `key` (8-80 chars) on `CommandDoc`/`readCommand` (`types.ts:242,682`), `MemberAct` (`:718-745`),
  `RoomInboxDoc` (`room-sync.ts:129,212`), daemon builders (`service.ts:4313,4421`) and web writers (`duck-format.ts:120`,
  `room-format.ts:121-137`); old documents still read. `src/shared/pond-wire.ts`, `src/flotilla/types.ts`,
  `src/flotilla/room-sync.ts`, `src/flotilla/service.ts`, `webapp/src/pond/{duck,room}-format.ts`. M. after: 03.1, 22.3. flag: no.
  migration: no. mock: no. lane: B.
- 21.6b Daemon ledger `idempotency_keys` (additive table, next `store.ts` migration) scoped by sender; checked in `verifyCommand`,
  `applyMemberAct`/`receiveStart` (a repeated start returns the first Duck) and `room-sync` ingest; key written after success with
  an in-flight guard; 7-day purge. `src/native/store.ts`, `src/flotilla/service.ts`, `src/flotilla/room-sync.ts`,
  `src/flotilla/bridge.ts`. M. after: 21.6a, 02.2b. flag: no. migration: yes (additive table; `native.db` backed up first). mock:
  no. lane: B.
- 21.6c Relay: repeated unsealed creating requests (invites, device requests, access requests' relay leg) with the same key return
  the first response for 24 h (new partition named in `relay-keys`); sealed documents keep their id and nonce defences.
  `squeak_relay/handler.js`, `squeak_relay/pond-access.js`, `squeak_relay/relay-keys.js`. S. after: 21.6a, 02.8b. flag: no.
  migration: no (new partition; deploy relay first). mock: no. lane: B.

Spec 03, shared wire shapes

- 03.1 [early] `src/shared/pond-wire.ts`: `Role`, `InviteState` (one spelling, `declined`), `TaskState` (with `dropped`),
  `ThreadState`, id and email normalising, all 28 relay kinds tagged (feed, Pond, write scope, relay-owned), and optional
  `access-request`/`access-answer`, `key`, `author`, ask `format`/`urgency`, Task `paused`; `scripts/gen-relay-wire.ts` writes
  `kinds.json` (byte-identical today) and `ids.js`; drift test. `src/shared/pond-wire.ts` (new), `scripts/gen-relay-wire.ts` (new),
  `squeak_relay/kinds.json`, `squeak_relay/ids.js` (new). M. after: none. flag: no. migration: no. mock: no. lane: C.
- 03.2a [early] `src/shared/pond-documents.ts` (Node-free) takes the Duck document readers and writers (thread, events, command,
  hold, member act) from `src/flotilla/types.ts`, which re-exports them; a Node-free event reader is extracted from
  `native/timeline.ts`. `src/shared/pond-documents.ts` (new), `src/flotilla/types.ts`, `src/native/timeline.ts`. M. after: 03.1,
  21.6a. flag: no. migration: no. mock: no. lane: C.
- 03.2b [early] `pond-documents.ts` takes the Room documents (`readRoomDoc`, `readInboxDoc`, `readRoomTaskDoc`, `roomDocOf`,
  `taskDocOf` from `room-sync.ts`). `src/shared/pond-documents.ts`, `src/flotilla/room-sync.ts`. M. after: 03.2a. flag: no.
  migration: no. mock: no. lane: C.
- 03.2c [early] Web `room-format.ts` and `duck-format.ts` become view mappers over the shared readers and writers (twins gone);
  round-trip test daemon writes, web reads. `webapp/src/pond/{room-format,duck-format,feed,session,derive}.ts`, `webapp/test`. M.
  after: 03.2b. flag: no. migration: no. mock: no. lane: C.
- 03.3 [early] Relay `kinds.js` derives feed, Pond, write-scope and relay-owned sets from `kinds.json` (`feed.js:28`,
  `client-gate.js:13`, `scoped.js:16-20`, `blobs.js:23`, `room-cloud.js:17`, `handler.js:106,111`); `relay-keys.js` names every
  partition key; one Pond id regex (`ids.js`), one null-safe `normEmail`, one `INVITE_TTL_MS`; edits to `handler.js` stay in its
  declaration block. `squeak_relay/kinds.js` (new), `squeak_relay/relay-keys.js` (new), `feed.js`, `client-gate.js`, `scoped.js`,
  `blobs.js`, `room-cloud.js`, `rules.js`, `handler.js`, `people.js`, `mail.js`, `clean-start.js`. M. after: 03.1, 02.9a. flag: no.
  migration: no. mock: no. lane: C.
- 03.4 [early] One sealing layout: `src/shared/box-layout.ts` (nonce, tag, x963 key size, HKDF info, `signedText`) used by
  `flotilla/crypto.ts`, `remote/remote-crypto.ts`, `flotilla/blobs.ts`, `shared/box.ts` and `member-box.ts`; the daemon stays
  synchronous Node crypto; shared vectors run on both paths. `src/shared/box-layout.ts` (new), `src/flotilla/crypto.ts`,
  `src/flotilla/blobs.ts`, `src/remote/remote-crypto.ts`, `src/shared/box.ts`, `src/shared/member-box.ts`. S. after: none. flag: no.
  migration: no. mock: no. lane: C.
- 03.5a [early] Fake relay moves: `webapp/src/relay/fake.ts` to `webapp/test/fake-relay.ts`; six importers fixed.
  `webapp/src/relay/fake.ts`, `webapp/test/*`. S. after: none. flag: no. migration: no. mock: no. lane: C.
- 03.5b [early] Contract suite: one scenario table run against the fake and the real `handler.js` over its in-memory stores;
  live-relay leg opt-in by env; mismatches found are `it.fails` with a ticket each. `webapp/test/relay-contract.test.ts` (new),
  vitest config. L. after: 03.5a, 03.3. flag: no. migration: no. mock: no. lane: C.

Spec 07, small shared pieces

- 07.5 One `pondOf(session)`: dedupe `projectOfSession` (`placement.ts:146`, `room.ts:272`), `projectIdOf` (`room.ts:1505`),
  `agent-tools.ts:871` and the raw `getProjectByRoot(s.cwd)` calls first (same answers), then match by `realpath` folder in a second
  commit; never by name. `src/native/placement.ts`, `src/native/room.ts`, `src/native/agent-tools.ts`, `src/native/host.ts`,
  `src/native/git-actions.ts`, `src/native/server.ts`, `src/native/workspaces.ts`. M. after: 01.2c, 07.4a. flag: no. migration: no.
  mock: no. lane: A.
- 07.1 [early] `writeJsonAtomic(file, value, {mode})` and `readJson(file, schema)` (zod, never throws) in
  `src/utils/json-file.ts`; adopt in the 8 fleet stores (`usage-stats`, `spawn-parents`, `room-moments`, `notify-settings`,
  `send-default`, `archived-sessions`, `project-inference`, `chat-presets`); `lid-sleep.writeFileAtomic` re-exports it.
  `src/utils/json-file.ts` (new), `src/fleet/*`. M. after: none. flag: no. migration: no. mock: no. lane: C.
- 07.2 [early] Adopt in the 11 voice JSON stores (`call-state`, `fillers`, `last-chat`, `settings`, `favorites`, `addon-pairing`,
  `callbacks`, `clip-store`, `pin-keeper`, `call-trace`, `call-history`); WAV and model-folder moves stay. `src/voice/*`. S. after:
  07.1. flag: no. migration: no. mock: no. lane: C.
- 07.3 [early] Adopt in the remaining TS JSON writers (`native/project-prefs`, `native/canvases`, `native/compact`,
  `cloud/config`, `cloud/hosted`, `squeak/orphan-watch`, `squeak/startup`, `remote/remote-bridge` x2, `addon-host`); the "Mac voice
  blocks" do not exist. `src/native/*`, `src/cloud/*`, `src/squeak/*`, `src/remote/remote-bridge.ts`, `src/addon-host.ts`. S. after:
  07.1, 12.1. flag: no. migration: no. mock: no. lane: C.
- 07.4a [early] One injected `Git` in `src/utils/git.ts` (`run(cwd, args, {timeout})` returning `{ok, stdout, stderr, code}`);
  adopt in `placement.ts:125-132` (its `Git` type becomes an alias), `git-actions.ts:212`, `git-pond.ts:26` through adapters that
  keep each caller's old return. `src/utils/git.ts` (new), `src/native/placement.ts`, `src/native/git-actions.ts`,
  `src/native/git-pond.ts`. M. after: none. flag: no. migration: no. mock: no. lane: C.
- 07.4b [early] Adopt in the rest of `native/`: `workspaces.ts`, `main-place.ts`, `checkpoints.ts`, `pond-changes.ts`,
  `disk-cleanup.ts`, `workspace-sources.ts`, `clone-deps.ts`, `version-history.ts`, `store.ts`, the one wrapper at
  `agent-tools.ts:528`; sync callers get `runSync`. `src/native/*`. M. after: 07.4a, 01.2a, 07.8. flag: no. migration: no. mock: no.
  lane: C.
- 07.4c [early] Adopt in `fleet/` (`spawn-parents.ts:169`, `diff-view.ts:265`, `project-inference.ts:53`, `git-state.ts:152`) and
  `flotilla/` (`index.ts:83`, `directory.ts`). `src/fleet/*`, `src/flotilla/index.ts`, `src/flotilla/directory.ts`. S. after: 07.4a,
  07.1. flag: no. migration: no. mock: no. lane: C.
- 07.6 [early] `src/voice/voice-constants.ts`: PIN format, length and tries, hold timings (call 11 min and memo 10 min stay two
  named values), sample rate; invite TTL is 03.3's, the recent window 01.1's. `src/voice/voice-constants.ts` (new), `src/voice/*`.
  S. after: 07.2. flag: no. migration: no. mock: no. lane: C.
- 07.7 [early] One stop-word list and tokenizer (`src/native/words.ts`; `decider.ts:84-91` and `room-tasks.ts:174-181` become
  wrappers with identical output); the two different `cleanSummary`s (`room-summary.ts:40`, `room-handoff-summary.ts:50`) are
  renamed `cleanStatusLine` and `cleanHandoffSummary`. `src/native/words.ts` (new), `src/native/decider.ts`,
  `src/native/room-tasks.ts`, `src/native/room-summary.ts`, `src/native/room-handoff-summary.ts`. S. after: 22.8. flag: no.
  migration: no. mock: no. lane: C.
- 07.9a `src/native/limits.ts` owns every Duck limit (`LIMITS` from `agent-tools.ts:477-485`, `MAX_STREAMS_PER_DUCK`/`POND` from
  `placement.ts:57-58`); each refusal says what to do ("leave a Stream first", "wait until 3:40"). `src/native/limits.ts` (new),
  `src/native/agent-tools.ts`, `src/native/placement.ts`. M. after: 07.8. flag: no. migration: no. mock: no. lane: C.
- 07.9b Limit ledgers go through `Quota`; the same refusal twice in a row stops retries and tells the person in one line.
  `src/native/limits.ts`, `src/native/agent-tools.ts`, `src/native/room-voice.ts`. M. after: 07.9a, 02.5. flag: no. migration: no.
  mock: no. lane: C.

Spec 06, residue

- 06.8 [early] Home Assistant voice "addon" names become "gateway": `src/voice/addon-*.ts` (6 files + tests), the `*_ADDON`
  constants (`addon-update.ts:56-87`), `AddonUpdater`, `AddonVersionCheck`, `ADDON_OPTIONS`, `OLD_ADDON`, `*AddonMove`
  (`cloud/move.ts`); HA's own "add-on" wording and Supervisor URLs stay. `src/voice/*`, `src/cloud/move.ts`, `src/squeak/app.ts`
  (imports). S. after: none. flag: no. migration: no. mock: no. lane: D.
- 06.3a [early] `utils/workspace-priority.ts`, `utils/branch-name.ts` and `ClaudeCodeAdapter` (`adapters/claude-code.ts`) move
  into `addons/conductor/` after `toClaudeCliModel` moves to `src/native/claude-model.ts`; `addons-guard.test.ts` snapshots every
  `src/` module add-ons import. `src/utils/*`, `src/adapters/claude-code.ts`, `src/native/claude-runner.ts`, `addons/conductor/*`,
  `src/addons-guard.test.ts`. S. after: none. flag: no. migration: no. mock: no. lane: D.
- 06.9a [early] Delete the five shipped `host_migrations` one-shots (`duck-names-no-digits`, `duck-names-are-masks`,
  `archived-to-off-duty`, `hide-move-notes`, `ducks-to-pond`; all in Mac 2.34.7 or earlier) and their tests; the table stays;
  `api-wait.ts` stays (it drives the live retry state), only `DEFAULT_AUTO_COMPACT_TOKENS` moves out. `src/native/store.ts`,
  `src/native/stream-migration.ts`, `src/native/host.ts`, `src/native/room.ts`, `src/native/api-wait.ts`,
  `src/native/project-settings.ts`. S. after: none. flag: no. migration: yes (removal; each ran in Mac 2.34.7 or earlier). mock: no.
  lane: D.
- 06.9b [early] Stop reading `session_ducks` (`duckForSession` old rows, `legacyDuckSessionIds`, `migrateDucks`,
  `migrateLegacyStateColumn`); the table is left in place. `src/native/store.ts`, `src/native/room.ts`. S. after: 06.9a. flag: no.
  migration: yes (removal; migrated since Mac 2.34.6). mock: no. lane: D.
- 06.9c [early] Delete `SQUEAK_CLEAN_START` (`flotilla/index.ts:37-41,321-324`, `service.startClean`, `clean-start.test.ts`), the
  relay's `clean-start.js` route and the doc lines; relay deployed separately. `src/flotilla/index.ts`, `src/flotilla/service.ts`,
  `squeak_relay/clean-start.js`, `squeak_relay/handler.js`, `docs/flags.md`, `docs/cloud-layer.md`. S. after: 03.3. flag: no.
  migration: no. mock: no. lane: D.
- 06.9d Delete the Pond `repair` plan (`flotilla/repair.ts`, `repair-cli.ts`, `squeak ponds-repair-plan`, `service.repairPonds`,
  boot call `index.ts:326-336`; shipped since Mac 2.24.0). `src/flotilla/repair.ts`, `src/flotilla/repair-cli.ts`,
  `src/squeak/cli.ts`, `src/flotilla/service.ts`, `src/flotilla/index.ts`. S. after: 06.5. flag: no. migration: yes (removal). mock:
  no. lane: D.
- 06.1a Fleet model: `hostSessionId`/`hostWorkspaceId`/`hostWaiting` lead in `fleet/types.ts`, `merge.ts`, `host-fixtures.ts`,
  `reply-router.ts`, `answer-command.ts`, `active.ts`, `src/types.ts`; `/state` (`runtime.ts:265-284`) sends both names;
  `withConductorHost` becomes `withHost`; the `conductor_session_id` column stays.
  `src/fleet/{types,merge,host-fixtures,runtime,reply-router,answer-command,active}.ts`, `src/types.ts`, fleet tests. M. after:
  01.3a, 02.3a, 07.4c. flag: no. migration: no. mock: no. lane: D.
- 06.1b Fleet and daemon wording: `fleet-controller.ts`, `hook-ingress.ts`, `radar.ts`, `window-tabs.ts`, `reply-types.ts`, the
  three observers, `squeak/app.ts`, `squeak/uninstall.ts`, `voice/favorites.ts`, `voice/fixtures.ts`, and the `src/native` comments;
  `conductor.json`, `CONDUCTOR_*` script env and `imported_conductor_sessions` stay (compatibility). `src/fleet/*`, `src/squeak/*`,
  `src/voice/{favorites,fixtures}.ts`, `src/native/*` (comments). M. after: 06.1a, 06.8. flag: no. migration: no. mock: no. lane: D.
- 06.1c Phone side: `remote-bridge.ts` sends `hostSessionId` beside `conductorSessionId` (aliases kept for the iPhone); Swift
  decode tests both. `src/remote/remote-bridge.ts` + tests. S. after: 06.1a, 01.3b. flag: no. migration: no. mock: no. lane: D.
- 06.2 Mac Core rename: `HostSession.conductorSessionId/conductorWorkspaceId` to `hostSessionId/hostWorkspaceId` (decoding both),
  `DaemonModels`, `DaemonAdapter`, `Answer`, `ChatExtras`, `SidebarTree`/`SidebarSections`, `AgentMarkAsset`, `Broker`, and
  `macos/Addons/Conductor`; setup names wait for 06.4. `SqueakMacCore/Model/HostSession.swift`, `SqueakMacCore/Adapters/*`,
  `SqueakMacCore/Policy/Sidebar*.swift`, `macos/Addons/Conductor/*`, tests. L. after: 06.1a, 01.7b, 01.7c, 01.7d, 01.7e. flag: no.
  migration: no. mock: no. lane: D.
- 06.3b Terminal replier (`terminal-reply`, `-process`, `-screen`, `terminal-addon-replier`) and Cowork
  (`observers/claude-cowork.ts`, the `cowork` dep in `fleet-monitor.ts:19,58,476`) move into `addons/claude-external` and
  `addons/codex-external`; `lastAgentMessage` extracted for `app.ts:75`; `hands.ts` stays. `src/fleet/terminal-*.ts`,
  `src/fleet/observers/claude-cowork.ts`, `src/fleet/fleet-monitor.ts`, `src/squeak/app.ts`, `addons/claude-external/*`,
  `addons/codex-external/*`. M. after: 06.3a, 06.1a. flag: no. migration: no. mock: no. lane: D.
- 06.3c Process liveness observer moves into the external add-ons; `LiveAgentProcess`, `classifyCommand`, `parseLsofOutput` stay
  in core (`fleet/process-table.ts`). `src/fleet/observers/process-liveness.ts`, `src/fleet/process-table.ts` (new), `merge.ts`,
  `runtime.ts`, `spawn-parents.ts`, `addons/*-external/*`. M. after: 06.3b. flag: no. migration: no. mock: no. lane: D.
- 06.4a Conductor specials leave Mac Core: `HostSession` extras, `DaemonAdapter.swift:35-64`, `SessionSource`, `AgentMarkAsset`,
  `NotifySettings` alias, `NewPages` (`.conductorWorkspacePlus` becomes a place kind), `MainPlace.swift:96-100`; setup names
  (`conductorInstalled`, `restartConductor`) become add-on-generic. `SqueakMacCore/Model/*`,
  `SqueakMacCore/Adapters/DaemonAdapter.swift`, `SqueakMacCore/Policy/NewPages.swift`, `SqueakMacCore/Ponds/MainPlace.swift`,
  `SetupChecklist.swift`. M. after: 06.2, 01.8, 22.6. flag: no. migration: no. mock: no. lane: D.
- 06.4b Core Mac views use the place kind (`NewChatController.swift:189`, `WorkbenchCentre.swift:599`, `QuickComposer`,
  `QuickContext`, `NewThreadComposer`, `WorkbenchSidebar`, `ChatActions`, `CommandPaletteView`, `PopupHome`, `AgentMark`,
  `DemoData`). `macos/Sources/SqueakMac/*`. M. after: 06.4a. flag: no. migration: no. mock: no. lane: D.
- 06.5 Firebase leaves Ponds: `legacyRelay` and the `unsupported` path (`service.ts:652,1669,2969`,
  `invites-port.ts:85-88,249-255`), `location: unknown` becomes `CloudLocation` (`service.ts:249,356,361`), wording
  (`service.ts:194`, `relay.ts:15`); the phone channel and Cliq stay on Realtime Database; `/firebase/*` control routes untouched.
  `src/flotilla/service.ts`, `src/flotilla/invites-port.ts`, `src/flotilla/relay.ts`, `src/flotilla/mount.ts`, tests. S. after:
  02.2b. flag: no. migration: no. mock: no. lane: D.
- 06.6a Mac drops "older daemon" fallbacks in Ponds and Room (73 lines in 21 files: `PondModels`, `PondStates`,
  `PondDashboardPlan`, `PondsClient`, `PondPolicy`, `RoomModels`, ...); genuinely optional fields stay lenient.
  `SqueakMacCore/Ponds/*`, `SqueakMacCore/Room/*`. M. after: 02.6b, 01.7d. flag: no. migration: no. mock: no. lane: D.
- 06.6b Same in Adapters, Broker and Model (`DaemonModels`, `NativeHostClient`, `DaemonClient`, `HostSession`, `NativeAdapter`)
  and `NativeStatus` goes (the Conductor add-on's observer emits the new status words only; the `store.ts` positional status migration stays, since deleting it shifts every later `user_version` step).
  `SqueakMacCore/Adapters/*`, `SqueakMacCore/Model/*`, `src/fleet/observers/squeak-native.ts`, `src/native/store.ts`. M. after:
  06.2, 06.6a, 12.2. flag: no. migration: no. mock: no. lane: D.
- 06.6c Same in Channels, Policy, Timeline, Updates and the app views (`VoiceSettings`, `CloudLayer`, `ChannelModels`,
  `AppModel*.swift`). `SqueakMacCore/{Channels,Policy,Timeline,Updates}/*`, `macos/Sources/SqueakMac/*`. M. after: 06.6b. flag: no.
  migration: no. mock: no. lane: D.
- 06.7a Remove QR and code pairing (`remote-bridge.ts` `startPairing`, `answerPairing`, pairing reads, `app.ts:898` `pair` route,
  Mac `pairingOpen` decode) keeping the six-digit code web account approvals show; delete `ROOM_READ_KINDS`
  (`webapp/src/pond/room-format.ts:18`, unused). `src/remote/remote-bridge.ts`, `src/remote/remote-crypto.ts`, `src/squeak/app.ts`,
  `ChannelModels.swift`, `webapp/src/pond/room-format.ts`. S. after: 06.1c. flag: no. migration: no. mock: no. lane: D.
- 06.7b Relay drops the `pairing` kind (through the 03.1 generator) and its handler notes; deployed with the next relay release.
  `src/shared/pond-wire.ts`, `squeak_relay/kinds.json`, `squeak_relay/handler.js`. S. after: 06.7a, 03.3. flag: no. migration: no.
  mock: no. lane: D.

Spec 24, acceptance

- 24.2 Phase 2 release; owner checks invite, join on web, permissions, Delete Pond, the status cases (#141-#144), a long Duckling
  run never reading as stuck, Duck limits, and Ask the Owner. S. after: 01.9b, 01.11, 07.5, 02.9b, 02.10, 13.6, 13.1b, 13.8a, 13.8b,
  21.6c, 03.2c, 03.4, 03.5b, 07.3, 07.4b, 07.6, 07.7, 07.9b, 06.9b, 06.9c, 06.9d, 06.1b, 06.3c, 06.4b, 06.6c, 06.7b. flag: no.
  migration: no. mock: no. lane: -.

### Phase 3: Ducks and Streams (08, 11, 21 part 1, 16)

Checked against master `8509870d` by the phase-3 planner (2026-11-30); briefs with lines, first failing tests and lanes
are in `docs/specs/phase-3-briefs.md`. 27 slices became 47: splits keep the id with a letter (the first letter keeps the
original issue); an `after:` in a later phase naming a bare id means the whole family. Two small mock slices (08.0,
21.0) gate 08.6 and 21.12.

Spec 08, duck lifecycle

- 08.0 Mock additions: the Room mock gets the Task card's "Stopped by Sibhi" state with Continue and Drop, and the "Ducks
  paused, waiting for a person" line. `docs/mocks/2026-11-30/room/index.html`. S. after: none. flag: no. migration: no.
  mock: this is the mock (owner approves).
- 08.1a Nothing closes on a timer: delete `IdleCloser` (`src/native/idle-closer.ts`, wired in `src/native/main.ts`),
  `retireIdleDucks` and `retireStaleDucksOnce` (`src/native/room.ts`) and their tests. S. after: none. flag: no.
  migration: no. mock: no.
- 08.1b Closed keeps its name and can get work: `updateDuck`/`createDuck` stop releasing the name, `freshDuckName` counts
  Closed names as taken; `liveDucks`, `hand_off`, `claim`, `openFor`, `duckCandidates` and the Duck-mention wake accept
  Closed Ducks; any delivery that starts a turn opens the Duck; `heading` uses the name. `src/native/store.ts`, `src/native/placement.ts`,
  `src/native/agent-tools.ts`, `src/native/room-tasks.ts`, `src/native/room.ts`. L. after: 08.1a, 13.7a. flag: no. migration: no.
  mock: no.
- 08.1c Migration "closed-ducks-keep-names": back up `native.db`, then give every Closed Duck its `last_name` back unless
  an Open Duck wears it (then a fresh name); adds the shared backup-first helper later migrations reuse.
  `src/native/store.ts`. S. after: 08.1b. flag: no. migration: yes (`host_migrations`, backup first). mock: no.
- 08.2 A Closed Duck's question shows in the Room and Needs you without opening it; a Member's direct message (flotilla
  `send`) never changes the flag; pinned by tests. `src/native/room.ts`, `src/native/host.ts`, `src/flotilla/index.ts`. S.
  after: 08.1b. flag: no. migration: no. mock: no.
- 08.3a Mac Duck tabs come from the daemon's Open Ducks: `TabStore` drops persisted `.duck` tabs and draws the roster's
  Open list; file and item tabs keep their own list. `SqueakMacCore/Policy/TabStore.swift`, `AppModel.swift`,
  `WorkPane/PondWorkspaceTabStrip.swift`. M. after: 08.1b, 01.8. flag: no. migration: no (old UserDefaults keys ignored).
  mock: no.
- 08.3b Closing or opening a Duck tab (strip, menu, ⌘W) sends `open` through one `NativeHostClient.setDuckOpen`; delete
  `closedChatTabs` for Ducks and the "closing a tab never closes the duck" path. `AppModel+Ducks.swift`,
  `NativeHostClient.swift`, `WorkbenchCentre.swift`, `RoomRoster.swift`, `RoomClient.swift`. M. after: 08.3a, 06.6b. flag:
  no. migration: no. mock: no.
- 08.4a Mac roster and headings use the Duck's name when Closed (dimmed already). `SqueakMacCore/Room/RoomRoster.swift`,
  `SqueakMacCore/Room/RoomDucks.swift`. S. after: 08.1b. flag: no. migration: no. mock: no.
- 08.4b Web roster: the cloud thread document carries the Duck's name and `open`; the web dims Closed Ducks and uses names.
  `src/flotilla/types.ts`, `src/flotilla/service.ts`, `webapp/src/pond/duck-format.ts`, `webapp/src/views/Pond.tsx`. M.
  after: 08.1b, 03.2c, 13.8b. flag: no. migration: no. mock: no.
- 08.5 Stop: `interrupt` carries who stopped; it ends the turn and every Duckling of it; a held Task keeps its holder and
  gets `stopped {by, at}` instead of turning `blocked`; Continue and Drop act on it; waiting Tasks stay waiting.
  `src/native/server.ts`, `src/native/host.ts`, `src/native/room-tasks.ts`, `src/native/ducklings.ts`. M. after: 08.1b,
  01.10b. flag: no. migration: no. mock: no.
- 08.6a Mac Task card draws "Stopped by Sibhi" with Continue and Drop. `Room/RoomTaskViews.swift`,
  `SqueakMacCore/Room/RoomTasks.swift`. S. after: 08.5, 08.0, 13.8a. flag: no. migration: no. mock: yes (08.0).
- 08.6b Web Task line reads "Stopped by Sibhi" (text only; buttons come with the web Task card, 17.6).
  `webapp/src/pond/room-format.ts`, `webapp/src/views/Pond.tsx`. S. after: 08.5, 08.4b. flag: no. migration: no. mock: no.

Spec 11, Streams in the sidebar

- 11.1a `PondStreams` module: `streamsOf(pondId)` from workspace rows, `duck_streams` and a per-Stream rollup (spec 01);
  `join` and `leave` wrap `Placement.openStream`/`leaveStream`. `src/native/pond-streams.ts` (new),
  `src/native/placement.ts`. M. after: 01.1. flag: no. migration: no. mock: no.
- 11.1b Streams Git knows about: working copies from `git worktree list` (made outside Squeak too) appear as Streams
  without a row until a Duck joins; +/− counts cached per Stream. `src/native/pond-streams.ts`,
  `src/native/workspace-sources.ts`, `src/fleet/git-state.ts`. M. after: 11.1a. flag: no. migration: no. mock: no.
- 11.2a `duck_streams` the only membership (store): migration records implied memberships (`ducks.workspace_id`, the
  current chat's Stream) once; `ducksInStream` stops reading the column; writes to `ducks.workspace_id` stop; dead
  `ducksInWorkspace` goes. `src/native/store.ts`. M. after: 11.1a, 08.1c. flag: no. migration: yes (`host_migrations`,
  backup first). mock: no.
- 11.2b Readers follow: `room.ts` `placeOf` fallback in `duckView` goes, `placement.ts` resolve by Duck,
  `agent-tools.ts` and `host.ts` branch reads use `duck_streams`. `src/native/room.ts`, `src/native/placement.ts`,
  `src/native/agent-tools.ts`, `src/native/host.ts`. M. after: 11.2a, 16.6. flag: no. migration: no. mock: no.
- 11.3a `/state` carries `pondStreams` per Pond (`id, name, branch, main, ducks, status, added, removed, lastActiveAt`)
  from a cached PondStreams snapshot; no git in the `/state` path; the ETag changes on a membership write.
  `src/fleet/runtime.ts`, `src/native/main.ts`, `src/shared/shapes.ts`. M. after: 11.1a, 01.4. flag: no. migration: no.
  mock: no.
- 11.3b Stream changes are live: watch each Pond's `.git/worktrees`, check merges on fetch and pull-request state,
  `onMergedOrRemoved` drops memberships and refreshes the snapshot. `src/native/pond-streams.ts`,
  `src/native/placement.ts`. M. after: 11.3a, 11.1b, 11.2a. flag: no. migration: no. mock: no.
- 11.4a Mac sidebar draws `pondStreams`: Main first, then Streams by activity, one mark slot, change counts and last
  activity on the second line; delete `DuckList.groups`, `DuckGroupPrefs` and the "main" labels. `WorkbenchSidebar.swift`,
  `SidebarSections.swift`, `SidebarTree.swift`, `SqueakMacCore/DuckMode.swift`, `AppModel+Projects.swift`. M. after:
  11.3a, 11.2b, 08.3b, 22.5. flag: no. migration: no. mock: yes (`docs/mocks/2026-11-30/streams-and-images`).
- 11.4b "Which Duck?" popout (0, 1, 2+ Ducks), "New Duck in this Stream" (role picker), a non-Git Pond opens its Room.
  `WorkbenchSidebar.swift`, new `StreamDuckPopout.swift`, `AppModel.swift`. M. after: 11.4a, 22.8. flag: no. migration:
  no. mock: yes (same).
- 11.5 Stream setup file `.squeak/streams.json` in the Pond's repository (branch prefix, files to copy, setup commands),
  merged with the Mac's own project settings (per-Mac wins field by field, copy lists add up); `conductor.json` and
  `.worktreeinclude` stay as fallbacks. `src/native/stream-setup.ts` (new), `src/native/project-settings.ts`,
  `src/native/workspaces.ts`. M. after: none. flag: no. migration: no. mock: no.
- 11.6a A new Stream's setup commands run under the starting Duck's approvals (today they run as the daemon), copies
  first. `src/native/workspaces.ts`, `src/native/scripts.ts`, `src/native/host.ts`. M. after: 11.5, 11.2b. flag: no.
  migration: no. mock: no.
- 11.6b A working copy that appears outside Squeak sets itself up once per Mac (recorded); the Member's-Mac case is
  26.16's. `src/native/pond-streams.ts`, `src/native/workspaces.ts`. M. after: 11.6a, 11.3b. flag: no. migration: no.
  mock: no.

Spec 16, Room and Duck chats (runs before 21)

- 16.1a Remove `send_to_chat` (tool, handler, limits, every description and guide that names it); old
  `squeak/agent-message` rows still render; `list_chats` and `read_chat` stay. `src/native/agent-tools.ts`,
  `src/native/room.ts`, `src/native/thread-context.ts`, `agent-plugin/skills/squeak/SKILL.md`. S. after: 08.1b. flag: no.
  migration: no. mock: no.
- 16.1b A mention reaches the Duck's chat with a `fromRoom` link (the Room turn records the post id) and the reply still
  goes back to the Room. `src/native/room.ts`, `src/native/host.ts`, `src/native/room-turns.ts`. M. after: 16.6. flag: no.
  migration: no. mock: no.
- 16.2a `RoomTrace`: a direct turn that edited files, pushed or showed an artifact writes one plain-words line through the
  finish writer and RoomVoice, naming the sender, `onBehalf` and turn id set; quiet rule applies. `src/native/room-trace.ts`
  (new), `src/native/room-finish.ts`, `src/native/timeline-log.ts`, `src/native/main.ts`. M. after: 16.1b. flag: no.
  migration: no. mock: no.
- 16.2b Trace lines coalesce within 30 minutes per Duck and person (one updated line), private Ducks leave none (a port
  from Flotilla), Members get the line. `src/native/room-trace.ts`, `src/native/store.ts`, `src/flotilla/room-sync.ts`,
  `src/flotilla/service.ts`. M. after: 16.2a, 13.1b. flag: no. migration: no. mock: no.
- 16.3 `start_chat` follows `startDucks` and posts "Upma started Kiwi to check the tests". `src/native/agent-tools.ts`,
  `src/native/room-voice.ts`. S. after: 22.4, 02.3b, 16.1a. flag: no. migration: no. mock: no.
- 16.4 Wake rule pinned: a Duck wakes only on an @mention, the decider's pick or a change to its own Task (a comment on
  its plan card counts); a direct chat never makes a Task. `src/native/room.ts`, `src/native/room-tasks.ts`. S. after:
  16.1a. flag: no. migration: no. mock: no.
- 16.5a Mac draws trace lines collapsed with Details to the turn and Duck-to-Duck lines collapsed by default; decode
  `onBehalf` (the Mac reads `fallback` today). `Room/RoomFlatRows.swift`, `SqueakMacCore/Room/RoomMessages.swift`,
  `SqueakMacCore/Room/RoomModels.swift`. M. after: 16.2a, 08.6a. flag: no. migration: no. mock: yes
  (`docs/mocks/2026-11-30/room`).
- 16.5b Web: Room posts carry `level`, `turnId`, `onBehalf` and the Duck-to-Duck target; web draws both kinds collapsed.
  `src/flotilla/room-sync.ts`, `webapp/src/pond/room-format.ts`, `webapp/src/views/Pond.tsx`. M. after: 16.2b, 08.6b,
  03.2c. flag: no. migration: no. mock: yes (same).
- 16.6 Wake cap: Ducks waking each other with no person in between stop after 8 in a row; the Room shows "Ducks paused,
  waiting for a person"; a person's post resets it. `src/native/room.ts`, `src/native/room-voice.ts`. S. after: 16.4. flag:
  no. migration: no. mock: no.

Spec 21, one conversation, part 1

- 21.0 Mock addition: queued messages in a Duck chat (sender's name, Withdraw, Edit, Send now) on Mac and web.
  `docs/mocks/2026-11-30/streams-and-images/index.html` or a new `chat-queue` mock. S. after: none. flag: no. migration: no.
  mock: this is the mock (owner approves).
- 21.1a `Conversation.routeRoomPost(post, ctx)`: the one routing table (thread reply → that thread's Duck, @mention → the
  named Duck, work-like → the decider, else nobody), pure, with a table test over every case. `src/native/conversation.ts`
  (new). S. after: none. flag: no. migration: no. mock: no.
- 21.1b Conversation takes over delivery: `Room.wake` and the `RoomTasks` post watcher call `routeRoomPost`; the wake cap
  counter moves in; thread replies are today's plan-card comments (Task-root replies arrive with 19.1).
  `src/native/conversation.ts`, `src/native/room.ts`, `src/native/room-tasks.ts`. M. after: 21.1a, 16.1b, 11.2b. flag: no.
  migration: no. mock: no.
- 21.7a Idempotent Room actions in the daemon: the owner's Room post, Task actions and Ask answers accept a client `key`;
  a post with a key gets the id `c-<key>` so the existing duplicate check drops a retry; a repeated Ask answer is a quiet
  no-op, not 409. `src/native/server.ts`, `src/native/room.ts`, `src/native/room-tasks.ts`, `src/native/host.ts`. M. after:
  21.6b, 21.1b, 16.2b. flag: no. migration: no. mock: no.
- 21.7b Mac `RoomClient` send, act and answer attach a key and reuse it on an uncertain retry. `RoomClient.swift`,
  `NativeHostClient.swift`. S. after: 21.7a, 08.3b. flag: no. migration: no. mock: no.
- 21.7c Web attaches the key on Room actions (posts already reuse the document id). `webapp/src/pond/session.ts`,
  `webapp/src/pond/room-format.ts`. S. after: 21.7a, 21.6c, 16.5b. flag: no. migration: no. mock: no.
- 21.8 `author` as a field on every chat item: `author_kind` beside `author_id`/`author_name`, approver on resolved
  requests, Room deliveries pass their author (a mention from Asha is stored as Asha's, not the owner's).
  `src/native/store.ts`, `src/native/host.ts`, `src/native/types.ts`, `src/native/main.ts`. M. after: 03.1, 16.1b, 08.5.
  flag: no. migration: yes (additive columns; old rows read as the owner, as today). mock: no.
- 21.9a Mac reads `author`: Room and Duck senders get an author chip, approvals show who approved; no text prefixes.
  `SqueakMacCore/Native/NativeTranscript.swift`, `SessionDetailView.swift`, `MessageViews.swift`. S. after: 21.8, 01.11.
  flag: no. migration: no. mock: no.
- 21.9b Web reads `author` on the Duck page. `webapp/src/pond/duck-format.ts`, `webapp/src/views/Duck.tsx`. S. after: 21.8,
  21.7c. flag: no. migration: no. mock: no.
- 21.10 Pure `routeIncoming(message, turn)`: steer, queue, stop or drop by who sent it and who started the turn; table test
  of every case. `src/native/route-incoming.ts` (new). S. after: none. flag: no. migration: no. mock: no.
- 21.11 Wire it in: `host.send`, the Room delivery and the Member bridge call `routeIncoming`; stop and drop outcomes;
  only the sender or the Owner may withdraw, edit or promote a queued message (routes exist). `src/native/host.ts`,
  `src/native/server.ts`, `src/flotilla/bridge.ts`. M. after: 21.10, 21.8, 21.1b. flag: no. migration: no. mock: no.
- 21.12a Mac queued cards show the sender and read Withdraw, Edit, Send now (the cards exist). `NativePending.swift`,
  `NativeChatViews.swift`, `AppModel+Native.swift`. S. after: 21.11, 21.9a, 21.0. flag: no. migration: no. mock: yes
  (21.0).
- 21.12b Web shows queued messages with Withdraw, Edit, Send now through the Member bridge. `webapp/src/views/Duck.tsx`,
  `src/flotilla/bridge.ts`. M. after: 21.11, 21.9b, 21.0. flag: no. migration: no. mock: yes (21.0).
- 21.13 Ducklings never exceed their Duck: a subagent may not ask people (`AskUserQuestion` denied, surfaced through the
  Duck), may not call `start_chat` or `hand_off`, may not start Ducklings; permissions already follow the parent.
  `src/native/claude-runner.ts`, `src/native/agent-tools.ts`. M. after: 13.7a. flag: no. migration: no. mock: no.

Spec 24, acceptance

- 24.3 Phase 3 release; owner checks Closed equals tab closed, nothing closes on a timer, Streams live, trace lines, no
  stray Stream lines, Stop, Stream setup, queued messages. S. after: 08.2, 08.4a, 11.4b, 11.6b, 16.3, 16.5a, 21.7b,
  21.12a, 21.12b, 21.13. flag: no. migration: no. mock: no.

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
  `host_migrations` key, and phases must not release two untested migrations together. Phase 3 has three (08.1c, 11.2a, 21.8, the
  last additive); the phase-3 planner keeps 21.8 in phase 3 and 08.1c adds the shared backup-first helper.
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
- Phase-2 planner's calls for the owner's veto (2026-11-30): thirteen, listed in `docs/specs/phase-2-briefs.md` ("Planner
  calls"). The ones people would notice: Telegram and Cliq push only approvals, questions and plans; a chat with an open tool
  call reads stalled after 10 minutes, not 3; QR pairing goes for old iPhones; `members-approval` retires only after Ask the
  Owner ships on Mac and web.
- Phase-3 planner's calls for the owner's veto (2026-11-30): seventeen, listed in `docs/specs/phase-3-briefs.md` ("Planner
  calls"). The ones people would notice: Closed Ducks get their old names back unless an Open Duck wears them; a stopped
  Task stays held as "Stopped by Sibhi" instead of turning blocked; Stream setup commands from the shared file ask under the
  Duck's approvals; a Member's direct message never opens a Closed Duck, but a Member's @mention does.
