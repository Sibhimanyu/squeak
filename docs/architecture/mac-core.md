# Architecture map: Mac core (`macos/Sources/SqueakMacCore/`)

Mapped 2026-11-30 on branch `room/polish`. Read-only survey; nothing changed. 48,405 lines in 19 folders (largest:
Policy 12,011 in 113 files, Ponds 9,313 in 61, Adapters 8,251 in 33, Room 3,625, Channels 3,462, Model 2,642).

## 1. Purpose

The Mac's non-view layer: the wire models for the daemon's `/state` and the session host (`/native/*`), the clients that
call them, the `Broker` that polls and merges them into one list of chats, the timeline reducer for a Duck's open chat,
the Pond / Room / Task models, and a very large set of "pure decision" enums that the SwiftUI target (`Sources/SqueakMac`)
only draws. Stated intent (`docs/agents/mac-app.md`, `AGENTS.md`): the Mac decides nothing, the daemon does. In practice
this folder holds many of the decisions (section 5).

## 2. Modules

Depth key: deep = small interface over much behaviour; shallow = interface about as wide as the code.

- **Daemon wire + clients** (`Adapters/`, 8,251 lines)
  - `DaemonClient.swift` (886), `DaemonModels.swift` (673), `DaemonStateCache.swift` (66), `HTTPTransport.swift`.
    Owns `GET /state` (ETag cache, one shared read for several readers: `DaemonStateCache.swift:1-4`), `/control/*`
    routes (usage, awake, presets, transcript, activity). Types: `DaemonState` (`DaemonModels.swift:472`),
    `DaemonSession` (`:24`), `DaemonActivity`, `DaemonTranscript`. Callers: `Broker`, `DaemonAdapter`, `AppModel`.
    Shallow: a method per route; fine for a client.
  - `NativeHostClient.swift` (1,464; 74 methods + 25 types in one file) is the client for the session host
    (`/native/*`): sessions, messages, rules, queue, requests, branches, picks, routines, projects, workspaces, SSE
    `NativeEvent` (`:674`). A god file by the repo's own bar (`docs/agents/cleanup.md` says split above 1,500; this is
    at 1,464 and the cleanup note still lists 1,360). Its types (`NativeSession :57`, `NativeProject :491`,
    `NativeWorkspace :552`) double as the DTOs for ponds, routines and picks.
  - `NativeAdapter.swift` (578) is the `HostAdapter` for Squeak's own chats: maps `NativeSession` + optional
    `DaemonSession` overlay to `HostSession` (`:130-183`) and maps the host's status word to `SessionState` (`:121`).
    `DaemonAdapter.swift` does the same for `/state` sessions (add-on sources). Two translators into one type.
  - `NativeChatLogic` (488), `NativeTranscript` (506), `NativeChatSync` (117), `NativeResilience`, `NativePending`,
    `StartedChats`, `PendingQueue`, `HostStatusMerge`, `NativeStatus`: the open-chat state machine (stream silence,
    reconnects, grace for just-started chats, stale status words). Pure and testable; mixed in purpose.
- **Broker** (`Broker/Broker.swift`, 768): actor that polls every `HostAdapter`, keeps the catalog, per-chat
  transcripts, optimistic sends (`send` `:580`, `echo` `:161`), paging (`loadEarlier` `:461`), the notification capture
  (`capture` `:542`) and the encrypted-cache restore (`restoreFromCache` `:565`). Interface used by `AppModel`:
  `sessions()`, `messages(for:)`, `send`, `refresh`, `setFocused`. Moderately deep; it also holds message merge and the
  local echo ("is this host row my sent text" `:218`, `:739`) which is a second matcher beside `Policy/SentTextMatch.swift`
  and `Policy/PressLedger.swift`.
- **Timeline** (`Timeline/`, 908): the best-factored module. `TurnTimeline.swift` (483) is the pure reducer over the
  host's per-chat event log (idempotent by `seq`, gaps refetched, ended turns immutable); `TimelineEvent.swift` the wire
  shapes (matching `src/native/timeline.ts`); `TimelinePresentation.swift` (47) and `ChatFeed.swift` (79) produce what the
  screens read; `TimelineSteps.swift` reshapes. Pond members reuse it through `Ponds/PondReplica.swift` (110). Deep:
  apply events in, rows out. Callers: `NativeChatLogic`, `PondReplica`, `Policy/ChatTimeline.swift`.
