# Architecture map: Mac views (`macos/Sources/SqueakMac/` + `SqueakMacAddons*`)

Snapshot of branch `room/polish` (Mac 2.35.8). Line counts are from `wc -l`. Vocabulary: deep module = small interface, much
behind it; shallow = interface as wide as its implementation; a leak = a decision made in the wrong place or more than once.

## 1. Purpose

The SwiftUI/AppKit layer of Squeak for Mac: it draws Ponds, the Room, Ducks (chats), Tasks, the sidebar, the dock/popup and
Settings, and owns window/focus/animation state. Per AGENTS.md it should decide nothing: plans, words and rules come from
`SqueakMacCore` (about 25 folders, e.g. `Ponds/PondDashboardPlan.swift`, `Room/RoomMessages.swift`, `Timeline/`) or from the
daemon. This target is 181 Swift files in the top folder plus `Ponds/` (18 files, 4.8k lines), `Room/` (9, 2.8k) and
`WorkPane/` (about 12 plus subfolders); about 47.8k lines in the top folder alone.

## 2. Modules

- **AppModel** (`AppModel.swift` 2744 lines, plus 12 extensions `AppModel+*.swift`, 2084 lines: Addons, Canvas, Ducks, Git,
  Home, Lifecycle, Native 776, NeedsYou, Panel, Projects, Queue, Setup). The `@Observable @MainActor` singleton
  (`AppModel.shared`, `AppModel.swift:25`). Owns: the session catalog (`hostSessions`, `:87`), optimistic send overlay
  (`optimistic`, `:222`), open chat transcript/activity/extras, asks, unread/seen, tabs, pins, workbench location and
  history, filters, search, awake/power/heat, notification and hotkey prefs, update state. Interface: about 150+ `var`s and
  methods read directly by views. Verdict: shallow and a god object. Its interface is its field list; every view reaches in
  (`@Environment(AppModel.self)`) and picks what it needs. Hidden depth exists only in the Core types it delegates to
  (`SessionGrouping`, `OptimisticWork`, `UnreadTracker`, `TabStore`, `DerivedCache`).
- **Ponds model** (`Ponds/PondsModel.swift` 883). `PondsModel.shared` (`:55`): the directory of Ponds from the host
  (`directory`, `:~120`), per-Pond `details`, invitations, outbox of Room/Duck sends, and about 40 async actions
  (`setPolicy`, `setRole`, `sendInvites`, `deletePond`, `startThread`, `send`...). `chrome(key:)` (`:230`) builds the per-Pond
  permissions bundle (`PondChrome`, from Core). Referenced as `PondsModel.shared` in 49 files. Mostly thin: it forwards to
  `NativeHostClient`/cloud and caches the result; rules live in Core (`PondChrome`, `PondCan`, `PondHeaderStatus`,
  `FreshPonds`). Medium depth.
- **Room** (`PondRoomView.swift` 519, `Room/` 9 files, 2.8k). `PondRoomStore.shared` (`PondRoomView.swift:276`) holds the
  Room feed, `canPost`, `ownerOffline` (`:20`, `:99-:259`). Views (`RoomMessageViews` 671, `RoomFlatRows`, `RoomTaskViews`,
  `RoomComposer`, `RoomInspector` 393) draw rows from Core's `RoomMessages.build` + `RoomFold.fold`
  (`PondRoomView.swift:351`). `RoomRosterStore.shared` (`Room/RoomRosterModel.swift:95`) owns the Duck roster. Good split:
  Core builds rows, views draw. The store type lives inside a view file.
- **Pond pages** (`Ponds/PondDashboard.swift` 414, `PondHome.swift` 438, `PondSettingsView.swift` 646, `PondSheets` 405,
  `PondFlowViews` 576, `PondThreadView` 581, `PondWorkspaces`, `PondHeaderMenu`...). Dashboard decisions are in Core
  `PondDashboardPlan`; the views fetch role/detail and hand them over. Medium depth.
