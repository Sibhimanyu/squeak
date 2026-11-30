# Phase 3 briefs: Ducks and Streams (08, 11, 16, 21 part 1)

Prepared 2026-11-30 by the phase-3 planner while phases 1 and 2 are built. Every slice was checked against master
`8509870d` (four code surveys). The slice lines live in `PLAN.md` (phase 3); each slice is a sub-issue of #149 with
`blocked by` edges matching `after:`. This file is what a builder agent reads: goal, files with lines, the failing test
to write first, done-when and risks. Line numbers are from `8509870d`; phases 1 and 2 move many of them, so search by
symbol.

Rules for every builder (from `AGENTS.md`): one slice per worktree; write the failing test first, beside the code; shape
changes regenerate fixtures and run both suites (`docs/agents/phone-channel.md`); `npm run ci` and, for Mac work,
`macos/scripts/test.sh` green; never `npm run build` in the live checkout, never `squeak start`; relay slices deploy relay
first, then web, then the Mac release; `native.db` migrations back up first under their own `host_migrations` key.

## What changed from the plan

- 27 slices became 47: 20 new issues. Splits: 08.1 (three), 08.3, 08.4, 08.6, 11.1, 11.2, 11.3, 11.4, 11.6, 16.1, 16.2,
  16.5, 21.1, 21.7 (three), 21.9, 21.12; new mock slices 08.0 and 21.0. A split keeps its id with a letter; the first
  letter keeps the original issue; an `after:` in later phases naming the bare id means the whole family (GitHub edges
  from 17.2, 17.3, 17.4, 19.2, 05.17, 26.3, 26.14 and 26.16 now point at the family's last letter as well).
- Sizes corrected: 08.1 was more than a day (the name is released in about eight places and the migration can make
  duplicate names); 21.10 is S (a pure function); 21.11 is M, not L (the queue store, withdraw, edit, promote-to-steer and
  send-now routes already exist); 16.4 is S (mostly pinning tests: no path makes a Task from a direct chat today); 21.9 and
  21.12 are S each per surface.
- Pointers corrected: the open flag is `ducks.state` (`'open'`/`'closed'`), set by `room.ts:1391 setOpenById` and the
  routes `server.ts:821` (`/ducks/:id/state`) and `:898` (`/sessions/:id/state`); the 24-hour close is
  `retireStaleDucksOnce` under the `once_flags` key `ducks-duty-cleanup-v1`, not `host_migrations`; `idle-closer.ts` is
  wired in `main.ts:10,154`, not `room.ts`. The Mac roster is `SqueakMacCore/Room/RoomRoster.swift`, not
  `RoomFlatRows.swift`. Stream logic lives in `placement.ts` (`liveDucks` :160, `openStream` :261, `leaveStream` :334,
  `landed` :477); `git-pond.ts` only makes a folder a Git Pond. `/state` (`fleet/runtime.ts:314-395`) has no Ponds array;
  Pond fields live on `GET /native/directory` (`flotilla/directory.ts:242`, `DirStream` :65). The wake cap (16.6) cannot
  live in `conversation.ts` (21.1 creates that file later); it starts in `room.ts`. 21.8's shape lives in
  `src/native/types.ts` (`MessageAuthor` :166), not `pond-wire.ts`. 11.6 does not touch `agent-tools.ts`; setup runs in
  `workspaces.ts:441 runSetup`.
- Already built: Closed Ducks already reach the decider (`room-tasks.ts:925 deciderPool`) and already show their questions
  in the Room and Needs you without opening (`room.ts:1141`, `:1333 askOf`), so 08.2 is mostly tests; a person's mention,
  a person's message and Task delivery already reopen a Duck (`room.ts:546`, `server.ts:747`, `room-tasks.ts:1526,1564`);
  Room replies already go back to the Room (`room-tasks.ts:1704 settleRoomTurn`, `room.ts:940 settleSteers`); a Room post
  with an existing id is already dropped (`room.ts:408`), which 21.7a reuses; `messages.author_id/author_name` and
  `queue.author_*` already exist (`store.ts:114-117`); Mac queued cards with Steer, Edit and Delete already exist
  (`NativeChatViews.swift:81-156`); Ducklings already share the Duck's permission check (`claude-runner.ts:706-748`); the
  setup script, `.worktreeinclude` copying and per-Mac project settings already exist (`workspaces.ts:441-488,660-673`,
  `project-settings.ts:92`).
- Bugs found on the way: the Mac decodes `fallback` where the daemon sends `onBehalf` (`RoomModels.swift:88,103`), so the
  on-behalf mark never shows (fixed in 16.5a); a Duck's @mention of a Room-asked Duck is stored as the owner's text
  ("[Room] Asha mentioned you:" with no author, `main.ts:101`), fixed in 21.8; a Room mention always steers, so Asha's
  mention steers Sibhi's turn (`main.ts:102`), fixed in 21.11.

## Planner calls (for the owner's veto)

1. 08.1 no longer waits for 01.4: nothing in it reads status. It waits for 13.7a instead (the last phase-2 slice on
   `room.ts` and `agent-tools.ts`).
2. Recovered names (08.1c): a Closed Duck gets its old name back unless an Open Duck now wears it; then it gets a fresh
   one. No two Ducks in a Pond share a name.
3. Any delivery that starts a turn opens a Closed Duck, including a Member's @mention or a Task a Member's post leads
   to; a Member's direct message from the web chat page does not change the flag (ADR 0007: a Member opens the chat as a
   page).
4. Stop (08.5): a held Task gets `stopped {by, at}` instead of turning `blocked`; Continue sends the Duck a short "carry
   on" with the same holder; Drop drops it; Tasks waiting for that Duck stay waiting.
5. The web Task line reads "Stopped by Sibhi" as text only; Continue and Drop buttons arrive with the web Task card (17.6).
6. Working copies Git knows about but no Duck has joined are listed as Streams without a database row; a Duck joining
   one adopts it as a row (11.1b). No rows appear for worktrees nobody uses.
7. `pondStreams` rides on `/state` (long-polled, live) as the spec says, not on the 60-second directory; the directory's
   `streams` stays as it is until the route tables (04).
8. The Stream setup file is `.squeak/streams.json` in the repository; the per-Mac override is the Mac's existing project
   settings in `native.db`, not a second file; `conductor.json` scripts and `.worktreeinclude` stay as fallbacks (06 keeps
   `conductor.json` for compatibility).
9. Setup commands from the shared file run under the starting Duck's approvals (today the daemon runs them unasked). The
   Member's-Mac case stays in 26.16.
10. A comment on a Duck's own plan card counts as "a change to its own Task" and still wakes it (16.4).
11. The wake cap (16.6) is per Pond, counts Duck-to-Duck wakes since the last person's post, and lives in `room.ts`
    until 21.1b moves it into `Conversation`.
12. 21.1 routes only today's reply shapes (plan-card comments) as thread replies; replies on Task roots arrive with
    threads (19.1, phase 4).
13. Reactions leave 21.7: the daemon has none yet; 17 and 19 add them with keys from the start.
14. 21.8 stays in phase 3 (additive columns; old rows read as the owner, as today). Phase 3 ships three `native.db`
    migrations (08.1c, 11.2a, 21.8), each with its own key and a backup; the builder of each tests it on a copy of a real
    `native.db` before merge.
15. 16.1b's `fromRoom` link rides on the Room turn record (`room-turns.ts` `TurnBase.room` gains the post id): no new
    column.