- **Session model + marks** (`Model/HostSession.swift` 26-176, `Policy/ChatMarks`, `StreamGlyphState`, `StatusRollup`,
  `NeedsYou`, `SessionGrouping`, `SessionOrdering`, `SidebarSections`, `ClaudeActivity`): `HostSession` is a 60-field bag
  assembled by two adapters; the Policy files derive "what mark/section/count" from it. This is the cluster where most
  logic leaks (section 5, items 1-4). Shallow overall: ten files answer variations of "what state is this chat in".
- **Ponds** (`Ponds/`, 9,313; 61 files): `PondModels.swift` (673: `PondSummary`, `PondDetail`, `PondRole :28`, members,
  threads), `PondsClient.swift` (349, routes under `/native/ponds/*`), `PondPolicy.swift` (248: `PondCan`, verdicts from the
  daemon's `me.can`), `PondStates.swift` (398), `PondDashboardPlan.swift` (367), `PondHomeLayout` (372), `PondPeople` (467),
  `PondLogic` (386), `PondDirectory`, `PondOrder` (saved order), `PondReplica`, artifacts/canvases (`Artifacts`,
  `Canvases`, `CanvasEdit` 443, `ArtifactCanvas`, `RemoteArtifacts`). `PondCan` is a genuinely deep seam: the daemon
  answers `can`, callers ask `allows(.startDuck)`. Most others are one-screen view-model fragments (shallow).
- **Room** (`Room/`, 3,625; 14 files): `RoomClient` (205), `RoomModels` (426), `RoomMessages` (515), `RoomFeed` (362),
  `RoomTasks` (694), `RoomRoster` (404), `RoomRows` (259), `RoomFold`, `RoomAttachments`, `DuckStreams`. Models + the row
  plan for the Pond's one group chat and its Tasks. Rendering plans (`RoomBubblePlan`, `RoomMoment`) are pure.
- **Policy** (`Policy/`, 12,011; 113 files): UI decision enums: sidebar (`SidebarSections` 255, `SidebarTree`,
  `SessionGrouping`), tabs (`TabStore` 325, `ChatTabs`), dock (`DockPresentation` 449, `DockLayout` 470, `DockThreads`),
  command palette (`CommandPalette` 327, `PaletteMatch`), composer (`ComposerPicker` 303, `ComposerRouting`, `ComposerKeys`),
  notifications (`NotificationPolicy`, `NotificationContext` 419, `NotificationText`), pane layout (`PaneLayoutSolver`,
  `PaneWidths`), `WorkbenchTranscript` (510), `NewPages` (539). Mostly legitimate presentation logic (layout, keys,
  focus). The problem is the subset that encodes product rules (section 5).
- **Channels** (`Channels/`, 3,462; 24): Settings models for the daemon's own channels: voice (`VoiceSettings` 534), notify
  (`NotifySettings`), Cliq/gateway pairing (`GatewayPairing` 321), account sign-in, call history, power rules (`FanRule`,
  `LidRule`, `PowerRule`). Mostly shallow mirrors of daemon settings with copy text.
- **Daemon lifecycle** (`Daemon/`, 1,573): `DaemonInstaller` (550, bundles the daemon, launchd, health), `LiveDaemonEffects`
  (430), `StartWatch`, `DaemonDiagnosis`, `EngineCatchUp`, `HandsInstaller`. A real Mac-only concern (the app installs
  and supervises the daemon). Deep-ish; `DaemonEffects` is the seam.
- **Updates** (`Updates/`, 1,217): `UpdateFlow` (852) + gate, prompt, relaunch watchdog (Sparkle layer). Mac-only.
- **Files, Terminal, Dictation, Hints, Addons, Support, Uninstall, Storage**: small local concerns. `Files/` (1,215) reads
  folders, diffs, review state straight off disk (`FileDisk`, `FileTree`, `ContentSearch`, `ReviewState`).
  `Storage/` (378): `EncryptedCache`, `KeyStore`, `DraftStore`. `Addons/` (451): `AddonRegistry`, `ExtensionList`.

## 3. Data and state

- Encrypted cache: one AES-GCM container `cache.squeak` (`Storage/EncryptedCache.swift:47`) in
  `Application Support/Squeak Mac/`, key in a 0600 file beside it (`KeyStore.swift`). Holds cached transcript messages and
  drafts (`DraftStore.swift:1-3`). Written by `Broker` (`:70`, `restoreFromCache :565`) and `DraftStore`; read at launch.
  It is a copy: the daemon/host transcript is the source of truth.
- In-memory: `Broker` catalog, `turnWork`, `drafts`, paging state; `DaemonStateCache` (last `/state` + ETag,
  `DaemonStateCache.swift:1-4`); `StartedChats` (grace rows); `RowDerivedCache`, `ActivityDerivedCache`,
  `TranscriptRowCache`; `TurnTimeline` per open chat. All copies.
- Local-only prefs persisted elsewhere (UserDefaults in the app target): pins (`SessionOrdering`), tab layout
  (`Policy/TabStore.swift`), inspector tab memory, "seen" read-state for the Pond For-you list. Tab/pin/read state is
  Mac-local by design; read-state (`errorSeenAt`) is also written to the host, so there are two sources for "seen".
- Source of truth for chats: the session host (`native.db`), via `/native/*`. For fleet/other sources: `/state`.

## 4. Seams

- `GET 127.0.0.1:8477/state` (ETag, 50 KB+): `DaemonState` (`DaemonModels.swift:472`) carries sessions, `claudeUsage`/`codexUsage`,
  awake/power/heat, `ducklingsRunning`. Daemon decides; Mac maps to `HostSession` and the Usage views.
- `/control/*` (token-gated): transcript, activity, presets, usage, awake rules. 86 distinct `"/native|/control/..."` path
  literals across the folder (grep), spread over `NativeHostClient`, `PondsClient`, `RoomClient`, `DaemonClient`,
  `ChatPresetSync`, and Channels models, not one route table.
- Session host (`/native/sessions`, `/native/ponds/*`, `/native/projects/*/ducks`, SSE with `tl=<seq>`): row fields the Mac
  must mirror: `NativeSession` (`NativeHostClient.swift:57`), `needsYou` (`:108`, `:138`), `helpersWorking`, `errorSeenAt`.
- Timeline wire: `Timeline/TimelineEvent.swift:1-2` mirrors `src/native/timeline.ts`; pond relay events reduced by
  `PondReplica` with the host `seq` inside.
- Pond view: `me.can`, `members[].can`, `policy`, `endOffer`, `statusLine`, `counts`, `canStartHere` (`PondPolicy.swift:1-6`,
  `PondCounts.swift:1-5`, `PondEndOffer.swift`). Daemon decides; Mac draws, but every one has a Mac fallback (section 5).
- Phone channel: not used here (Mac talks to the daemon, not the relay), but pond/room shapes must stay compatible with iOS
  (`docs/agents/phone-channel.md`).
- To the app target (`Sources/SqueakMac`): this folder's public API is consumed mostly by `AppModel.swift` (2,337 lines,
  the other half of every decision).