- **WorkPane** (`WorkPane/*`, about 12 files + `Tabs/`, `RailPopovers/`): Pond-scoped rail, tab strip, item pages;
  `WorkPaneStore.swift` (34) and `PondLiveTabsModel.shared` hold open-tab state. Small, mostly view code.
- **Workbench shell** (`WorkbenchSidebar.swift` 1110, `WorkbenchCentre.swift` 905, `WorkbenchNavigation`, `WorkbenchPrefs`,
  `ConversationWindow` 567, `ConversationSidebar` 360, `HomePage`, `NewPages`). The window: sidebar of Ponds/Ducks, centre
  that routes `WorkbenchLocation` to a page. Sidebar is the largest view file and mixes row drawing with grouping and
  state queries (`WorkbenchSidebar.swift:306, 464, 489, 703`).
- **Chat transcript** (`SessionDetailView.swift` 994 with `DetailView:9`, `SessionDetail:78`; `MessageViews`,
  `TranscriptParts` 532, `NativeTimelineView`, `NativeCardsView`, `NativeChatViews` 483, `ChatComposerBox` 639,
  `ComposerField` 488, `QueueStack`, `ThreadPanel`, `Ponds/PondThreadView.swift` 581). Native chats read the host
  timeline reduced by Core's `TurnTimeline`/`TimelinePresentation`. Interface to AppModel is `displayMessages`,
  `timeline(for:)`, `liveState`. Several chat renderers (see leaks).
- **Composers** (`NewThreadComposer` 866, `QuickComposer` 700, `Room/RoomComposer` 307, `ChatComposerBox`, `ComposerCard`,
  `ComposerPicker`, `NewChatController` 321, `NewChatChrome`). Three or four composers sharing `ComposerCard`/`ComposerField`
  but each with its own send-mode and target logic.
- **Dock / popup / menu bar** (`DockViews` 959, `DockPanels`, `PopupHome` 600, `PopupKit`, `PopupSession`, `PopupControls`,
  `PopupNav`, `MenuBarPanel`, `PopoverView`, `SqueakMenu` 615, `FloatingDuck`). A second UI over the same AppModel.
- **Settings** (`SettingsView` 1005, `VoiceSettingsView` 1291, `ChannelsSettings` 689 + `ChannelsModel` 1214, `AddonsSettings`
  291, `AccountSettings`, `NotifySettingsView`, `SettingsComponents`, `UsageViews`, `DiskCleanupView`). `ChannelsModel` is a
  1214-line model for Telegram/Cliq config; `VoiceSettingsView` is the biggest view file by far at 1291 lines.
- **Setup/onboarding** (`SetupSteps`, `SetupViews`, `SetupHero`, `Onboarding`, `AppModel+Setup`, `DaemonManager`,
  `PermissionExplainer`). Deliberately not daemon-driven (daemon may be down).
- **Artifacts, canvases, files, changes** (`Artifacts*`, `Canvas*` 6 files, `FilesModel` 710, `FilesBrowser`, `FileViewer`,
  `ChangesStore`/`ChangesViews`, `GitViews`, `AppModel+Git`). Each has its own store/model with `.shared` singletons.
- **Design system** (`DesignSystem` 382, `Theme` 255, `Components`, `Glass`, `Motion`, `Typo`). Tokens and shared buttons.
- **Add-on registrar** (`SqueakMacAddons/InstalledAddons.swift` 10; `SqueakMacAddonsNone/InstalledAddons.swift` 7). A single
  `InstalledAddons.register(client:demo:into:)`; the real one `import Conductor` and registers `ConductorAddon`, the stub
  does nothing. Selected by `Package.swift:8-19` (file exists check). Deep in the good sense: the only place the app target
  names the add-on.

## 3. Data and state

- **Sources of truth (daemon/host):** sessions and ponds come from `/state` and the native host (`NativeHostClient`,
  `PondsModel.directory`); Core reducers turn them into view data. The Mac reads `conductor.db` itself only through the
  Conductor add-on (docs/agents/mac-app.md).