16. 21.13: a Duckling may not call `start_chat` or `hand_off`, and its `AskUserQuestion` is denied with a message telling
    it to return the question to its Duck; nested Agent calls from a Duckling are denied.
17. 08.1a (no idle timer) could land before the phase-2 release as a fix: Ducks would simply stop closing after an hour.
    Planned for phase 3; the master may pull it forward.

## Phase-1 and phase-2 slices this phase waits on (all open on 2026-11-30 unless marked)

01.1 (#183) for 11.1a; 01.4 (#186) for 11.3a; 01.8 (#190) for 08.3a; 01.10b (#418) for 08.5; 01.11 (#193) for 21.9a;
02.3b (#420) and 22.4 (#158) for 16.3; 03.1 (#213) for 21.8; 03.2c (#433) for 08.4b and 16.5b; 06.6b (#446) for 08.3b;
13.1b (#427) for 16.2b; 13.7a (#210) for 08.1b and 21.13; 13.8a (#211) for 08.6a; 13.8b (#429) for 08.4b; 21.6b (#430) for
21.7a; 21.6c (#431) for 21.7c; 22.5 (#159) for 11.4a; 22.8 (#162) for 11.4b. 12.1 (#164) is closed, so 21.11 no longer
waits on it. These edges are in each slice's `after:`.

## Lands before the phase-2 release (behaviour-neutral)

These change nothing people see and may merge to master as soon as their `after:` slices have merged. They ride the next
release harmlessly. Start now: 11.5 (#246) (no repository has the file yet), 21.1a (#254) and 21.10 (#258) (pure
functions nothing calls yet), and the mock slices 08.0 (#469) and 21.0 (#483) (docs; the owner approves them). Then,
once 01.1 merges: 11.1a (#242), 11.1b (#475) (a module nothing reads yet); once 01.4 merges: 11.3a (#244) (an
additive `/state` field nothing reads yet).

## Lanes (4 parallel planners)

Each lane runs about four builders at a time; within a lane, slices that share a file run in the order below.

### Lane A, Ducks and the Room (daemon)

Specs 08 and 16, daemon side. Owns `src/native/{room,room-tasks,room-trace,room-finish,room-voice,idle-closer}.ts`,
the Duck parts of `store.ts`, `placement.ts` gates, `agent-tools.ts` (`send_to_chat`, `hand_off`, `start_chat`), the
Stop path in `host.ts`/`server.ts`/`ducklings.ts`, `thread-context.ts` and the agent skill text. `room.ts` is a one-lane
file: never two of these in flight.

Order: 08.1a (#236) → 08.1b (#470) → 08.1c (#471) → 08.2 (#237) → 08.5 (#240) → 16.1a (#248) → 16.4
(#251) → 16.6 (#253) → 16.1b (#480) → 16.2a (#249) → 16.2b (#481) → 16.3 (#250).

### Lane B, Streams

Spec 11, daemon and Mac sidebar. Owns `src/native/{pond-streams,stream-setup,workspaces,workspace-sources,scripts,project-settings}.ts`,
the `duck_streams` parts of `store.ts`, `fleet/runtime.ts` (the `pondStreams` field), `fleet/git-state.ts`, and the Mac
sidebar (`WorkbenchSidebar.swift`, `SidebarSections.swift`, `SidebarTree.swift`, `DuckMode.swift`, `AppModel+Projects.swift`).

Order: 11.5 (#246) → 11.1a (#242) → 11.1b (#475) → 11.3a (#244) → 11.2a (#243) → 11.2b (#476) →
11.3b (#477) → 11.6a (#247) → 11.6b (#479) → 11.4a (#245) → 11.4b (#478).

### Lane C, one conversation (daemon)

Spec 21 part 1, daemon side. Owns `src/native/{conversation,route-incoming,pending-input,claude-runner}.ts`, the author
columns in `store.ts`, `types.ts` `MessageAuthor`, the send path in `host.ts` and `server.ts`, and `src/flotilla/bridge.ts`.

Order: 21.1a (#254) → 21.10 (#258) → 21.13 (#261) → 21.1b (#484) → 21.8 (#256) → 21.11 (#259) →
21.7a (#255).

### Lane D, Mac and web surfaces

Mac and web for 08, 16 and 21, plus the two mocks. Owns `TabStore.swift`, `AppModel+Ducks.swift`, `AppModel+Native.swift`,
`NativeHostClient.swift`, `RoomClient.swift`, `RoomRoster.swift`, `Room/*` views, `SessionDetailView.swift`,
`NativePending.swift`, `NativeChatViews.swift`, `webapp/src/pond/*`, `webapp/src/views/{Pond,Duck}.tsx`, and the
`src/flotilla/{types,service,room-sync}.ts` fields the web reads. Its web chain is long; if it needs a second planner,
give the web slices (08.4b onwards) to one and the Mac slices to the other.

Order, Mac: 08.0 (#469), 21.0 (#483) (mocks, start now) → 08.3a (#238) → 08.3b (#472) → 08.4a (#239) →
08.6a (#241) → 16.5a (#252) → 21.7b (#485) → 21.9a (#257) → 21.12a (#260).
Order, web: 08.4b (#473) → 08.6b (#474) → 16.5b (#482) → 21.7c (#486) → 21.9b (#487) → 21.12b
(#488).

### Shared hot files (lock order across lanes)

Slices with no edge between them may run in either order but never in flight together on the same file.

- `src/native/room.ts`: 22.4, 01.2c, 07.5, 13.2c, 13.7a (phases 1 and 2) → 08.1a → 08.1b → 08.2 → 16.1a → 16.4 → 16.6 →
  11.2b → 16.1b → 21.1b → 21.7a. 16.2a only calls the Room's post API; if it needs a `room.ts` edit it goes after 21.1b.
- `src/native/room-tasks.ts`: 08.1b → 08.5 → 16.4 → 21.1b → 21.7a.
- `src/native/agent-tools.ts`: 07.9b, 13.7a (phase 2) → 08.1b → 16.1a → 11.2b → 16.3 → 21.13.
- `src/native/host.ts`: 01.10b (phase 2) → 08.5 → 16.1b → 21.8 → 21.11 → 11.6a (08.2 and 11.2b touch one read each).
- `src/native/server.ts`: 01.10b (phase 2) → 08.5 → 21.7a → 21.11.
- `src/native/store.ts`: 08.1b → 08.1c → 11.2a → 16.2b → 21.8.
- `src/native/placement.ts`: 08.1b → 11.1a → 11.2b → 11.3b. `src/native/main.ts`: 08.1a → 11.3a → 16.2a → 21.8.
- `src/native/workspaces.ts`: 11.5 → 11.6a → 11.6b.
- `src/flotilla/service.ts`: 13.1b (phase 2) → 08.4b → 16.2b. `room-sync.ts`: 16.2b → 16.5b. `bridge.ts`: 21.11 → 21.12b.
- Mac `AppModel.swift` and extensions: 01.8, 13.4b, 06.6c (phase 2) → 08.3a → 08.3b → 11.4a → 11.4b; 21.12a edits only
  `AppModel+Native.swift`.
- `NativeHostClient.swift`: 06.6b (phase 2) → 08.3b → 21.7b. `RoomRoster.swift`: 08.3b → 08.4a.
- Mac Room views (`Room/RoomTaskViews.swift`, `Room/RoomFlatRows.swift`): 13.8a (phase 2) → 08.6a → 16.5a.
- `SessionDetailView.swift`: 01.11 (phase 2) → 21.9a.
- `webapp/src/pond` and `webapp/src/views`: 13.8b (phase 2) → 08.4b → 08.6b → 16.5b → 21.7c → 21.9b → 21.12b.
- `native.db` migrations: 08.1c (adds the backup-first helper) → 11.2a → 21.8; each its own `host_migrations` key.

## Missing mocks

The approved mocks cover the Closed Ducks dimmed on the roster, the Streams sidebar, "Which Duck?" and "New Duck in this
Stream" (`streams-and-images`), and collapsed trace and Duck-to-Duck lines (`room`). Not covered, so two mock slices were
added: 08.0 (the Task card's "Stopped by Sibhi" state with Continue and Drop, and the "Ducks paused, waiting for a person"
line; gates 08.6a) and 21.0 (queued messages with the sender's name and Withdraw, Edit, Send now; gates 21.12a and 21.12b).
08.3 changes no look; 21.9a reuses the existing author label.

## Briefs

### 08.0 (#469), lane D, S, early

- Goal: Add two states to the approved Room mock: the Task card held by a stopped Duck ("Stopped by Sibhi" with Continue
  and Drop) and the system line "Ducks paused, waiting for a person"; follow DESIGN.md, reuse the mock's card and line
  styles.
- Files: `docs/mocks/2026-11-30/room/index.html`.
- After: none. Gates: flag no, migration no, mock: this is the mock.
- First failing test: n/a (mock).
- Done when: Both states are in the mock beside the existing Task card and system lines; the owner has approved them (the
  master records the approval on the issue).
- Risks: Keep the duck from `brand/`; no redrawn logo. Do not restyle the rest of the mock.

### 08.1a (#236), lane A, S, phase-3 release

- Goal: Nothing closes on a timer: delete `IdleCloser` and its scheduler, `retireIdleDucks` and `retireStaleDucksOnce`
  and the helpers only they use.
- Files: `src/native/idle-closer.ts` (49 lines, delete), `src/native/main.ts:10,111,154`, `src/native/room.ts:1012`
  (`retireStaleDucksOnce`), `:1031-1060` (`openedAt`, `startedAt`, `retireIdleDucks`).
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `src/native/ducks-pond.test.ts`: an Open Duck idle for 2 hours is still `state === "open"` after the
  host's timers run (replaces the cases at :198,204).
- Done when: `idle-closer.ts` and `idle-closer.test.ts` are gone; `grep -n retireIdleDucks src` is empty; the
  `once_flags` row `ducks-duty-cleanup-v1` is left alone (harmless). Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: Other tests may lean on the timer to tidy Ducks (`room-roster.test.ts`, `ducks-pond.test.ts`); fix them to close
  Ducks explicitly.

### 08.1b (#470), lane A, L, phase-3 release

- Goal: Closed keeps its name, stays on the roster and can be given work: stop releasing the name, count Closed names as
  taken, lift every Closed gate, and open the Duck on any delivery that starts a turn; `heading` uses the name.
- Files: `src/native/store.ts:1946` (`createDuck`), `:1987-1990` (`updateDuck`), `:2010` (`freshDuckName`);
  `src/native/placement.ts:162` (`liveDucks`); `src/native/agent-tools.ts:936-939` (`hand_off` lookup by name and the
  Closed refusal); `src/native/room-tasks.ts:1209` (`openFor`), `:1242` (`claim`); `src/native/room.ts:1098`
  (`candidates`), `:1123` (`duckCandidates`), `:543-547` (Duck-authored mention skips Closed), `:1204,1220` (`heading`),
  `:1478` (`duckMentionTokens`).
- After: 08.1a (#236), 13.7a (#210). Gates: flag no, migration no, mock no.
- First failing test: `src/native/duck-names.test.ts:119`: flip the release assertion to
  `expect(r.store.duckRow(duck.id)!.name).toBe(worn)` after closing; then `room-handoff.test.ts:143`: a hand-off to a
  Closed Duck makes a Task and leaves `duckRow.state === "open"`.
- Done when: The ADR 0007 cases hold (closed keeps name, decider can choose it and doing so opens it, hand-offs and Duck
  mentions reach it); `duck-names`, `room-closed-mention`, `placement`, `room-roster` tests updated. Tests green beside the
  code; matching `docs/agents/*.md` updated.
- Risks: Biggest slice of the phase; if it grows past a day, split the `room-tasks.ts` gates into their own slice. A
  Member's direct message must not open the Duck (08.2 pins it). `ducksOwnBranch` flag paths in `placement.ts` read
  `liveDucks` too.

### 08.1c (#471), lane A, S, phase-3 release

- Goal: One guarded migration `closed-ducks-keep-names`: back up `native.db`, then copy each Closed Duck's `last_name`
  into `name` unless an Open Duck in the Pond wears it (then a fresh name); add the shared backup-first helper.
- Files: `src/native/store.ts:1584-1589` (`migrationDone`/`recordMigration`), `:2040-2075` (the old
  `duck-names-are-masks` step, for the pattern), `src/native/room.ts:363-366` (where Duck migrations run).
- After: 08.1b (#470). Gates: flag no, migration yes (`host_migrations`, backup first), mock no.
- First failing test: `src/native/duck-names.test.ts`: a store with a Closed Duck whose `last_name` is "Kiwi" and an Open
  Duck "Pixel" gets "Kiwi" back; a Closed Duck whose `last_name` an Open Duck wears gets a fresh, unique name; running the
  migration twice changes nothing.
- Done when: The backup file is written before any change (`db.backup` as in `compact.ts:171`), the step is recorded once,
  and the helper is reused by 11.2a and 21.8. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `db.backup` is async; the migration runs at start-up, so await it before the Room starts.

### 08.2 (#237), lane A, S, phase-3 release

- Goal: Pin that a Closed Duck's question shows in the Room and Needs you without opening it, and that a Member's direct
  message from the web chat page never changes the flag.
- Files: `src/native/room.ts:1141,1190,1215,1333`, `src/native/host.ts:773,1223` (`standDown`), `src/flotilla/index.ts:173-175`.
- After: 08.1b (#470). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room-roster.test.ts`: a Closed Duck with an open `question` request has
  `duckView.needsYou === true` and `duckRow.state === "closed"`; a flotilla `send` to a Closed Duck leaves it closed.
- Done when: Both pinned; the archive route's `standDown` (which denies pending questions) is not used when a tab closes.
  Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: A Member's @mention still opens the Duck (call 3); keep the two paths apart.

### 08.3a (#238), lane D, M, phase-3 release

- Goal: Duck tabs come from the daemon's Open Ducks of the Pond; `TabStore` stops persisting `.duck` tabs; file and item
  tabs keep their own list (ADR 0002).
- Files: `SqueakMacCore/Policy/TabStore.swift` (325 lines; UserDefaults `tabs.pond.<projectId>` :256), `TabItem.swift:6`,
  `AppModel.swift:360-507` (`tabStore`, `streamThreads`, `registerTab`, `closeDuckTab`, prune/adopt),
  `WorkPane/PondWorkspaceTabStrip.swift`.
- After: 08.1b (#470), 01.8 (#190). Gates: flag no, migration no (old keys ignored), mock no.
- First failing test: `macos/Tests/SqueakMacCoreTests/TabStoreTests.swift`: given a roster with Open Ducks A, B and Closed
  C, the strip's Duck tabs are [A, B]; a saved `.duck` tab for C does not come back.
- Done when: Duck tabs follow the roster; file tabs persist as before; `PondLiveTabsTests` updated. Tests green beside the
  code; matching `docs/agents/*.md` updated.
- Risks: Tab order: keep the roster's order (newest first per the recent-on-top rule) and the user's drag order only for
  file tabs.

### 08.3b (#472), lane D, M, phase-3 release

- Goal: Closing or opening a Duck tab (strip close, menu Close/Reopen, ⌘W) sends `open` through one
  `NativeHostClient.setDuckOpen(duckId, open)`; remove the "closing a tab never closes the duck" path and `closedChatTabs`
  for Ducks.
- Files: `AppModel+Ducks.swift:102-108,130,135`, `NativeHostClient.swift`, `WorkbenchCentre.swift:684`,
  `RoomRoster.swift:322`, `RoomClient.swift:120`, `WorkbenchPrefs.swift` (`closedChatTabs`).
- After: 08.3a (#238), 06.6b (#446). Gates: flag no, migration no, mock no.
- First failing test: `macos/Tests/SqueakMacCoreTests/DuckTabCloseTests.swift` (new; put the close/open decision in Core so it is testable): closing Duck A's tab calls
  `setDuckOpen(A, false)` once; the roster's Reopen calls `setDuckOpen(A, true)`.
- Done when: One client method used by the strip, the menu and the roster; `RoomClient.swift:120` and `RoomRoster.swift:322`
  call it. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Only the Host Mac sets the flag: on a joined Pond the close is local only (the tab goes, the Duck's flag stays).

### 08.4a (#239), lane D, S, phase-3 release

- Goal: The Mac roster heading and the Room header use the Duck's name for Closed Ducks (they are dimmed already).
- Files: `SqueakMacCore/Room/RoomRoster.swift:137,177,207`, `SqueakMacCore/Room/RoomDucks.swift:50`.
- After: 08.1b (#470). Gates: flag no, migration no, mock no.
- First failing test: `macos/Tests/SqueakMacCoreTests/RoomRosterTests.swift`: a Closed Duck named Kiwi has
  `heading == "Kiwi"`, not its chat title.
- Done when: `closedHeading` is gone; header Ducks still show Open ones only. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: Old daemons send no name for Closed Ducks; keep the title as the fallback for one release.

### 08.4b (#473), lane D, M, phase-3 release

- Goal: The web roster knows Open and Closed: the cloud thread document carries `duckName` and `open`; the web dims
  Closed Ducks and uses names.
- Files: `src/flotilla/types.ts` (`PondThread` ~:100), `src/flotilla/service.ts` (`readThread` ~:538 and the writer),
  `webapp/src/pond/duck-format.ts:13`, `webapp/src/views/Pond.tsx`, `webapp/test/pond.test.tsx`.
- After: 08.1b (#470), 03.2c (#433), 13.8b (#429). Gates: flag no, migration no, mock no.
- First failing test: `webapp/test/pond.test.tsx`: a thread with `open: false` and `duckName: "Kiwi"` renders "Kiwi"
  dimmed in the roster.
- Done when: Additive fields; old documents without them render as today. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: The thread document is sealed: the relay is unchanged, but Member web clients on an older build ignore the
  fields (fine).

### 08.5 (#240), lane A, M, phase-3 release

- Goal: Stop names who stopped, ends the Duck's turn and every Duckling of that turn, and leaves a held Task held with
  `stopped {by, at}` instead of `blocked`; Continue and Drop act on it; Tasks waiting for the Duck stay waiting.
- Files: `src/native/server.ts:949` (`/sessions/:id/interrupt`), `src/native/host.ts:1083` (`interrupt`), `:1719`,
  `src/native/ducklings.ts:186,427` (`stopRunning`), `src/native/room-tasks.ts:33` (`TaskState`), `:124` (`handedTo`),
  `:1280` (`act`), `:1663` (stopped turn → `blocked`), `src/native/room.ts:388` (`ownerName`), `src/flotilla/index.ts:175`.
- After: 08.1b (#470), 01.10b (#418). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room-tasks.test.ts`: a working Task whose turn ends by Stop from Sibhi keeps `handedTo`
  and has `stopped.by === "Sibhi"`, `state !== "blocked"`; `act(task, "continue")` clears `stopped` and sends the Duck one
  message.
- Done when: Background Ducklings of the stopped turn stop too (`ducklings.test.ts` case); the Task wire carries
  `stopped`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The SDK may keep a background Duckling alive after an interrupt; verify with a replay fixture. `act` rejects
  unknown keys today (`room-tasks.ts:1280`): add `continue` explicitly.

### 08.6a (#241), lane D, S, phase-3 release

- Goal: The Mac Task card draws "Stopped by Sibhi" with Continue and Drop, as in the 08.0 mock.
- Files: `Room/RoomTaskViews.swift:114` (`RoomTaskCardView`, Drop at :178), `SqueakMacCore/Room/RoomTasks.swift:615-662`.
- After: 08.5 (#240), 08.0 (#469), 13.8a (#211). Gates: flag no, migration no, mock yes (08.0).
- First failing test: `macos/Tests/SqueakMacCoreTests/RoomTasksTests.swift`: a Task decoded with
  `stopped: {by: "Sibhi"}` has `card.status == "Stopped by Sibhi"` and actions [continue, drop].
- Done when: Continue and Drop call the daemon's `act`. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Room views are one-at-a-time with 13.8a and 16.5a.

### 08.6b (#474), lane D, S, phase-3 release

- Goal: The web Task line reads "Stopped by Sibhi" (text only; buttons come with 17.6).
- Files: `webapp/src/pond/room-format.ts:14`, `webapp/src/views/Pond.tsx:285` (`taskLine`), `src/flotilla/room-sync.ts`
  if the Task line does not yet carry `stopped`.
- After: 08.5 (#240), 08.4b (#473). Gates: flag no, migration no, mock no.
- First failing test: `webapp/test/pond.test.tsx`: a Task line with `stopped.by: "Sibhi"` renders "Stopped by Sibhi".
- Done when: Text shows; nothing else changes. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None beyond the web lane order.

### 11.1a (#242), lane B, M, early after 01.1

- Goal: `PondStreams` module: `streamsOf(pondId) → StreamView[]` from workspace rows, `duck_streams` and a per-Stream
  rollup (spec 01's `rollup`); `join` and `leave` wrap `Placement.openStream`/`leaveStream`. Nothing calls it yet.
- Files: `src/native/pond-streams.ts` (new), `src/native/store.ts:840` (`listWorkspaces`), `:1860-1863` (`duck_streams`),
  `:2195-2225` (accessors), `src/native/placement.ts:160,261,334`, `src/shared/chat-status.ts` (from 01.1).
- After: 01.1 (#183). Gates: flag no, migration no, mock no.
- First failing test: `src/native/pond-streams.test.ts`: a Duck whose chat runs in Stream `ws` but has no `duck_streams`
  row is listed under Main, and `ws`'s `ducks` is `[]`; a Duck in two Streams appears under both.
- Done when: `StreamView {id, name, branch, main, ducks, status, added, removed, lastActiveAt}`; Main is first; Streams
  sorted by `lastActiveAt` newest first. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `ducksInStream` (`store.ts:2225`) still ORs in `ducks.workspace_id` until 11.2a: read `duck_streams` directly.

### 11.1b (#475), lane B, M, early after 01.1

- Goal: Streams Git knows about: `git worktree list --porcelain` per Pond repository adds working copies made outside
  Squeak as Streams without a row until a Duck joins (joining adopts one); +/− counts cached per Stream.
- Files: `src/native/pond-streams.ts`, `src/native/workspace-sources.ts:153` (`checkedOutAt`, extract it),
  `src/fleet/git-state.ts:110-116` (`diff --shortstat`), `src/native/store.ts:822` (`adoptWorkspaces`).
- After: 11.1a (#242). Gates: flag no, migration no, mock no.
- First failing test: `src/native/pond-streams.test.ts` (temp git repo): after `git worktree add ../x -b x` in the test,
  `streamsOf(p)` lists a Stream with branch `x` and `ducks: []`; `join(duck, thatStream)` creates a workspace row.
- Done when: Counts come from a cache refreshed off the `/state` path. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: Real git launches in tests are slow (see the lifecycle archive flake fix, #467): give them time.

### 11.2a (#243), lane B, M, phase-3 release

- Goal: `duck_streams` is the only membership in the store: a guarded migration records implied memberships once
  (`ducks.workspace_id`, and the current chat's non-archived workspace) as joined; `ducksInStream` stops reading
  `ducks.workspace_id`; writes to it stop; dead `ducksInWorkspace` goes. The column stays, unread.
- Files: `src/native/store.ts:186-193,933,1083,1950,2175,2187,2225,2230,2246`, `src/native/stream-migration.ts:60-97`
  (pattern).
- After: 11.1a (#242), 08.1c (#471). Gates: flag no, migration yes (`host_migrations`, backup first via 08.1c's
  helper), mock no.
- First failing test: `src/native/ducks-streams.test.ts`: after the migration a Duck with only `ducks.workspace_id = ws`
  has a `duck_streams` row for `ws`; a second run adds nothing.
- Done when: `grep -n "workspace_id" src/native/store.ts` shows no Duck membership read. Tests green beside the code;
  matching `docs/agents/*.md` updated.
- Risks: The `ducksOwnBranch` flag (`placement.ts:52`) changes what implied means; test both settings.

### 11.2b (#476), lane B, M, phase-3 release

- Goal: Readers follow: the `placeOf` fallback in `duckView` goes; `placement.ts` resolve-by-Duck, the `agent-tools.ts`
  and `host.ts` branch reads use `duck_streams`.
- Files: `src/native/room.ts:1107,1167,1182-1188,1296`, `src/native/placement.ts:385-387`,
  `src/native/agent-tools.ts:654,721,1421`, `src/native/host.ts:738`.
- After: 11.2a (#243), 16.6 (#253). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room.test.ts`: a Duck with no `duck_streams` row has `duckView(...).streams === []`
  even while its chat runs in a worktree.
- Done when: `placeOf` stays only where it reads where a chat runs (`room-tasks.ts:1077,1403`), not membership. Tests
  green beside the code; matching `docs/agents/*.md` updated.
- Risks: `room.ts` lane: start after 16.6. `placement.ts:413` has its own private `placeOf`; do not confuse them.

### 11.3a (#244), lane B, M, early after 01.4

- Goal: `/state` carries `pondStreams: {[pondId]: StreamView[]}` from a cached PondStreams snapshot; no git in the
  `/state` path; a membership write changes the ETag.
- Files: `src/fleet/runtime.ts:167,314-395` (`hostFields`, state build), `src/native/main.ts` (provide native host
  fields), `src/shared/shapes.ts`, `src/fleet/hook-ingress.ts:2380-2461` (ETag and `?wait=`, read only).
- After: 11.1a (#242), 01.4 (#186). Gates: flag no, migration no, mock no.
- First failing test: `src/fleet/runtime-state.test.ts`: after `joinDuckStream(duck, ws)` the next `/state` has
  `pondStreams[p].find(s => s.id === ws).ducks` equal to `[duck]` and a new ETag.
- Done when: Additive; payload size on a 20-Pond fixture noted in the PR; Mac decoders tolerate it. Tests green beside the
  code; matching `docs/agents/*.md` updated.
- Risks: `/state` is cached for 750 ms and read often: the snapshot must be a plain read.

### 11.3b (#477), lane B, M, phase-3 release

- Goal: Stream changes are live: watch each Pond repository's `.git/worktrees`, check merges after a fetch and on
  pull-request state, and `onMergedOrRemoved(streamId)` drops memberships and refreshes the snapshot.
- Files: `src/native/pond-streams.ts`, `src/native/placement.ts:477` (`landed`), `src/native/disk-cleanup.ts:192-218`
  (squash detection, reuse), `src/native/git-actions.ts:125`.
- After: 11.3a (#244), 11.1b (#475), 11.2a (#243). Gates: flag no, migration no, mock no.
- First failing test: `src/native/pond-streams.test.ts`: after the Stream's branch merges into main, `onMergedOrRemoved`
  leaves no `duck_streams` row for it and `/state` drops the Stream; removing the worktree in the test does the same.
- Done when: A worktree added in Terminal shows within one watch tick. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: File watchers on many repositories: one watcher per Pond, debounced; no polling loop under 30 s.

### 11.4a (#245), lane B, M, phase-3 release

- Goal: The Mac sidebar draws `pondStreams`: Main first, then Streams by activity, one mark slot (needs-you wins over
  working), change counts and last activity on the second line, avatars of its Ducks; delete the Mac's own grouping.
- Files: `WorkbenchSidebar.swift` (1107 lines; `pondRollup` :290, `diffStat` :297, Streams list :481, `duckRows` :551-564,
  "main" :556), `SqueakMacCore/DuckMode.swift:32,40,136,199`, `SidebarSections.swift:133`, `SidebarTree.swift:114`,
  `AppModel+Projects.swift:30-50`, `StreamStateMark.swift`.
- After: 11.3a (#244), 11.2b (#476), 08.3b (#472), 22.5 (#159). Gates: flag no, migration no, mock yes
  (`docs/mocks/2026-11-30/streams-and-images`).
- First failing test: `macos/Tests/SqueakMacCoreTests/SidebarSectionsTests.swift`: a Duck in two Streams appears under
  both; a source scan: `WorkbenchSidebar.swift` contains no `DuckList.groups` and no `DuckGroupPrefs`.
- Done when: The sidebar reads `pondStreams` only; the glyph animates only while one of the Stream's Ducks works (DESIGN.md:
  idle shows no icon). Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The owner's "chat must be smooth" rule: id-stable rows, no reorder jitter on each `/state` tick.

### 11.4b (#478), lane B, M, phase-3 release

- Goal: Clicking a Stream opens "Which Duck?" (its Ducks with status plus "New Duck in this Stream"); one Duck opens
  directly; none shows only "New Duck in this Stream" (with 22.8's role picker); a non-Git Pond does not expand and opens
  its Room.
- Files: `WorkbenchSidebar.swift`, `StreamDuckPopout.swift` (new), `AppModel.swift`.
- After: 11.4a (#245), 22.8 (#162). Gates: flag no, migration no, mock yes (same).
- First failing test: `macos/Tests/SqueakMacCoreTests/StreamClickTests.swift` (new; the click decision lives in Core): click with 0, 1 and 2 Ducks yields
  `.newDuck`, `.open(duck)` and `.popout([a, b])`.
- Done when: "New Duck in this Stream" starts a Duck that joins the Stream at start (`chat-starter.ts:57` already does).
  Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Popouts follow ADR 0008; no new window.

### 11.5 (#246), lane B, M, early

- Goal: Stream setup file `.squeak/streams.json` in the Pond's repository (`branchPrefix`, `copy` list, `setup`
  commands), read and merged with the Mac's project settings (per-Mac wins field by field; `copy` lists add up);
  `conductor.json` scripts and `.worktreeinclude` stay as fallbacks.
- Files: `src/native/stream-setup.ts` (new), `src/native/project-settings.ts:92` (`readConductorJson`,
  `EffectiveSettings`), `src/native/workspaces.ts:414-418,660-673`.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `src/native/stream-setup.test.ts`: a repository file with `setup: ["npm ci"]` and a project
  setting `setup: "make"` yields `make`; `copy` lists from the file and `.worktreeinclude` combine without duplicates; no
  file yields today's settings unchanged.
- Done when: `EffectiveSettings` gains the file's values; nothing changes for a repository without the file. Tests green
  beside the code; matching `docs/agents/*.md` updated.
- Risks: The file is shared and can be edited by anyone with push rights: 11.6a makes its commands ask first.

### 11.6a (#247), lane B, M, phase-3 release

- Goal: A new Stream's setup commands run under the starting Duck's approvals (copies first, then commands); a refusal
  leaves the Stream made but not set up, with one Room line.
- Files: `src/native/workspaces.ts:376-488` (`createWorkspace`, `runSetup`), `src/native/scripts.ts` (`runScript`),
  `src/native/host.ts` (approval requests).
- After: 11.5 (#246), 11.2b (#476). Gates: flag no, migration no, mock no.
- First failing test: `src/native/workspaces.test.ts`: with a Duck in ask mode, creating a Stream raises one approval
  request naming the setup command and runs nothing until it is allowed.
- Done when: `setup-settled` still fires; the 15-minute timeout stays. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: Setup started by a person (no Duck) keeps today's path; say so in the brief's PR.

### 11.6b (#479), lane B, M, phase-3 release

- Goal: A working copy that appears outside Squeak sets itself up once per Mac when a Duck first joins it (recorded in
  `native.db`); the Member's-Mac case is 26.16's.
- Files: `src/native/pond-streams.ts`, `src/native/workspaces.ts`.
- After: 11.6a (#247), 11.3b (#477). Gates: flag no, migration no, mock no.
- First failing test: `src/native/pond-streams.test.ts`: joining a Terminal-made worktree runs its copies and setup once;
  joining again runs nothing.
- Done when: Recorded per working-copy path. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: A working copy someone already set up by hand: copies never overwrite existing files.

### 16.1a (#248), lane A, S, phase-3 release

- Goal: Remove `send_to_chat`: the tool, its handler, `mirrorToRoom`, the `perTarget`/`perSender` limits, and every
  description and guide that names it; reword `list_chats`, `post_to_room` and `hand_off` descriptions; old
  `squeak/agent-message` rows still render.
- Files: `src/native/agent-tools.ts:95,286-346,762-763,1290-1346`, `src/native/room.ts:49`,
  `src/native/thread-context.ts:91`, `agent-plugin/skills/squeak/SKILL.md`, `docs/ponds.md`, `docs/agents/layout.md`.
- After: 08.1b (#470). Gates: flag no, migration no, mock no.
- First failing test: `src/native/agent-tools.test.ts`: the tool list's names do not contain `send_to_chat`.
- Done when: `grep -rn send_to_chat src agent-plugin docs` is empty except history notes; `agent-tools.test.ts:109,160-174,444`,
  `room.test.ts:952-968`, `room-duck-summary.test.ts:70-145`, `room-ducks.test.ts:147` updated; `claude-runner.test.ts:188`
  uses another tool name. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Text injected into other hosts' agents stays neutral (no Squeak jargon).

### 16.1b (#480), lane A, M, phase-3 release

- Goal: A mention reaches the Duck's chat with a `fromRoom` link: the Room turn records the post id, the chat item carries
  it, and the reply still goes back to the Room.
- Files: `src/native/room.ts:524-563` (`wake`), `src/native/host.ts:852-914` (`send` options), `src/native/room-turns.ts:73`
  (`TurnBase.room`), `src/native/main.ts:101-102`.
- After: 16.6 (#253). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room-turn-reply.test.ts`: Asha's post "@Pixel check the clock" delivers one message to
  Pixel whose `fromRoom.postId` is that post's id, and Pixel's reply posts to the Room.
- Done when: The link reaches `/native/sessions/<id>` items. Tests green beside the code; matching `docs/agents/*.md`
  updated.
- Risks: Room deliveries still steer until 21.11; leave the mode alone here.

### 16.2a (#249), lane A, M, phase-3 release

- Goal: `RoomTrace`: at a direct turn's end, if the turn edited files, pushed or showed an artifact, write one plain-words
  line through the finish writer checked by RoomVoice, naming the sender ("Upma changed the login page for Sibhi"),
  `onBehalf` and turn id set; the quiet rule applies; nothing for a turn that changed nothing.
- Files: `src/native/room-trace.ts` (new), `src/native/room-finish.ts` (`FinishWriterPort`, `writeFinish`),
  `src/native/room-voice.ts`, `src/native/timeline-log.ts:125-142` (a per-turn `touchedFiles`), `src/native/main.ts:146`,
  `src/native/room.ts:510-519` (`quietFor`, read only), `room-tasks.ts:424-431` (the `turn.ended` subscription to copy).
- After: 16.1b (#480). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room-trace.test.ts` (new): a direct turn with one Edit step posts exactly one Room line
  `["Upma changed the login page for Sibhi"]`; a turn with only Read steps posts none; a solo one-Duck Pond posts none.
- Done when: A Room turn (where `TurnBase.room` is set) never makes a trace line. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: Push is detected from the Bash step label (`timeline.ts:388`); artifacts from `deps.artifactShown`
  (`agent-tools.ts:657`): record them per turn, not per session.

### 16.2b (#481), lane A, M, phase-3 release

- Goal: Consecutive changing turns by one Duck for one person within 30 minutes update one line; private Ducks leave no
  line (a port from Flotilla's `privateSessionIds`); Members receive trace lines.
- Files: `src/native/room-trace.ts`, `src/native/store.ts` (update a post's text, emit `post-updated`),
  `src/flotilla/service.ts:4405` (`privateSessionIds`), `src/flotilla/room-sync.ts:169,289`.
- After: 16.2a (#249), 13.1b (#427). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room-trace.test.ts`: two changing turns 10 minutes apart leave one line whose text names
  both changes; 40 minutes apart leave two; a private Duck's turn leaves none.
- Done when: `room-sync` carries the line to Members with its `level`. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: Private-Duck knowledge crosses from Flotilla into native; keep it a narrow port (`isPrivate(sessionId)`).

### 16.3 (#250), lane A, S, phase-3 release

- Goal: `start_chat` follows the Pond policy's `startDucks` (through 22.4's `plan`) and posts "Upma started Kiwi to check
  the tests".
- Files: `src/native/agent-tools.ts:369-383,1499-1522`, `src/native/room-voice.ts:221` (beside `createdLine`).
- After: 22.4 (#158), 02.3b (#420), 16.1a (#248). Gates: flag no, migration no, mock no.
- First failing test: `src/native/agent-tools.test.ts`: in a Pond whose policy refuses Duck-started Ducks, `start_chat`
  returns the refusal sentence and starts nothing; where allowed it posts the line.
- Done when: Refusal text comes from `decide`, not the tool. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Blocked until 22.4 lands `ChatStarter.plan`.

### 16.4 (#251), lane A, S, phase-3 release

- Goal: Pin the wake rule: a Duck wakes only on an @mention, the decider's pick or a change to its own Task (a comment on
  its plan card counts); a person's post without a mention wakes nobody; a direct chat never makes a Task.
- Files: `src/native/room.ts:524-563`, `src/native/room-tasks.ts:416-422,510-528,1355,1518-1564`.
- After: 16.1a (#248). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room.test.ts`: a person's post with no mention calls `deliver` 0 times; a message in a
  Duck's own chat creates no Task (extend `room-turn-reply.test.ts:201`).
- Done when: One test per wake path; any stray path found is removed. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: The "asks for a task" phrase path (`room-tasks.ts:579`) makes Tasks from Room posts, which is allowed: keep it.

### 16.5a (#252), lane D, M, phase-3 release

- Goal: The Mac draws trace lines collapsed (mini avatar, plain words, time, Details opening the turn) and Duck-to-Duck
  lines collapsed by default; decode `onBehalf`.
- Files: `Room/RoomFlatRows.swift` (371 lines), `SqueakMacCore/Room/RoomMessages.swift:265-275`,
  `SqueakMacCore/Room/RoomModels.swift:88,103`, `RoomHandoffText.swift`, `RoomFold.swift`, `ChatTurnJump.swift`.
- After: 16.2a (#249), 08.6a (#241). Gates: flag no, migration no, mock yes (`docs/mocks/2026-11-30/room`).
- First failing test: `macos/Tests/SqueakMacCoreTests/RoomMessagesTests.swift`: a trace post becomes one `.system` line
  with `opens == sessionId` and its turn id; a post with `onBehalf: true` decodes it.
- Done when: Details jumps to the turn (`ChatTurnJump`). Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Room views one at a time (13.8a, 08.6a before).

### 16.5b (#482), lane D, M, phase-3 release

- Goal: Members' web Room shows trace and Duck-to-Duck lines collapsed: `room-sync` sends `level`, `turnId`, `onBehalf`
  and the Duck-to-Duck target; the web draws them.
- Files: `src/flotilla/room-sync.ts:169,289,351`, `webapp/src/pond/room-format.ts:23-35`, `webapp/src/views/Pond.tsx`
  (467 lines), `webapp/test/pond.test.tsx`.
- After: 16.2b (#481), 08.6b (#474), 03.2c (#433). Gates: flag no, migration no, mock yes (same).
- First failing test: `webapp/test/pond.test.tsx`: a synced trace post renders as one collapsed line with Details; a
  Duck-to-Duck post renders collapsed.
- Done when: Old posts without the fields render as today. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `room-sync.ts:351` strips `toSessionId` on purpose (Member privacy): send a Duck name, not a session id.

### 16.6 (#253), lane A, S, phase-3 release

- Goal: Wake cap: Ducks waking each other with no person in between stop after 8 in a row; the Room shows "Ducks paused,
  waiting for a person"; a person's post resets it.
- Files: `src/native/room.ts` (`wake`), `src/native/room-voice.ts`.
- After: 16.4 (#251). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room.test.ts`: after 8 Duck-to-Duck mention wakes the 9th gives `deliver` 0 calls and
  posts "Ducks paused, waiting for a person" once; a person's post then lets the next wake through.
- Done when: The counter is per Pond, in memory (a restart resets it). Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: Hand-offs count as wakes; decider picks after a person's post do not.

### 21.0 (#483), lane D, S, early

- Goal: A small mock of queued messages in a Duck chat: the queued chip with the sender's name and its menu (Withdraw,
  Edit, Send now), on the Mac and the web Duck page.
- Files: a new `docs/mocks/2026-11-30/chat-queue/index.html` (or a section in `streams-and-images`).
- After: none. Gates: flag no, migration no, mock: this is the mock.
- First failing test: n/a (mock).
- Done when: The owner approved it (the master records it on the issue).
- Risks: Start from today's Mac queued cards (`NativeChatViews.swift:81-156`) so the change is small.

### 21.1a (#254), lane C, S, early

- Goal: `Conversation.routeRoomPost(post, ctx)`: the one routing table (thread reply → that thread's Duck, @mention → the
  named Duck, work-like → the decider, else nobody), pure, no callers yet.
- Files: `src/native/conversation.ts` (new). Read `room.ts:524-566` (`wake`, `routedTo`) and `room-tasks.ts:416-422,451,510,579`
  for today's rules.
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `src/native/conversation.test.ts`: a reply to a plan card yields `{to: holder, why: "thread"}`;
  "@Pixel look" yields `{to: pixel, why: "mention"}`; "fix the timer drift" yields `{to: "decider"}`; "thanks" yields
  `{to: null}`.
- Done when: Every case in the table test; the work-like check takes the model yes/no as an injected port. Tests green
  beside the code; matching `docs/agents/*.md` updated.
- Risks: None (pure).

### 21.1b (#484), lane C, M, phase-3 release

- Goal: `Conversation` takes over delivery: `Room.wake` and the `RoomTasks` post watcher call `routeRoomPost`; the 16.6
  counter moves in; thread replies are today's plan-card comments.
- Files: `src/native/conversation.ts`, `src/native/room.ts:524-566`, `src/native/room-tasks.ts:416-422`.
- After: 21.1a (#254), 16.1b (#480), 11.2b (#476). Gates: flag no, migration no, mock no.
- First failing test: `src/native/conversation.test.ts` (integration part): one Room post with a mention and a work-like
  phrase produces exactly one delivery (the mention) and no Task-suggest call.
- Done when: `Room.wake` and the onPost handler are thin callers; existing `room*.test.ts` stay green. Tests green beside
  the code; matching `docs/agents/*.md` updated.
- Risks: `room.ts` lane. Widening replies to Task roots is phase 4 (19.1); do not change `room_posts.reply_to` rules.

### 21.7a (#255), lane C, M, phase-3 release

- Goal: Idempotent Room actions in the daemon: the owner's Room post, Task actions and Ask answers accept a client `key`;
  a post with a key gets the id `c-<key>` so the existing duplicate check drops a retry; a repeated Ask answer is a quiet
  no-op.
- Files: `src/native/server.ts:1386,1474-1477` (routes reject unknown keys today), `src/native/room.ts:403-411`,
  `src/native/room-tasks.ts:1280` (`act`), `src/native/host.ts:1107,1122` (409 STALE).
- After: 21.6b (#430), 21.1b (#484), 16.2b (#481). Gates: flag no, migration no, mock no.
- First failing test: `src/native/room.test.ts`: two `personPost` calls with the same key leave one row and one `post`
  event; `src/native/server.test.ts`: the same Ask answer twice returns 200 both times and resolves once.
- Done when: Keys use 21.6's shape and ledger where they overlap. Tests green beside the code; matching `docs/agents/*.md`
  updated.
- Risks: Reactions are out of scope (call 13).

### 21.7b (#485), lane D, S, phase-3 release

- Goal: Mac `RoomClient` send, act and answer attach a key and reuse it on an uncertain retry.
- Files: `RoomClient.swift:56-60`, `NativeHostClient.swift:1462`.
- After: 21.7a (#255), 08.3b (#472). Gates: flag no, migration no, mock no.
- First failing test: `macos/Tests/SqueakMacCoreTests/RoomClientTests.swift` (new): a send that times out is retried with the
  same key.
- Done when: Every Room action carries a key. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None.

### 21.7c (#486), lane D, S, phase-3 release

- Goal: The web attaches the key on Room actions (posts already reuse the document id).
- Files: `webapp/src/pond/session.ts:237`, `webapp/src/pond/room-format.ts:121`.
- After: 21.7a (#255), 21.6c (#431), 16.5b (#482). Gates: flag no, migration no, mock no.
- First failing test: `webapp/test/pond.test.tsx`: a retried Task action sends the same key.
- Done when: Every web Room action carries a key. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: The relay cannot see keys inside sealed documents (phase-2 call 9).

### 21.8 (#256), lane C, M, phase-3 release

- Goal: `author` as a field on every chat item: `author_kind` (person, duck, room, owner) beside `author_id`/`author_name`;
  approver on resolved requests; Room deliveries pass their author, so Asha's mention is stored as Asha's.
- Files: `src/native/store.ts:56-59,114-117,1192-1212`, `src/native/types.ts:34,166`, `src/native/host.ts:852-914,877`,
  `src/native/main.ts:101-102`, `src/native/server.ts:234-241`.
- After: 03.1 (#213), 16.1b (#480), 08.5 (#240). Gates: flag no, migration yes (additive columns via 08.1c's
  helper; old rows read as the owner), mock no.
- First failing test: `src/native/room-sender-names.test.ts`: after Asha @mentions Pixel, the stored message has
  `author = {kind: "person", name: "Asha"}`; an approval resolved by Sibhi records him as approver.
- Done when: `/native/sessions/<id>` items carry `author`; `withSender` (`thread-context.ts:163`) still shapes the agent's
  text. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: Third migration of the phase; never ship with an untested one.

### 21.9a (#257), lane D, S, phase-3 release

- Goal: The Mac reads `author`: Room and Duck senders get the author label, approvals show who approved; no text
  prefixes.
- Files: `SqueakMacCore/Native/NativeTranscript.swift:78-82,259`, `SessionDetailView.swift` (988 lines),
  `MessageViews.swift`.
- After: 21.8 (#256), 01.11 (#193). Gates: flag no, migration no, mock no.
- First failing test: `macos/Tests/SqueakMacCoreTests/NativeTranscriptTests.swift` (new; `NativeRealFixtureTests.swift` shows the fixture pattern): a row with `author.kind == "room"`
  shows its `authorName` and a body without a prefix.
- Done when: Old rows without `author` render as today. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: `SessionDetailView.swift` one at a time.

### 21.9b (#487), lane D, S, phase-3 release

- Goal: The web Duck page reads `author`.
- Files: `webapp/src/pond/duck-format.ts:49`, `webapp/src/views/Duck.tsx` (236 lines).
- After: 21.8 (#256), 21.7c (#486). Gates: flag no, migration no, mock no.
- First failing test: `webapp/test/duck.test.tsx` (new; `harness.tsx` and `fake-relay.ts` as in `pond.test.tsx`): an item with `author.name: "Asha"` shows "Asha".
- Done when: Done. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None.

### 21.10 (#258), lane C, S, early

- Goal: Pure `routeIncoming(message, turn)`: a message to a working Duck steers, queues, stops or is dropped, by who sent
  it and who started the turn.
- Files: `src/native/route-incoming.ts` (new). Read `host.ts:852-914` and `timeline-log.ts:265` (turn author).
- After: none. Gates: flag no, migration no, mock no.
- First failing test: `src/native/route-incoming.test.ts`: `routeIncoming({from: asha}, {startedBy: sibhi})` is `"queue"`;
  the same sender as the starter is `"steer"`; a Stop from the starter or the Owner is `"stop"`; a message to an idle Duck
  is `"start"`.
- Done when: Table test of every case. Tests green beside the code; matching `docs/agents/*.md` updated.
- Risks: None (pure).

### 21.11 (#259), lane C, M, phase-3 release

- Goal: Wire `routeIncoming` in: `host.send`, the Room delivery and the Member bridge call it; stop and drop outcomes;
  only the sender or the Owner may withdraw, edit or promote a queued message (the routes exist).
- Files: `src/native/host.ts:852-914,1301-1329`, `src/native/server.ts:1076-1114`, `src/native/main.ts:102`,
  `src/flotilla/bridge.ts:733`, `src/native/pending-input.ts`.
- After: 21.10 (#258), 21.8 (#256), 21.1b (#484). Gates: flag no, migration no, mock no.
- First failing test: `src/native/host.test.ts`: a Member's message to a turn the Owner started returns `{queued: true}`
  with the Member as the queue row's author; Asha withdrawing Sibhi's queued message is refused.
- Done when: A Room mention to a working Duck queues unless the mentioner started the turn. Tests green beside the code;
  matching `docs/agents/*.md` updated.
- Risks: The `/compact` steer guard (`host.ts:873`) stays first.

### 21.12a (#260), lane D, S, phase-3 release

- Goal: Mac queued cards show the sender and read Withdraw, Edit, Send now, as in the 21.0 mock.
- Files: `SqueakMacCore/Native/NativePending.swift:23` (decode `author`), `NativeChatViews.swift:81-156,206,291`,
  `AppModel+Native.swift:54-59,608-652`.
- After: 21.11 (#259), 21.9a (#257), 21.0 (#483). Gates: flag no, migration no, mock yes (21.0).
- First failing test: `macos/Tests/SqueakMacCoreTests/PendingQueueTests.swift`: decoding `{author: {name: "Asha"}}` gives
  `item.author?.name == "Asha"`.
- Done when: Buttons hidden when the daemon refuses (not the sender, not the Owner). Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: None.

### 21.12b (#488), lane D, M, phase-3 release

- Goal: The web Duck page shows queued messages with Withdraw, Edit, Send now through the Member bridge.
- Files: `webapp/src/views/Duck.tsx:36,75,160`, `src/flotilla/bridge.ts`.
- After: 21.11 (#259), 21.9b (#487), 21.0 (#483). Gates: flag no, migration no, mock yes (21.0).
- First failing test: `webapp/test/duck.test.tsx` (new; `harness.tsx` and `fake-relay.ts` as in `pond.test.tsx`): a queued item from the Member shows Withdraw; one from someone else
  does not.
- Done when: Withdraw, Edit and Send now round-trip through the bridge. Tests green beside the code; matching
  `docs/agents/*.md` updated.
- Risks: The bridge act is sealed end to end; no relay change.

### 21.13 (#261), lane C, M, phase-3 release

- Goal: Ducklings never exceed their Duck: a subagent may not call `start_chat` or `hand_off`, its `AskUserQuestion` is
  denied with "ask your Duck instead", and it may not start Ducklings; permissions already follow the parent.
- Files: `src/native/claude-runner.ts:188,706-748` (`canUseTool`, the `isSqueakTool` shortcut at :712),
  `src/native/agent-tools.ts:329,370`.
- After: 13.7a (#210). Gates: flag no, migration no, mock no.
- First failing test: `src/native/claude-runner.test.ts`: `canUseTool("AskUserQuestion", …, {agentID: "sub1"})` is
  `deny` and no request reaches people; `start_chat` from a subagent is denied.
- Done when: Codex runner checked for the same holes (note in the PR if it has no subagents). Tests green beside the code;
  matching `docs/agents/*.md` updated.
- Risks: Whether the SDK's `canUseTool` context names the subagent is unconfirmed here; if not, use the PreToolUse hook
  input or a tool-use-id to parent map.

### 24.3 (#262), lane -, S, phase-3 release

- Goal: Phase 3 release; owner checks Closed equals tab closed, nothing closes on a timer, Streams live, trace lines, no
  stray Stream lines, Stop, Stream setup, queued messages.
- After: 08.2 (#237), 08.4a (#239), 11.4b (#478), 11.6b (#479), 16.3 (#250), 16.5a (#252), 21.7b
  (#485), 21.12a (#260), 21.12b (#488), 21.13 (#261). Gates: flag no, migration no, mock no.
- First failing test: n/a (acceptance).
- Done when: Mac release through the `mac-release` agent; the owner runs spec 24's phase-3 cases on their Mac. Tests green
  beside the code; matching `docs/agents/*.md` updated.
- Risks: Three `native.db` migrations ship together; web deploys before the Mac release.