## 5. Leaks

Rule being tested: "Surfaces decide nothing: every computed field comes from the daemon's `/state`" (`AGENTS.md`).

1. **"Needs you" is recomputed on the Mac and has already drifted.** The daemon decides it once in `src/fleet/needs-you.ts`
   and attaches it to every session row (`src/native/host.ts:772-778`: `row.needsYou = { reason, text }`). The Mac reads
   only the `text` (`NativeHostClient.swift:138`, `failureText`) and re-derives the reason from `state` in
   `Policy/NeedsYou.swift:11-34`, which calls itself "the Mac's copy of the host's `needs-you.ts`, same cases, same tests"
   (`:3`). The copies already differ: the daemon's reasons are `approval | question | looping | stalled | failed`
   (`needs-you.ts:23`); the Mac's are `approval | answer | plan | looping | failed` (`NeedsYou.swift:10`) and it has no
   `stalled`, so a hanging turn that the daemon counts as needing you is invisible to the Mac's marks. The 24 h
   failure window is a hand-copied constant on both sides (`needs-you.ts` `FAILED_COUNTS_FOR_MS`, `NeedsYou.swift:28` via
   `SessionGrouping.swift:14`).
2. **Pond/stream rollup and glyph state folded locally.** `Policy/StatusRollup.swift:1-30` documents "the same rollup the
   daemon decides ... On the Mac the threads' marks are local and instant, so the app folds them with the identical
   precedence". `StreamGlyphState.of` (`StreamGlyphState.swift:11-18`) is a third copy of the precedence (waiting, working,
   failed, unread), `ChatMark.kind` ordering (`ChatMarks.swift:6`) a fourth, `SharedThreadRows.foldedState`
   (`SidebarSections.swift`) a fifth. Daemon sources: `src/fleet/status-rollup.ts`, `pond-status.ts`, `pond-counts.ts`.
   `PondCounts` is the model case (daemon decides, Mac draws: `PondCounts.swift:3`); the rollups above are not.