- **In memory (AppModel):** `hostSessions` is the one mirror of the catalog; `overlayCache` (derived overlay with
  optimistic work and Claude activity, `AppModel.swift:87-130`); `derived` cache keyed by `derivedRevision`
  (`:198`, used at `:1051, 1195-1226`). `knownMessages`, `needsYouText`, `asks`, `staleAsks`, `answeredAsks`, `liveSteps`
  are per-session side tables (`:278-283, 353`).
- **Persisted locally:** `UserDefaults` in 26 files / 42 call sites (hotkey, notifications, onboarding, tabs legacy,
  inspector visits, pond order and icons, workbench prefs, sidebar widths). One encrypted cache file in
  `Application Support/Squeak Mac/` (docs/agents/mac-app.md). `PondsModel` persists "hides" (`:62-67`).
- **Singletons:** 41 `static let shared` across the target (list: `grep -n 'static let shared'`), e.g. `AppModel`,
  `PondsModel`, `PondRoomStore`, `RoomRosterStore`, `RoomAttachmentStore`, `PondLiveTabsModel`, `PondOrderStore`,
  `PondIcons`, `ArtifactsStore`, `RemoteArtifactsStore`, `HistoryModel`, `WorkbenchPrefs`, `DockStore`, `NewChatController`.
  Pond state alone is spread across `PondsModel`, `PondRoomStore`, `RoomRosterStore`, `PondLiveTabsModel`, `PondOrderStore`,
  `PondIcons`, `PondOrigin`, `PondPanStore`, `PondScopeRequest`, `WorkPaneStore`.
- **Copies vs truth:** `PondsModel.details[...]` and `PondsModel.directory` both hold a Pond's role/name (the views read
  `detail?.myRole ?? pond?.role`, see leak 1); `AppModel.messages` (non-native transcript) vs host timeline for native chats
  (two paths by design, docs/agents/mac-app.md).

## 4. Seams

- **Mac view layer vs `SqueakMacCore`**: the main seam. Core owns plans and words (`PondDashboardPlan`, `PondSentence`,
  `PondHeaderStatus`, `RoomMessages`, `TimelinePresentation`, `SessionGrouping`, `NotificationContextPolicy`,
  `PondChrome`/`PondCan`). The views call these and draw. This is mostly respected: about 180 Core call sites versus a
  small number of inline rules (below).
- **Mac vs daemon**: `DaemonClient` (`/state`, `/control/*`) and `NativeHostClient` (native host: sessions, timeline,
  Ponds). URLSession appears only in `SignInSheet.swift` and `Updater.swift` in the views layer; 14 `JSONDecoder` call sites
  in the view target (should be in Core adapters). Host side decides session state, ask contents, Pond membership.
- **Mac vs cloud (relay/Catalyst)**: via `AccountModel` (367), `CloudModel`, `PondsModel` actions. Cloud decides
  membership enforcement and removal.
- **Mac vs add-ons**: `SqueakMacAddons` registrar -> `AddonRegistry` (Core `Addons/`), surfaced as `model.addons`
  (`AppModel+Addons.swift`), `model.addons.conductorLink` (`NewThreadComposer.swift:380`). See leak 6.
- **Mac vs phone channel / iPhone**: not in this area. Shapes must stay compatible with Core types shared by Swift/Node
  fixtures.

## 5. Leaks

1. **Role/permission fallback repeated in 6 views, `.owner` as the default.**
   `detail?.myRole ?? pond?.role ?? .owner` at `Ponds/PondDashboard.swift:14` and `:50`, `Ponds/PondSettingsView.swift:40`,
   `Room/RoomInspector.swift:24`, `Room/ZoomHeaderTrail.swift` (`share`); and `detail?.can ?? PondCan(role: pond?.role ?? .owner)`
   at `Ponds/PondHome.swift:241`, `Ponds/PondStateViews.swift:90`, `Ponds/PondsModel.swift:234` (plus `PondHome.swift:25`
   `pond.role != .owner`). `PondsModel.chrome(key:)` (`:230`) already builds `PondChrome` with `can`, but views bypass it.
   Defaulting an unknown role to Owner is a safety decision (unknown shows owner controls) made 8 times in views.
   Evidence: `grep -nE 'myRole \?\?|PondCan\(role' macos/Sources/SqueakMac -r`.