3. **The 24-hour "recent" window is three constants.** `SessionGrouping.recentWindow` (`SessionGrouping.swift:14`),
   `SessionOrdering.recentFinishWindow` (`SessionOrdering.swift:12`), `SharedThreadRows.recentWindow`
   (`SidebarSections.swift:216`), plus the daemon's `DEFAULT_RECENTLY_FINISHED_MS` (cited in the last comment) and
   `FAILED_COUNTS_FOR_MS`. Two of them have different comparison operators (`<=` vs `<`, `SidebarSections.swift:229`).
   `SessionOrdering.isActive`/`order` (`SessionOrdering.swift:16-30`) is a second answer to "which chats are active" next to
   `SessionGrouping.kind` (`:16`); its only live reader is the menu-bar/capture list (`AppModel.swift:1195`).
4. **Chat state words and busy/helpers rules re-derived.** `NativeAdapter.state(for:)` (`NativeAdapter.swift:121-128`) maps the
   host's status to `SessionState`; the host already has `toFleetState` (`host.ts:773`). `NativeAdapter.map` (`:130-183`)
   then decides "helpers running means finished chat is working", "ask only when finished and no helpers", "retryable only
   when error". `HostSession.helpersKeepWorking` (`HostSession.swift:109-113`) and `isLoopingNow` (`:117`) restate the
   daemon's `helpersKeepWorking` (`src/fleet/ducklings.ts`) and `isLoopingSession` with a legacy branch for hosts that do
   not send `helpersWorking`. `ClaudeActivity` (`Policy/ClaudeActivity.swift:1-30`) and `HostStatusMerge`
   (`HostStatusMerge.swift`: a stream "idle" must not take a "finished" row back) patch over the Mac holding its own copy
   of state. Counts: 40 files reference `HostSession`; `pendingQuestion == planDetail` style checks appear 5 times.
5. **Notifications are detected on the Mac by diffing polls.** `NotificationPolicy.detect` (`NotificationPolicy.swift:62-96`)
   decides "blocked / question / plan / finished / failed" transitions, the sentences ("has a plan ready", "is waiting for
   your approval") and the Squeak-only finish rule (`s.key.provider == "conductor" || s.source == .squeak`). The daemon has
   its own push rules under `src/fleet` (file not checked). Two systems answer "when does a chat deserve a ping", and the Mac's
   needs a prior poll to compare (a launch drops all of them: `previous == nil` returns `[]`).
6. **Role checks outside `PondCan`.** ADR 0006 (`docs/adr/0006-pond-policy.md`) says surfaces ask the daemon's verdicts and
   compare no roles, with `roleDefault` surviving "for a daemon that does not send `can` yet" (`PondPolicy.swift:6, 57-69`).
   But `role == .owner` is still tested in `PondEndOffer.swift:67`, `PondSharing.swift:52`, `PondLogic.swift:365`,
   `PondDashboardPlan.swift:43,121,142`, `PondPeople.swift:405`, `PondStates.swift:178`, `ThreadGlance.swift:53`; and
   `PondCan(role:)` is constructed in 12 places (`PondAccess.swift:47`, `PondPeople.swift:401`, `PondStates.swift:307,314`,
   `PondDashboardPlan.swift:83,279,357`, `PondLogic.swift:314,346,362,374`, `PondEndOffer.swift:84`) so the old logic is still live,
   not just a fallback. The daemon is bundled in the app (`Daemon/DaemonInstaller.swift`), so "an older daemon" cannot
   happen on the Mac except mid-update.
7. **Daemon-sentence fallbacks written again in Swift.** The host already sends `statusLine`, `offlineLine`, `stateLine`,
   `endOffer` and `canStartHere`, yet the Mac keeps full fallbacks: `PondSummary.endOffering` rebuilds the end-of-Pond
   dialog copy when `endOffer` is nil (`PondEndOffer.swift:60-80`), `PondStates.card` (`PondStates.swift:30+`) decides the
   card, buttons and words for every pond state "when an older host sent none" (`PondStates.swift:1-4`),
   `PondStartThread.offer` re-decides who can start a Duck from the git remote (`PondLogic.swift:371-377`),
   `PondConnection.of` derives connection from freshness for an older daemon (`PondDashboardPlan.swift:41-48`), `PondCounts`
   decodes the retired keys `onDuty`/`offDuty` (`PondCounts.swift:17-18`). Grep: 177 lines in the folder say "older
   daemon/host/an older"; about 30 files carry such a branch (list: PondAccess, PondCounts, PondEndOffer, PondStates,
   PondPeople, PondModels, PondsClient, PondPolicy, PondDashboardPlan, PondDirectory, RoomTasks, RoomDucks, RoomRoster,
   RoomModels, RoomFeed, Broker, UpdateFlow, DaemonAdapter, NativePending, HooksStatus, DaemonStateCache,
   ChatPresetSync, ...). Each is dead for the bundled daemon and doubles the test surface.