2. **Session-state predicates scattered across views and AppModel.** `state == .working/.blocked/.finished/.error` or
   `liveState == ...` appear in 27 files (about 91 hits). Examples: `QuickComposer.swift:437, 497, 528, 539, 664`
   (`target?.state == .working` five times to pick send mode and labels; note it reads the raw `state`, not
   `effectiveState`, which includes the optimistic overlay, `AppModel.swift:2145`); `SessionDetailView.swift:184, 249, 531,
536, 618, 852` (working = `liveState == .working || session.turnOpen == true` at `:852`, different from
   `AppModel.swift:2049` `effectiveState == .working || turnOpen == true`); `WorkbenchSidebar.swift:464, 489`
   (`SessionGrouping.kind(...) == .working || isActive`, duplicated between main row and workspace row). The attention rule
   `(state == .blocked && alive != false) || isLoopingNow` is written in `AppModel.swift:1149, 1186, 1226` (and Core
   `PondLogic.swift:35` has a parallel one). There is no single `isWorking`/`needsYou` on the session.
3. **Agent name/capability checks as raw strings.** `s.agent == "codex" ? "Codex" : "Claude"` in
   `AppModel+Native.swift:155`; another `agentName` at `PopupSession.swift:86` and `DesignSystem.swift:195-200`
   (`agent`, `agentName`); `session.agent == "claude"` gates model presets and features at `ChatExtrasViews.swift:40`,
   `NativeChatViews.swift:427`, `SessionDetailView.swift:924`. Three name helpers plus string compares for what is a
   capability (can pick model/effort).
4. **Duplicated "chat feed" structures.** Four independent transcript lists: `SessionDetailView.swift:279-283`
   (ScrollView+LazyVStack, 994-line view with follow driver, jump driver, row cache), `Ponds/PondThreadView.swift:171, 295`
   (shared Pond thread, two ScrollViews), `PondRoomView.swift` (Room feed, own list), `PopupSession.swift` (popup transcript).
   Each re-implements scroll-follow, queued rows, footers and "last assistant" lookups (`PopupSession.swift:33` and
   `AppModel.swift:1101, 2264` all find `last(where: role == .assistant && !text.isEmpty)`; `SessionDetailView.swift:154,
157, 350, 618` similar). The chat-must-be-smooth rule is therefore enforced in more than one place.
5. **String-built status and counts in views.** `Text(verbatim: "\(r.owner) \u{00B7} \(PondSentence.stateWord(...))")`
   (`PondPanel.swift:108`), `"\(line) \(held.count) waiting"` (`NewThreadComposer.swift:612`), `"\(n) waiting on you"`
   (`WorkbenchSidebar.swift:703`), `"\(s) ago"` (`QuickContext.swift:264`, while `DesignSystem.swift:161` and
   `DiskCleanupView.swift:233` have their own `RelativeDateTimeFormatter`), `"\(pond.name): \(freshness.line)"`
   (`PopupHome.swift:587`). Hand-rolled plurals in 8 places (`count == 1 ? "file" : "files"` at `ChangesViews.swift:22, 454`,
   `HomePage.swift:189`, `FilesBrowser.swift:130`, `ThreadPanel.swift:141`, `FloatingDuck.swift:189`,
   `ChannelsModel.swift:934`, `UsageViews.swift:276`); Core has a private `plural` in `NativeDiskCleanup.swift:146` only.
   Core has the right home (`PondWords.swift`, `PondSentence`) but it is used inconsistently.
6. **Add-on (Conductor) leakage into the app's core UI.** Package-level isolation is clean (`Package.swift:8-19`, only
   `SqueakMacAddons/InstalledAddons.swift:1` imports `Conductor`). But product code names Conductor concepts everywhere:
   `NewThreadComposer.swift` has 19 mentions and a first-class `conductorWorkspace` field (`:14, 41, 48, 84-95, 120-137,
215, 225, 407`) that changes the place line, folder, hold behaviour and ducksMode; `AppModel+Setup.swift` 16 mentions,
   `WorkbenchSidebar.swift` 11, `ChatActions.swift` 11, `WorkbenchCentre.swift` 9, `NewChatController.swift` 7. Chat extras
   (`ChatActions.swift`, `AppModel.swift:262, 279`) are documented as "Conductor chat" state. Deleting `Addons/Conductor`
   keeps the build but leaves dead branches in these views (the stub registrar proves they must compile without it).
   `ducksMode` (`AppModel.shared.ducksMode`) is read inside the composer to decide between Conductor workspace and Squeak
   branch.