8. **Legacy vocabulary kept as live code.** `NativeStatus.normalized` and `normalizedTool` (`NativeStatus.swift:1-45`) map
   `needs_user_permission -> awaiting_approval`, `workspace_diff -> stream_changes` and eight more names; the comment says
   Conductor chats and old histories still use them. Everything matched by status or tool name goes through it. That is
   daemon-side normalization done in the client (and a place Conductor naming leaks into core Mac code).
9. **Message role compares duplicated.** `.role == .user/.assistant` appears 24 times in Broker, NativeChatLogic,
   NativeTranscript, TimelinePresentation, ChatTimeline, WorkbenchTranscript (grep), and `NativeChatLogic.swift:226-227`
   even compares raw strings `"agent"`/`"user"` and `"item/agentMessage"` (a Codex protocol name) while others use the enum.
   `NativeTranscript.startsTurn` (`:339`) defines "a message starts a turn" separately from `TurnTimeline`, which owns turns
   for Squeak chats. `docs/agents/mac-app.md` says "Do not add another source of the current turn".
10. **Four time formatters.** Relative-time strings are hand-written in `NativeChatLogic.swift:170-174`, `RoomDucks.swift:84-89`,
    `RoomFeed.swift:326-330`, `NewPages.swift:412-417`, `PondPeople.swift:455`, beside the shared
    `Policy/ShortRelativeTime.swift`. Their outputs differ ("3h ago", "3h", "yesterday", "mo").
11. **God files and mixed concerns.** `NativeHostClient.swift` (1,464) mixes transport, 25 DTOs, SSE parsing and ponds
    helpers; `Policy/` holds Settings copy and layout solvers beside product rules; `Channels/*Settings` files mix daemon
    settings models with UI copy. `Adapters/` holds both clients and view-model logic (`NativeChatLogic`, `ChatPresets`,
    `NewChat`, `Answer`). `Ponds/` holds client, models, view plans, colours (`LogoColours`, `PondTint`, `PondWash`, `PondAccent`).
12. **Add-on leakage.** `Addons/` (451 lines) is a clean app-side registry. But Conductor-specific code lives in core:
    `DaemonAdapter` (the `conductor` provider, `conductorWorkspaceId` fields on `HostSession`, `HostSession.swift` init),
    `s.key.provider == "conductor"` (`NotificationPolicy.swift:79`), `NativeStatus` legacy names (item 8), and
    `HostSession.conductorSessionId`/`replyTarget`. `docs/agents/conductor.md` says Conductor sessions are an add-on in
    `addons/`; on the Mac they are still special-cased in the model.
13. **Dead or near-dead code candidates** (verify before removing): `SessionOrdering` (only `AppModel.ordered` -> menu/capture;
    pins remain, but "Pin" was named a speculative control in `every-control-needs-a-flow` memory); `PondCounts` old keys;
    `Policy/PondPanel`/`RoomPondPanel` (Pond pages "have no side panel" per `mac-app.md`); the `PondStates` older-host words.

## 6. Deepening candidates (ranked)

1. **One `ChatStatus` read straight from the host row.**
   - Owns: `needsYou {reason, text}`, `state`, `busy`, `helpersWorking`, `looping`, recent/earlier flags, rollup word. The
     daemon sends them; the Mac decodes them into one small struct and never re-derives.
   - Sketch: `struct ChatStatus { let attention: Attention?; let working: Bool; let kind: Mark }` decoded in
     `NativeSession`/`DaemonSession`; delete `NeedsYou.reason`, `StatusRollup.of(marks:)`, `StreamGlyphState.of`,
     `SessionOrdering`, `isLoopingNow`, `helpersKeepWorking`, `NativeAdapter.state(for:)`, `HostStatusMerge`.
   - Daemon work first: add the missing fields (rollup word and counts per stream/pond in `/state`, recent flag) and keep
     `NeedsYouReason` in a shared fixture with `stalled`. Tests become: decode fixtures from `src/fleet` tests (the same
     JSON the daemon tests use) instead of mirrored Swift tests.
   - Risk: medium. The Mac updates marks "local and instant" after a send; keep an optimistic overlay (`OptimisticWork`,
     `PressLedger`) that only overrides, never recomputes. Subsumes leaks 1-4.