7. **God files.** `AppModel.swift` 2744, `VoiceSettingsView` 1291, `ChannelsModel` 1214, `WorkbenchSidebar` 1110, `SettingsView`
   1005, `SessionDetailView` 994, `DockViews` 959, `WorkbenchCentre` 905, `PondsModel` 883, `NewThreadComposer` 866,
   `Updater` 836. `AppModel` also holds unrelated clusters: awake/power/heat/hotspot (`AppModel.swift:1577-1660`, 15
   `private(set)` flags), notification prefs (`:523-527`), update badge, voice. These are feature models parked on the
   shared object. `docs/agents/cleanup.md` lists the intended splits.
8. **Singleton sprawl hides state ownership.** 41 `.shared` objects; Pond state alone has 10 owners (section 3). Views
   reach `PondsModel.shared` directly instead of through the environment (49 files), and `PondsModel.homeProject` reads
   `AppModel.shared.focus.pond` (`PondsModel.swift:312`), while `AppModel` reads `PondsModel`/`DockStore`
   (`AppModel.swift:155`): two-way singleton coupling. This makes views untestable without the singletons.
9. **View-owned state types inside view files.** `PondRoomStore` (`PondRoomView.swift:276`), `ArtifactsStore`
   (`ArtifactsViews.swift:59`), `RemoteArtifactsStore` (`:275`), `HistoryModel` (`HistoryViews.swift:17`),
   `StreamArtifactsPin` (`DockViews.swift:941`), `PondOrigin`/`PondPanStore` (`Ponds/PondFlowViews.swift:14, 218`),
   `RoomAttachmentStore` (`Room/RoomAttachmentViews.swift:168`). Models should live beside Core tests; views files then
   mix decisions with drawing and can only be tested through the UI.
10. **Owner-mac resolution repeated.** `private var ownerMac: String { PondsModel.shared.chrome(key: ...).ownerMac }` in
    `ArtifactViewer.swift:63`, `ArtifactsViews.swift:294`, `CanvasViewer.swift:240` (same line, three files).
11. **Dead/parallel paths.** `SqueakMacAddonsNone` is exercised only when the folder is deleted; `AppModel+Addons.swift`
    `addonsOldDaemon` (`AppModel.swift:143`) is a compat branch for old daemons. `ChatHistoryPopover`/`HistoryViews`
    (edit-from-turn) and the legacy tab adoption (`AppModel.swift:498` `tabStore.adoptLegacy`) are migrations to retire
    when their release window passes (needs owner confirmation).

## 6. Deepening candidates (ranked)

1. **`SessionPresentation` in Core: one place that answers "what is this chat doing".** Owns `isWorking`, `needsYou`,
   `canSteer`, `sendMode`, `agent` display name and capabilities, built from `HostSession` + `OptimisticWork` + `turnOpen`.
   Sketch: `struct ChatStatus { var phase: Phase; var needsYou: Bool; var agent: AgentKind; var sendModes: SendModes }`,
   `ChatStatus.of(session, overlay:, now:)`. Deletes leaks 2 and 3 (about 27 files of predicates, three agent-name
   helpers); `QuickComposer`, `SessionDetailView`, sidebar, popup and `AppModel.attentionCount` read one value. Tests:
   table-driven in `SqueakMacCoreTests` (blocked + dead, looping, optimistic send, codex vs claude). Risk: medium, many
   call sites; do mechanically with a compatibility shim. Independent; unlocks 3.