2. **Daemon-sent Pond view with no role fallbacks.** Make `me.can`, `endOffer`, `statusLine`, `counts`, `canStartHere`
   required fields; delete `PondCan.roleDefault`, `PondSummary.endOffering` fallback, `PondStates.card` older-host words,
   `PondConnection.of`, `OlderKeys` and the 12 `PondCan(role:)` sites; remove the 7 stray `role == .owner` branches by adding
   `canLeave`/`isOwner`-style verdicts to the daemon's `can`. Interface: `PondCan.allows(_:)`, `PondCan.reason(_:)` only.
   Depends on nothing; unblocks candidate 4. Risk: low (bundled daemon). Tests: decode fixtures; tests for the fallbacks go.
3. **A `Notifier` decision moved to the daemon (`src/fleet` push) with the Mac only displaying.** The daemon posts a
   `notification` event (kind, session key, sentence); the Mac turns it into `UNNotification`. Deletes
   `NotificationPolicy.detect`, `NotificationText` rules. Test: one table of transitions in vitest. Depends on 1 for the
   shared reason vocabulary. Risk: medium; the Mac relies on its own detection when the daemon is down (spec decision:
   daemon-down means no notifications? ask the owner, Q3).
4. **Split `NativeHostClient` by route family** (`Sessions`, `Ponds`, `Projects`, `Routines`, `Pick`) with one `Routes` table
   for the 86 path literals; each file gets its DTOs. Pure move, no behaviour change, matches the cleanup backlog. Interface
   stays `NativeHostClient`'s public API via extensions. Risk: low. Makes leaks 7 and 8 reviewable.
5. **One relative-time and window helper** (`ShortRelativeTime` as the single formatter plus `RecentWindow.default`): delete
   the five hand copies and three window constants; the number comes from `/state` (`recentWindowMs`) so it cannot drift.
   Risk: low; check the "3h" vs "3h ago" strings per surface.
6. **Retire legacy status/tool vocabulary** (`NativeStatus.normalized*`): normalize once in the host's `/native/sessions` and
   history read; drop the Mac table and the Conductor-era names from core. Depends on a daemon migration; risk: low-medium
   (old chats' history rows). Also supports `src/` not leaking Conductor names.
7. **Move Conductor-source specials out of `HostSession`** (`conductorWorkspaceId`, `replyTarget`, `provider == "conductor"`)
   into an add-on adapter type, so `SqueakMacCore` has one source (Squeak) plus an `ExternalSession` extension. Risk: medium
   (capture, restore, notifications). Depends on 1.
8. **Retire `NativeChatLogic.startsTurn`-style turn logic** in `NativeTranscript` in favour of `TurnTimeline` for Squeak chats
   (timeline is already the stated single source). Tests: delete duplicates. Risk: medium (only for chats without the
   timeline route; if every bundled host has it, delete the fallback).

## 7. Open questions for the owner

1. Is the bundled daemon always newer than or equal to the app? If yes, delete every "older daemon" branch (about 177
   mentions). Recommended: yes, delete; the app ships its own daemon (`Daemon/DaemonInstaller.swift`).
2. Should the Mac show "needs you" from the daemon's `needsYou.reason` verbatim, including `stalled`? Recommended: yes, add
   `stalled` copy ("Stopped responding"); today a stalled chat is a needs-you on the phone/daemon and not on the Mac.
3. When the daemon is down, should the Mac still notify from its own poll (`NotificationPolicy.detect`)? There is nothing to
   poll without a daemon for Squeak chats, but the app also reads `conductor.db` directly. Recommended: no, notifications
   come from the daemon; the Mac stays quiet when it is down (it is the one fleet process).
4. Is Pin a kept feature (`SessionOrdering.pinned`, `Pin to top` in `WorkbenchSidebar.swift:906`, `PopupHome.swift:312`)? The
   memory notes call it a speculative control. Recommended: drop pins and `SessionOrdering` if no flow is named.
5. Which words should "recent" mean for a person: 24 h everywhere (Duck lists, Pond lists, menu bar)? Recommended: one
   setting from the daemon, default 24 h, used by the Mac and phone alike.
6. Are Conductor-source sessions still a Mac feature, or only an add-on? Recommended: add-on only; remove
   `provider == "conductor"` branches from core Mac code once the add-on adapter exists.