2. **`PondAccess` resolved once: views take a `PondChrome`, never a role.** Make `PondsModel.chrome(key:)` the only way views
   learn role/can/owner mac, with the unknown-role default decided once (probably Viewer/none, see open question 1).
   Sketch: `ponds.chrome(key).can.postInRoom`, `.ownerMac`, `.role`. Deletes the 8 fallbacks (leak 1) and the three
   `ownerMac` helpers (leak 10). Tests: Core tests for the default. Risk: low; the type already exists.
3. **One `ChatFeed` view over a Core `FeedSource` protocol.** Core produces ordered rows (`TimelinePresentation`,
   `RoomMessages`, Pond thread events) as a common `[FeedRow]`; one SwiftUI `FeedList` owns scroll-follow, anchoring,
   queued rows and footers. Sketch: `protocol FeedSource { var rows: [FeedRow]; var tail: TailState }`; session detail,
   Pond thread, Room and popup supply a source. Deletes the four lists and their follow drivers (leak 4); gives the
   chat-must-be-smooth rule one test target. Risk: high (scroll behaviour is delicate; follow the owner's smoothness rule);
   do after 1, and spike behind a flag on the Room first (simplest feed).
4. **`Words` module (counts, plurals, relative time, status lines).** Core `Words.count(_ n, "file")`,
   `Words.ago(_ date)`, `Words.statusLine(...)`; all `Text(verbatim: "\(...)")` composition moves to it with tests.
   Deletes leak 5 (8 plural sites, 3 relative-time helpers, string-joined status). Risk: low. Good first PR.
5. **Split `AppModel` into feature models injected via environment** (`AwakeModel`, `NotificationPrefs`, `UpdateModel`,
   `VoiceModel`, `ChatModel` for the open chat, `SessionCatalog` for the list and derived caches). `AppModel` remains the
   coordinator with a narrow interface. Deletes leak 7's biggest file and enables per-model tests. Replace direct
   `.shared` lookups with environment injection as each model moves (leak 8). Risk: medium-high, `@Observable` granularity
   already helps; move cluster by cluster, awake first (15 flags, few readers).
6. **Add-on seam as capability, not name.** The composer asks `place.kind`/`PlaceProvider` (Squeak branch, Pond folder,
   add-on workspace) instead of `conductorWorkspace`; chat extras become an `ExtrasProvider` registered by the add-on.
   Deletes the Conductor-named branches from `NewThreadComposer`, `AppModel+Setup`, `ChatActions`, sidebar (leak 6) so that
   `SqueakMacAddonsNone` truly means no add-on code. Risk: medium; needs the add-on's current behaviour pinned first.
7. **Move view-embedded stores to Core/Models** (`PondRoomStore`, `ArtifactsStore`, `HistoryModel`...) and pass via
   environment (leak 9). Mechanical; follows 5. Risk: low.
8. **Break up `VoiceSettingsView`/`ChannelsModel`/`SettingsView`** by section into small views plus one model each
   (see `docs/agents/cleanup.md`). Risk: low, no behaviour change.

Dependencies: 4 and 2 are standalone and cheap; 1 before 3; 5 before 7; 6 after 1 and 2.

## 7. Open questions for the owner

1. What role should a Pond with an unknown role show? Today views default to Owner (leak 1). Recommend: Viewer (read only)
   until the host says otherwise, since showing owner controls to a member is the worse failure.
2. Is the popup transcript (`PopupSession`) meant to stay a separate feed, or become the same view as the main chat? Recommend
   one feed (candidate 3), popup as a compact style.
3. Should add-on chats keep first-class UI affordances (Conductor workspace picker in the new-Duck composer), given the
   direction of moving off Conductor? Recommend: keep behaviour, but behind the add-on seam (candidate 6), no Conductor
   names in core views.
4. Can `addonsOldDaemon`, `tabStore.adoptLegacy` and edit-from-turn history be retired? Recommend: drop the compat paths
   once every shipped Mac embeds the daemon (daemon-fixes-need-a-Mac-release note), list them in a cleanup PR.
5. Do you want a single wording owner for user-visible sentences (candidate 4), accepting small text changes where views
   currently differ ("waiting", "waiting on you")? Recommend yes, unify to the Core wording.
