# Survey 06: residue (slices 06.1-06.9)

Read-only survey at origin/master db5f042a. All paths relative to the repo root. Sizes: S/M/L as in PLAN.md.
Greps are case-insensitive `conductor` unless stated; "non-test" excludes `*.test.ts`.

Headline facts

- `conductor` counts (hits / files): src/fleet 650 / 79 (non-test 326 / 49, tests 324); src/native 39 / 11; src/remote 188 / 10;
  src/squeak (app.ts 17, uninstall.ts 12); src/types.ts 4; all of src 1003 / 141 (non-test 524). SqueakMacCore 267 / 49;
  SqueakMac (views) 190 / 39; ios/SqueakCore 317 / 51; src/shared 0; src/cloud 0; src/flotilla 3 / 2.
- Top non-test files: remote-bridge.ts 75, fleet/merge.ts 55, fleet-controller.ts 35, fleet/types.ts 29, squeak/app.ts 17,
  hook-ingress.ts 16, runtime.ts 13, host-fixtures.ts 12, radar.ts 10, active.ts 10.
- Identifiers in src/fleet: `conductorSessionId` 105, `withConductorHost` 22 (test fixture helper, host-fixtures.ts),
  `conductorWaiting` 13, `conductorWorkspaceId` 11, `openConductorSession` 5, `conductorHarness` 4, plus ~215 lowercase and ~248
  capitalised hits that are mostly comments and wording.
- PLAN.md says 06.1 touches `src/shared/shapes.ts`: wrong. It has no `conductor` text. The phone wire names live in
  `src/types.ts:103,115` (QueueItem/SessionOffset, internal), `src/fleet/runtime.ts:276-277` (`/state`), and
  `src/remote/remote-bridge.ts` (phone snapshot, 50 `conductorSessionId`).
- Phone fixtures do NOT pin the names: `grep -rl conductorSessionId` over every `*.json` in the repo returns nothing. Swift pins them
  in inline JSON in tests (macos/Tests/SqueakMacCoreTests/DaemonTests.swift:40,60; AnswerTests; ChatExtrasTests;
  AgentMarkAssetTests; TestSupport) and ios/SqueakCore tests (~24 test files), and `ios/SqueakCore/Sources/SqueakCore/Models.swift:80,220-251`
  (`handle = sessionId ?? conductorSessionId`, `isConductor`, `sourceLabel`).
- Add-on vocabulary vs core residue. Add-on vocabulary (keep): `addons/conductor/**`, `macos/Addons/Conductor/**`
  (7 hits in ConductorLocalAdapter.swift), `import-conductor`, `move-from-conductor`, `imported_conductor_sessions` table
  (src/native/store.ts:1029-1032), `conductor.json` reader (src/native/project-settings.ts:92, settings source label
  "conductor.json"), `CONDUCTOR_ROOT_PATH/WORKSPACE_PATH/WORKSPACE_NAME/PORT` script env aliases (src/native/scripts.ts:32-35,
  documented as "so scripts written for Conductor run unchanged"). Those 39 `src/native` hits are mostly intentional compat,
  not residue. Core residue: everything in src/fleet, src/remote, src/squeak/app.ts, src/types.ts and Mac Core model/policy.

## 06.1 Rename `conductor*` in fleet/, phone wire keeps aliases

1. Pointers. `hostSessionId`/`hostWorkspaceId` already exist as the "generic twin" (`src/fleet/types.ts:118,120`; comments at 117,119).
   `conductorSessionId` is `src/fleet/types.ts:112`, `conductorWorkspaceId` `:114`, `conductorWaiting` `:194`,
   `SessionOrigin = "conductor" | ...` `:25`. `/state` emits only the old names (`src/fleet/runtime.ts:276-277`, `conductorWaiting`
   `:265`, `replyTarget` `:284`); `/state` has no `hostSessionId` yet. Core fallback pairs
   `session.hostSessionId ?? session.conductorSessionId` at `src/fleet/reply-router.ts:18,97,121,241`, `src/squeak/app.ts:612-613,1098,1429`.
   `src/fleet/host-fixtures.ts:27` maps `hostSessionId: fixture.conductorSessionId`. Merge variable `conductor = pickHost(group)`
   `src/fleet/merge.ts:50-123` (`conductorGraceMs` `:76`). Persisted column `conductor_session_id` in bridge.db
   `src/fleet/fleet-store.ts:90,248-276` (table `fleet_reply_target`) needs a column migration or a kept column (comment at
   reply-router.ts:15 says it is deliberately kept). `ConductorSessionRef` `src/types.ts:42` is an unrelated add-on type that core still exports.
   Phone side: `src/remote/remote-bridge.ts:451,1168,3943,4530-4632,5947,5979`; `src/voice/favorites.ts:22-23` reads
   `conductorWorkspaceId`; `src/voice/fixtures.ts:6-13`.
2. Counts. Spec 06 gives none. fleet.md claims "150+ non-test" and "67 occurrences of the two fields across src"; real: `conductorSessionId|conductorWorkspaceId`
   = 176 hits in src (80 non-test), 20 in addons/. Non-test `conductor` in src/fleet = 326 (49 files).
3. Size. L is too big in files (79 fleet files, mostly tests) and it spans daemon wire. Split:
   - 06.1a (M) core model: `src/fleet/types.ts`, `merge.ts`, `host-fixtures.ts`, `runtime.ts` (add `hostSessionId`/`hostWorkspaceId`/`hostWaiting`
     to `/state`, keep `conductor*` emitted as aliases), `reply-router.ts`, `answer-command.ts`, `active.ts`, `src/types.ts`; rename `withConductorHost`
     to `withHost` across ~25 test files (mechanical). Fix `merge.ts` variable `conductor` -> `host`. after: 01.3, 02.3, 07.5.
   - 06.1b (M) wording and semantics: `fleet-controller.ts` (35), `hook-ingress.ts` (16), `radar.ts`, `window-tabs.ts`, `reply-types.ts`,
     `observers/{claude-transcript,codex-rollout,squeak-native}.ts`, `src/squeak/app.ts` (the agent system-prompt strings at 194-201 must stay add-on-sourced),
     `src/squeak/uninstall.ts` (12; check whether it is add-on cleanup), `src/voice/{favorites,fixtures}.ts`. after: 06.1a.
   - 06.1c (S/M) phone side: `src/remote/remote-bridge.ts` (75) plus its 4 test files: emit `hostSessionId` next to `conductorSessionId`
     and `kind:"conductor"`; the phone alias stays (iPhone is deferred, ios-deferred memory). after: 06.1a. Does not touch ios.
   Do NOT rename the SQLite column in 06.1 (pure alias work, no migration); leave a note, or fold into 06.9 style migration later.
4. Hidden deps. Phase 1: 22.2/22.4 edit `src/fleet/chat-starter.ts` and `native-phone.ts` neighbours; 07.8 edits `src/native/agent-tools.ts` only (no overlap).
   Overlaps with phase-2: 01.3/02.3/07.5 (listed). Also overlaps with 06.3 on `fleet-monitor.ts`, with 06.2 on Swift decoding (Swift must
   read both `hostSessionId` and `conductorSessionId` until daemon is guaranteed new, but bundled daemon makes this a one-release add).
5. Behaviour-neutral. Yes if `/state` and phone keep emitting the old keys and add the new ones; pure addition plus internal renames under existing tests.
   No if any key is dropped (old iPhone and the current Mac read them).
6. First failing test. `src/fleet/runtime.test.ts` (or `runtime-state.test.ts`): serialize a session built with `withHost({hostSessionId:"h1"})` and
   assert `body.hostSessionId === "h1" && body.conductorSessionId === "h1"`. For 06.1c: `src/remote/remote-bridge.test.ts` assert the phone row has both.
7. Risks. Wire drift between Node and Swift (docs/agents/phone-channel.md rule: regenerate fixtures, run both suites); the rename sweeps hold the tree
   so run alone and merge first (PLAN.md:826).

## 06.2 Same rename in native/ and Mac Core

1. Pointers. `src/native/` is almost clean: 39 hits, 11 files, of which the real residue is ~4 comments (inline-images.ts, project-prefs.ts,
   room-attachments.ts, model-catalog.ts, types.ts, binaries.ts, one each). The rest is intentional compat (conductor.json settings source
   `project-settings.ts:19,85-144`, CONDUCTOR_* script env `scripts.ts:24-35`, table `imported_conductor_sessions` `store.ts:1029`). Recommend:
   keep those three compat items, rename wording only. So the work is the Mac: `SqueakMacCore` 267 hits / 49 files. Heaviest:
   Model/SetupChecklist.swift 27, Addons/AddonRegistry.swift 20, Adapters/DaemonModels.swift 16, Adapters/Answer.swift 12,
   Adapters/DaemonAdapter.swift 11, Adapters/DaemonClient.swift 9, Model/HostSession.swift 7 (fields `conductorWorkspaceId`/`conductorSessionId`
   `HostSession.swift:40-41,129,153-154`), Policy/SidebarTree.swift 6, Policy/NewPages.swift 6, Model/SetupTips.swift 6, Uninstall/UninstallRunner.swift 5.
   Identifiers: `conductorSessionId` 21, `conductorWorkspaceId` 19, `conductorInstalled` 9, `restartConductor` 7, `replyIntoConductor` 6,
   `conductorWaiting` 5, `conductorSkipped` 5, `conductorLink*` ~14, `conductorWorkspaces` 4.
   The Swift add-on `macos/Addons/Conductor/**` also reads the two fields (ConductorLocalAdapter 7, ConductorAddon, DaemonSender) and must be in the same PR.
2. Counts. Spec has none. Test/fixture pins in macos/Tests: AnswerTests, DaemonTests, TestSupport, AgentMarkAssetTests, SidebarTreeTests, ChatExtrasTests.
3. Size. L, but only if the Mac view layer (SqueakMac, 190 hits) stays out (it belongs to 06.4). Still wide: propose
   - 06.2a (M) daemon wording in `src/native/**` comments + `types.ts` (S really; fold into 06.1b). No schema change.
   - 06.2b (L, one agent) Mac Core: rename `HostSession.conductorSessionId/conductorWorkspaceId` -> `hostSessionId`/`hostWorkspaceId`, DaemonModels decode both,
     DaemonAdapter, Answer, ChatExtras, SidebarTree/SidebarSections, AgentMarkAsset, Broker, plus the Conductor Swift add-on and ~8 test files. after: 06.1a.
   - SetupChecklist/SetupTips/UninstallRunner/AddonRegistry names (`conductorInstalled`, `restartConductor`, `setUpConductor`) are add-on setup UI: that is 06.4,
     or a 06.2c (S) that renames them to add-on-generic setup names. Put them in 06.4 to avoid double work.
4. Hidden deps. 06.4 (HostSession specials) edits the same files: strictly sequential (06.2 then 06.4; already `after:`). 01.7 status sweep touches
   `HostSession.swift`/`SidebarTree.swift`/`NativeStatus.swift`; 22.5/22.6 touch `NewPages.swift`, `AppModel.swift`; 12.2 touches `NativeHostClient.swift`.
   Run 06.2b right after 01.7 lands, alone.
5. Behaviour-neutral. Yes for the Mac side if decode accepts both keys; pure renames under XCTest/Swift Testing (`macos/scripts/test.sh`).
6. First failing test. `macos/Tests/SqueakMacCoreTests/DaemonTests.swift` (inline JSON at lines 40/60): decode a row with only `hostSessionId` and
   expect `mapped.hostSessionId == "c1"`; one more with only the old key (alias) expecting the same.
7. Risks. Mac and daemon ship together (bundled daemon), but a Mac talking to a stale launchd daemon during update must still decode: keep both keys decodable for one release.

## 06.3 Move add-on-only code into the add-on seam

1. Pointers (real paths). Importers outside tests:
   - `src/utils/workspace-priority.ts` (70) and `src/utils/branch-name.ts` (35): only `addons/conductor/registry.ts:18-19`. Tests beside them move too.
   - `src/adapters/claude-code.ts` (582): `ClaudeCodeAdapter` only `addons/conductor/index.ts:4` (test `src/adapters/claude-code.test.ts:22`).
     But `toClaudeCliModel` lives in the same file and is imported by core `src/native/claude-runner.ts:6` and by add-ons `import-conductor.ts:7`,
     `mirror.ts:3`. The move must first extract `toClaudeCliModel` (~20 lines) to e.g. `src/native/claude-model.ts` and repoint those four imports.
   - Terminal replier: `src/fleet/terminal-reply.ts` (423), `terminal-process.ts` (300), `terminal-screen.ts` (161), `terminal-addon-replier.ts` (69).
     Importers: `addons/claude-external/index.ts`, `addons/codex-external/index.ts`. The target is `addons/claude-external` (and codex-external), NOT
     `addons/conductor`: spec/PLAN wording ("addons/conductor") is wrong for these three. Core coupling: `src/squeak/app.ts:75`
     imports `lastAgentMessage` from `terminal-reply.ts`; `terminal-reply.ts` imports `hands.ts` (core: also used by `hotspot.ts`, `mac-controls.ts`, `hands-grants.ts`,
     `window-tabs.ts`, and `addons/conductor/ui.ts`), so `hands.ts` stays in core; extract `lastAgentMessage`.
   - Cowork: `src/fleet/observers/claude-cowork.ts` (203). Core imports it as a type and wires `deps.cowork` in `src/fleet/fleet-monitor.ts:19,58-59,476`
     (`safeObserve(() => this.deps.cowork?.observe() ?? [], "claude-cowork")`); add-on side `addons/claude-external/index.ts`. Move = delete the `cowork` dep, add it as an
     observer in claude-external (already the host of an observer seam).
   - Liveness: `src/fleet/observers/process-liveness.ts` (228). Core uses: type `LiveAgentProcess` in `merge.ts:3`, `runtime.ts:50,62,139`
     (`liveness` option), `src/addon-host.ts`, `src/addons.ts`; functions `classifyCommand`, `parseLsofOutput` in `src/fleet/spawn-parents.ts:7` and `terminal-process.ts`.
     So only the type and the two parsers need to stay; the observer class moves. Add-ons using it: claude-external, codex-external.
   - `src/core/repository.ts` (13-line function dir) is a separate fleet.md item, not in 06.3.
   - Guard test: existing `src/addons-guard.test.ts` has three guards (no `src/`->`addons/`; moved Conductor modules; moved RasanAI). The requested test
     "lists every `src/` module add-ons import and fails on a new one" is new: today add-ons import 46 distinct `src/...` module specifiers (36 non-test):
     most frequent `fleet/types.js` 11, `addons.js` 10, `utils/logger.js` 8, `types.js` 8, `fleet/question.js` 4, `fleet/chat-starter.js` 4. Snapshot that list in the guard test.
2. Counts. Spec says nothing numeric; verified above. Add-on imports per add-on: claude-external 8, codex-external 6, rasanai 8 distinct core modules.
3. Size. M is wrong: terminal-reply+process+screen+their tests are ~1,300 lines and cut across core callers; Cowork and liveness touch `fleet-monitor.ts`/`merge.ts`/`runtime.ts`.
   Split:
   - 06.3a (S/M) `workspace-priority`, `branch-name`, `ClaudeCodeAdapter` + extract `toClaudeCliModel` + new guard test (snapshot of imports). Files: src/utils, src/adapters,
     src/native/claude-runner.ts, addons/conductor/{registry,index,import-conductor,mirror}.ts, src/addons-guard.test.ts. after: none really (06.1 not needed); keep `after: 06.1` only to avoid
     rebase pain on `fleet/` (it does not touch fleet).
   - 06.3b (M) Terminal replier + Cowork -> claude-external/codex-external; extract `lastAgentMessage`; remove `cowork` dep from `fleet-monitor.ts`. after: 06.1a (fleet-monitor overlap).
   - 06.3c (M) liveness observer -> add-ons, keep `LiveAgentProcess` and `classifyCommand`/`parseLsofOutput` in core (`fleet/process-table.ts`). after: 06.3b.
4. Hidden deps. Phase 1 is `fleet/chat-starter.ts`-adjacent only; no overlap. 06.1a (fleet-monitor/merge/runtime). Check `addons.ts` types after move: `AddonLiveness` already an add-on seam.
5. Behaviour-neutral. Yes: file moves under existing tests, except 06.3b/c must verify that the Terminal replier/Cowork still load only when the add-on is enabled (the default is off,
   so core `fleet-monitor` currently does nothing without it anyway). Run `src/addons.test.ts`, `src/fleet/external-agents.test.ts`.
6. First failing test. `src/addons-guard.test.ts`: new `it("add-ons import only these src modules")` that walks `addons/**/*.ts`, collects `../../src/...` specifiers and
   `expect(sorted).toEqual(ALLOWED)`; it fails the moment a module moves or a new one appears. For 06.3a also `expect(fs.existsSync("src/utils/branch-name.ts")).toBe(false)`.
7. Risks. `toClaudeCliModel` extraction breaking the model-alias path (docs/agents/conductor.md gotcha: CLI exits 1 on a bad alias); the add-on import list must be updated by the
   same PR as any move or the guard goes red for other agents' branches.

## 06.4 Conductor specials leave `HostSession` and core Mac views

1. Pointers. `HostSession.conductorWorkspaceId/conductorSessionId` (`macos/Sources/SqueakMacCore/Model/HostSession.swift:40-41`, init `:129,153-154`),
   `replyTarget` `:39`; `DaemonAdapter.swift:35,52,64` (`provider == "conductor"`, `conductorSession`, `caps.openInHost`); `NotificationPolicy.swift:85`
   (`s.key.provider == "conductor" || s.source == .squeak`); `SessionSource.swift:9`, `AgentMarkAsset.swift:32`, `NotifySettings.swift:12-16` (the "conductor" -> `.replyable` alias).
   Composer: `Policy/NewPages.swift:68,96` (`conductorWorkspacePlus`, `.conductorThread`), `Ponds/MainPlace.swift:96-100` (`placeLine(... conductorWorkspace:)`), views `SqueakMac/NewChatController.swift:189`,
   `WorkbenchCentre.swift:599-600` (`workspace.chats.first?.conductorWorkspaceId` -> `openNewThread(conductorWorkspaceId:)`), `QuickComposer.swift`, `QuickContext.swift`,
   `NewThreadComposer.swift`, `WorkbenchSidebar.swift`, `AppModel.swift`, `AppModel+Setup.swift`, `ChatActions.swift`, `CommandPaletteView.swift`, `PopupHome.swift`, `AgentMark.swift`,
   `SessionDetailView.swift`, `DemoData.swift:207-225`, `SqueakMacApp.swift:222`. Views: 190 hits / 39 files (conductorWorkspace 15, conductorWorkspaceId 14, showsConductorBadge 6, ConductorMarker 5).
2. Counts. None claimed. Grep above.
3. Size. M is optimistic: 39 view files plus Core, UI-affecting. Split: 06.4a (M) Core: HostSession, DaemonAdapter, SessionSource, NotificationPolicy, NewPages (`.placeKind(...)`),
   MainPlace, NotifySettings + tests. 06.4b (M) views using the new names (`SqueakMac/*`, ~15 files with real logic; DemoData). after: 06.4a.
4. Hidden deps. Phase 1: 22.5/22.6 rewrite `NewPages.swift`, `AppModel.swift`, `PondDashboard.swift`, delete `NewChatIn` place logic: 06.4 must come after 22.5/22.6 (not in `after:`). 23.x polish and
   SessionDetailView Duckling rows (23.x) touch `SessionDetailView.swift`. 01.7 (listed) sweeps 27 view files. 06.2 listed.
5. Behaviour-neutral. Mostly yes (renames; the composer "place kind" must route identically for a non-Conductor-user). Risk of a visible change when the add-on is on: needs a Conductor add-on regression (macos/Addons/Conductor tests).
6. First failing test. `macos/Tests/SqueakMacCoreTests/NewPagesTests.swift` (find existing): a place `.placeKind(.hostWorkspace(id))` yields the same page as the old `conductorWorkspacePlus`; plus
   `SidebarTreeTests`/`DaemonTests`: `HostSession` has no member named `conductorWorkspaceId` (compile-time).
7. Risks. Collides with every phase-1 Mac UI branch; schedule last among Mac renames. The "conductor" `provider` string is also add-on identity: keep it as add-on data, not as a core constant.

## 06.5 Firebase leaves Ponds and cloud code

1. Pointers. `legacyRelay`: `src/flotilla/service.ts:652` (Set), `:1669` (adds `pondName` to the invite create call), `:2969-2970` (set when `ensurePond` returns "unsupported");
   source of "unsupported": `src/flotilla/invites-port.ts:85-88,249-255` (404/405 from a relay without the route); test stub `src/flotilla/pond-ending.test.ts:558`.
   `location: unknown`: `src/flotilla/service.ts:249` (`PondRecord.location`), `:356` (options), `:361` (`storeFor?: (location: unknown, pondToken?)`); typed `CloudLocation` exists in
   `src/cloud/location.ts:24-27` (`provider: "firebase" | "catalyst"`; `firebaseLocation`, `databaseUrl`, `.firebasedatabase.app` check `:7-14,96-119`). Wording: `service.ts:194` (NO_CLOUD says "Firebase or Catalyst"),
   `:355,362,364,1913,2552` comments, `src/flotilla/relay.ts:15`. "Branches": `src/cloud/control.ts:75-78` forwards `/firebase/{rename,setup,project,projects}`, `:46,102-126` Firebase info, `src/cloud/config.ts:24,47-48,81,96-98`
   (`active: "firebase"|"catalyst"|"hosted"`), `src/cloud/move.ts`, `src/cloud/hosted.ts`, `catalyst-store.ts`.
2. Counts. `firebase` hits: src/flotilla 35 / 16 files (mostly tests), src/cloud 136 / 8 files, src/remote 23 / 7, src/cliq 58 / 6, macos/Sources 6 / 4 files
   (CloudLayer.swift:9,57 `Legacy.firebase`, CliqSetup.swift:18 "firebase/both" inbox, SettingsView.swift:84 keyword), relay 1 (rules.js:1 comment).
3. Size. M if scoped to `src/flotilla` + `src/cloud` wording and the `legacyRelay` branch; too big if "cloud code" means removing the Firebase provider (the phone channel and Cliq stay on RTDB, per spec, so
   `src/cloud/location.ts` `provider:"firebase"` and `firebaseLocation` MUST stay for the channel). Clarify and split:
   - 06.5a (S) `legacyRelay` + `unsupported` path (the relay is the floor; `ensurePond` always supported), type `location` as `CloudLocation`, `storeFor(location: CloudLocation)`, fix the
     six comments and NO_CLOUD copy. Files: flotilla/service.ts, invites-port.ts, relay.ts, mount.ts, index.ts, tests (16 test files). after: 02.2.
   - 06.5b (S) dead `/firebase/*` control routes + `FirebaseCloudConfig` in `cloud/control.ts`, `cloud/config.ts` only if the owner confirms they are unused by the Mac (grep macos: no caller of `/firebase/`).
4. Hidden deps. `src/flotilla/service.ts` is edited by 22.3, 02.2, 13.2, 13.6, 21.6, 25.17, 25.18, then 05.9-05.11 (PLAN.md:815). `service.ts` is 5,000+ lines: schedule 06.5a right after 02.2 and before 13.x,
   or rebase pain. `PondRecord.location` also serialised into `ponds.json`: a type change only, no data change.
5. Behaviour-neutral. 06.5a yes if the relay deployed is >= the route-supporting version (relay 1.5.0 live per memory; check `/ponds/<id>/share` is deployed). Otherwise old self-hosted relays lose the legacy `pondName` path.
6. First failing test. `src/flotilla/pond-ending.test.ts:558`: replace the stub `ensurePond = async () => "unsupported"` expectation with: invite create never sends `pondName`
   (assert the `port.create` payload has no `pondName` key). New test in `src/flotilla/invites-port.test.ts`: 404 on `/share` now throws instead of returning "unsupported".
7. Risks. "Firebase leaves cloud code" is ambiguous vs the spec's own "phone channel and Cliq stay on Realtime Database"; cut the slice at flotilla + invite/relay path only.

## 06.6 Mac drops "older daemon" fallbacks and NativeStatus legacy normalisation

1. Pointers. `macos/Sources/SqueakMacCore/Adapters/NativeStatus.swift:1-45` (enum with `normalized`, `isAwaitingPerson`, `isAwaitingApproval`, `isStopping`, `normalizedTool` 8 tool renames). Users:
   `NativeChatSync`, `NativeChatLogic`, `NativeHostClient:69` (comment), `NativeAdapter`, `NativeTranscript`, `PondLogic`, `OptimisticWork`, `DaemonInstaller`, `SqueakMac/AppModel+Native.swift`;
   9 call sites of `NativeStatus.normalized`/`normalizedTool`. Daemon side: legacy statuses are rewritten once by the SQL migration at `src/native/store.ts:128-135`; still emitted as input
   by `src/fleet/observers/squeak-native.ts:167-172` (for the Conductor add-on's rows) and `src/types.ts:13-14` / `src/native/types.ts:16 LegacySessionStatus`. The NativeStatus comment says
   Conductor chats still use the old words, so removal depends on the Conductor add-on mapping to new names first (the Swift add-on `macos/Addons/Conductor` and `observers/squeak-native.ts`).
2. Counts. "About 177": verified close. Lines in `macos/Sources` matching `older (daemon|host)|old daemon|an older` (case-insensitive): SqueakMacCore 175, SqueakMac 33, total 208 in 83 files. `older daemon|old daemon` alone: 83 lines.
   (mac-core.md's 177 is the Core-only figure.) By directory, lines / files: Ponds 57/15, Adapters 46/12, Channels 24/8, Room 16/6, Policy 15/12, Model 11/4, Timeline 4/2, Broker 1/1, Updates 1/1, SqueakMac views 33/22.
   Heaviest files: PondModels 25, DaemonModels 14, NativeHostClient 14, VoiceSettings 7, RoomModels 7, HostSession 7, PondsClient 6. `decodeIfPresent` appears 41 times in Core (not all legacy).
   Note: many hits are not "dead fallbacks" but optional-field decoding that is also what makes a fixture work; deleting `lenient`/optional decode needs the field made non-optional in the Model and every test fixture updated.
3. Size. L is too big (208 lines, 83 files, every Model decoder). Split by directory, each its own PR:
   - 06.6a (M) Ponds + Room (73 lines / 21 files): PondModels, PondStates, PondDashboardPlan, PondsClient, PondPolicy, RoomModels, RoomTasks... after: 01.7, 02.6 (PondChrome).
   - 06.6b (M) Adapters + Broker + Model + NativeStatus (58 lines / 17 files): DaemonModels, NativeHostClient (14), DaemonClient, HostSession, NativeAdapter, NativeStatus removal.
     after: 12.2 (NativeHostClient), 06.2b (HostSession names), 01.7.
   - 06.6c (M) Channels + Policy + Timeline + Updates + SqueakMac views (33+24+15+4+1 lines / ~45 files): VoiceSettings, CloudLayer, AccountSignIn, ChannelModels, NotifySettings (the "conductor" `.replyable` alias), AppModel*.swift.
     after: 06.6b.
   - The "NativeStatus legacy" part alone is S once Conductor add-on emits new names.
4. Hidden deps. Phase 1: 12.2 (listed), 22.5/22.6 (AppModel, Ponds), 23.x (many views), 14/15 (cursors, images touch NativeHostClient). `NativeHostClient.swift` order is 12.2, 06.6, then 04.12 (PLAN.md:825). Precondition: the bundled
   daemon is always >= the app (spec open question mac-core.md:231 "Is the bundled daemon always newer or equal?"): confirm with `DaemonInstaller` before deleting; a user who runs a stale launchd daemon until restart sees blanks.
5. Behaviour-neutral. Not strictly: a Mac still talking to a stale daemon during an update changes from degrade to missing data; but with the app-embedded daemon replaced at launch it is neutral in practice. Tests carry the risk (fixtures with old shapes must be updated).
6. First failing test. `macos/Tests/SqueakMacCoreTests/DaemonTests.swift`: assert a Core Model that required a daemon field now fails decode when absent (or, for 06.6b, `NativeStatus` no longer exists: delete `NativeStatusTests` and add `needs_user_permission` -> treated as unknown/not awaiting).
7. Risks. A hard-failing decode drops a whole screen instead of one field: keep `lenient` for genuinely optional fields. Decide per file; do not bulk delete `decodeIfPresent`.

## 06.7 Remove QR and code pairing, `ROOM_READ_KINDS`

1. Pointers. `ROOM_READ_KINDS` is NOT in `src/remote`: it is `webapp/src/pond/room-format.ts:18`, exported and imported nowhere (`grep -rn ROOM_READ_KINDS` returns only the definition). Delete it (S, one line + test if any).
   QR/code pairing: daemon `src/remote/remote-bridge.ts:176 PendingPairing`, `:1160-1161 PAIRING_WINDOW_MS`, `:1247 pairingOpenUntil`, `:1549 pairingOpen` in status, `:1571-1600 startPairing()/pairingPayload()` (`squeak://pair?d=...`), `:1636-1676 answerPairing`,
   `:1759-1793` pairing reads in the poll loop, `:2120-2141` watch of the `pairing` channel, `:2482-2514 readPairing/answerPairing`, `:5388-5416` pending list shared with web account requests (six-digit `pairingCode(request.publicKey)`);
   `src/remote/remote-crypto.ts:109 pairingCode`; route `src/squeak/app.ts:898` (`case "pair": return remote.startPairing()`); relay kind list `cloud/catalyst-relay/functions/squeak_relay/kinds.json:3` (`"pairing"`) and
   handler comments `handler.js:37-72`; Mac: `ChannelModels.swift:173-203` (`pairingOpen`), `ChannelsModel.swift:1191` (demo), `CloudLayer.swift:20` (QR for a browser). Mac has NO caller of `/control/remote/pair` (grep: no hits in macos/Sources), so the Mac side is only the `pairingOpen` decode.
   Do not confuse with the voice Gateway "pairing code" (`macos/Sources/SqueakMacCore/Channels/GatewayPairing.swift`, `SqueakMac/VoiceSettingsView.swift:853-990`, `src/voice/addon-pairing.ts`): different feature, stays (it has its own legacy "Use a pairing code instead" path, VoiceSettingsView.swift:853,912, which belongs to 06.8/voice, not 06.7).
   Account-sign-in device approval (`account/link`, `link-ticket`, `device-request`, handler.js:37-46,602-668,994) is NOT QR pairing; it is the iPhone/web account flow which spec 02 says goes "when iPhone resumes". Leave.
   `caps`: spec 06 lists "caps" removed; PLAN assigns it to 02.x (PLAN.md:199 `caps flags`, `native-phone.ts`, `permissions.ts`), not to 06.7. `phoneCaps` has ~25 uses in `remote-bridge.ts` (e.g. `:1294,2442-2447,5722-5723,6035`). Removing caps would drop gating for old iPhones: that is a wire change. Treat as owned by 02.x; flag it.
   The `CLIQ_KEY` removal (2027-03-01; `src/cliq/setup.ts`, `src/cliq/handlers.ts`, relay `handler.js`/`index.js`, tests) and the `/token` forward are date-gated and have no slice (PLAN.md:313).
2. Counts. None claimed. `pairing` hits: remote-bridge.ts ~30 lines.
3. Size. S only if limited to dead daemon route + `ROOM_READ_KINDS` + `pairingOpen`. With the relay `pairing` kind and `squeak://pair` payload it is S/M. Keep S but the relay change must be deployed separately: split relay kind removal as 06.7b (deploy last, after phones on the QR flow are gone). Daemon side = 06.7a.
4. Hidden deps. Relay `handler.js` is edited by 02.8, 02.9, 03.3, 21.6, 13.3, 19.3, 19.11, 25.20, 26.2, 06.7, then 04.8/04.9 (PLAN.md:817); `kinds.json` by 03.1, 19.1, 26.2 (:817): 06.7b conflicts on kinds.json with 03.1 and 26.2. `remote-bridge.ts` is also edited by 06.1c. Owner caution: iPhone deferred, so iPhone users on 1.x lose pairing: only OK if the account sign-in is already the way (memory: "no pairing codes").
5. Behaviour-neutral. No: removes a user-reachable feature for old phones (QR pairing). Daemon-only dead-code removal of the unused `ROOM_READ_KINDS` is yes.
6. First failing test. `src/remote/remote-bridge.test.ts`: `expect(typeof (bridge as any).startPairing).toBe("undefined")` is weak; better `src/squeak/app` control test: `POST /control/remote {action:"pair"}` returns 404/`{ok:false}`; and `status()` no longer has `pairingOpen`. Webapp: `ROOM_READ_KINDS` import test fails to compile once removed.
7. Risks. Web "account requests" share the `pending` list and `pairingCode` display with QR pairing (remote-bridge.ts:5388-5416): removing the QR path must keep the six-digit code for web approvals.

## 06.8 Rename Home Assistant voice "addon" constants and `src/voice/addon-*` to "gateway"

1. Pointers. Files: `src/voice/addon-{claim,event-log,pairing,panel,update,version-check}.ts` + 6 `.test.ts`. Importers of those paths: `src/voice/gateway-main.ts:20,38-41`, `gateway.ts:19`, `gateway-status-protocol.ts:3`,
   `src/squeak/app.ts:110,118,121`, `src/remote/remote-bridge.ts` (comment `:999`), and `src/cloud/cloud.test.ts`; tests `claim-e2e`, `readback-stream`, `late-clips`, `new-chat-call`, `memo-inbox-stream`.
   Constants to rename in `addon-update.ts:56-84`: `LATE_CLIPS_ADDON`, `FOLLOW_UP_ADDON`, `VOICE_FIRST_ADDON`, `CALLBACK_ADDON`, `HOLD_ADDON`, `ANSWER_STREAM_ADDON`, `NEW_CHAT_ADDON`, `READBACK_STREAM_ADDON`, `VOICE_MENU_ADDON`
   (values are HA add-on versions "0.11.0".."0.20.0", keep) and `addonSupports` `:87`. Other names: `AddonUpdater`, `AddonVersionCheck`/`AddonVersionCheckOptions` (addon-version-check.ts:12-26), `ADDON_OPTIONS`/`ADDON_CONFIG`/`envFromAddonOptions`/`addonVersion`
   (`gateway-main.ts:51-103,367-383`), `OLD_ADDON_CLIPS_BUDGET_MS` (`natural-voice.ts:63`), `OLD_ADDON` (`relay-line.ts:49,225,255`; user-visible copy "The Home Assistant add-on is too old to do that: update it."),
   `watchAddonMove`/`sealAddonMove`/`readAddonMove` (`src/cloud/move.ts:42-85`, also used from gateway-main.ts:7,647).
2. Counts. `addon` (case-insens.) in src/voice: 22 files; non-test hits: addon-update 18, gateway-main 15, addon-version-check 4, relay-line 3, gateway 2, plus singletons. Mac Swift: voice add-on UI strings only in `GatewayPairing.swift`/`VoiceSettingsView` (user copy "Home Assistant add-on" is correct HA wording, keep).
3. Size. S confirmed, about 14 files of rename (6 moves + importers). It stays at the file limit; do it as one mechanical PR. Do NOT rename: the HA add-on directory `homeassistant/squeak-voice` (HA calls it an add-on), Supervisor URLs `/addons/self/...` (`addon-update.ts:18-26`), HA wire/docs wording "Home Assistant add-on", `docs/voice.md`, `scripts/build-voice-addon.sh` (rename script optional; it is referenced by docs/voice.md and the add-on build).
4. Hidden deps. None listed; real: voice wire-level `hold`/`new chat` version gating strings in tests are version numbers, unaffected. File overlap: `src/squeak/app.ts` imports (also touched by 06.1b); `gateway-main.ts` (also edited by 06 neighbours 07.x voice? none found).
5. Behaviour-neutral. Yes: pure renames, one user-visible string `OLD_ADDON` stays identical.
6. First failing test. New `src/voice/naming.test.ts` (or extend `addons-guard.test.ts`): `walk(src/voice)` and expect no filename matching `^addon-` and no export named `/ADDON$|^Addon[A-Z]/`; first assertion fails before the move.
7. Risks. Git history/blame churn; the `.context/addon-update-contract.md` referenced from `addon-update.ts:2` is out of tree; update the comment.

## 06.9 Delete one-shot migrations, `session_ducks`, `SQUEAK_CLEAN_START`, `repair`; decide `api-wait.ts`

1. Pointers and release ledger (git log -S then `git tag --contains`; Mac tag = first `v2.*` tag containing the commit; "Mac 2.35.8" is the latest, db5f042a is after v2.35.8).
   `host_migrations` table: `src/native/store.ts:243`; helpers `:1585-1589` (`recordMigration`, check). Named migrations:
   - `duck-names-no-digits` (`store.ts:1593-1600`, `repairNumberedDuckNames`; called from `src/native/room.ts:366`): introduced 2026-11-25 f5a4e0ea, first in Mac v2.34.7.
   - `duck-names-are-masks` (`store.ts:2035-2073`, `releaseDuckNames`): 44d99fbd 2026-11-25, v2.34.6.
   - `archived-to-off-duty` (`store.ts:2109-2133`): 1a94ab6f 2026-11-25 (#91), v2.34.5.
   - `hide-move-notes` (`store.ts:2139-2169`, `repairHousekeepingNotes`, called `src/native/host.ts:516`): aaf42167 2026-11-25, v2.34.7.
   - `ducks-to-pond` (`src/native/stream-migration.ts:7,17-97`, `moveDucksToPond`; called `src/native/host.ts:34,522`): 5fe6e2d0 2026-11-25, v2.34.6.
   `session_ducks`: table created `store.ts:175` and `:1846-1869`; read in `duckForSession` `:2253-2263` and `legacyDuckSessionIds` `:2291-2293`, `migrateDucks` `src/native/room.ts:372-379`; `migrateLegacyStateColumn("session_ducks")`
   `:1869,1878`. Introduced 2026-11-17 42ef1fb0; first Mac tag v2.30.0 (that is when `session_ducks` rows could exist; Ducks-to-pond replaced it in v2.34.x). Tests: `src/native/store.test.ts`, `ducks-pond.test.ts`, `duck-state-migration.test.ts`.
   Legacy status rewrite (`store.ts:128-135`, `needs_user_permission` ...): not named in the spec but is a one-shot too; it is the daemon half of 06.6's NativeStatus removal; schedule with 06.6b.
   `SQUEAK_CLEAN_START`: `src/flotilla/index.ts:37-41,321-324` (`cleanStartRequested`, `service.startClean()` at `src/flotilla/service.ts:5113`); docs `docs/flags.md:40`, `docs/cloud-layer.md:206,214`; relay handler gate (answers 403 unless the relay runs with the env, `handler.js`,
   `clean.js`: file `cloud/catalyst-relay/functions/squeak_relay/clean-start.js`) and test `src/flotilla/clean-start.test.ts` (PLAN names it). Introduced 2026-11-26 2e540a82, first Mac v2.35.0. It is an env-only dev switch: git cannot prove the owner ever ran it.
   `repair`: `src/flotilla/repair.ts` (193), `repair-cli.ts` (55; `squeak ponds-repair-plan` in `src/squeak/cli.ts:230-233`), `service.repairPonds` `service.ts:964`, boot call `src/flotilla/index.ts:326-336`, fixture `src/flotilla/fixtures/owner-shape.ts`,
   tests `repair.test.ts` (208 lines). It runs on EVERY start (idempotent), not guarded by `host_migrations`; planRepair introduced 2026-11-13, first Mac v2.24.0 (ios-v1.25.2 is the earliest tag of any kind).
   `api-wait.ts`: `src/native/api-wait.ts` (324; tests `api-wait.test.ts`, `api-wait-host.test.ts`). It is not a migration: it drives the live "waiting/retrying" phase (`ApiWaitTracker`, `squeak_phase` events) used by `claude-runner.ts:10,235,454-455` and `host.ts:65`,
   and `project-settings.ts:13` imports `DEFAULT_AUTO_COMPACT_TOKENS` from it. The Mac renders it (`NativeChatLogic.swift` reads `squeak_phase`). Introduced 449f7909 2026-11-14. Trigger rate: there is no counter; `api-wait.ts` has no logger calls.
   Logs exist at `~/Library/Logs/squeak/{squeak,squeak-host,duck}.log` (squeak-host.log is the session host): a trigger rate needs a one-off `grep -c "squeak_phase\|api_retry"`, which this survey did not run (read-only, logs are the owner's data). Recommend: KEEP (a UI contract, not residue); only move `DEFAULT_AUTO_COMPACT_TOKENS` out of it to `project-settings.ts`/`context-usage.ts`.
2. Counts. 5 named host migrations + 1 SQL status migration + `session_ducks` + `SQUEAK_CLEAN_START` + repair (5 src files, 2 tests).
3. Size. M as stated is right for ONE migration family at a time, but the whole list is L and each family changes `native.db` startup: split:
   - 06.9a (S) `ducks-to-pond`, `duck-names-no-digits`, `duck-names-are-masks`, `archived-to-off-duty`, `hide-move-notes`: delete code and their tests; keep the `host_migrations` table (other slices add migrations).
     after: a Mac release > v2.34.7 has shipped to everyone (2.35.x have shipped: eligible now), but verify "one release after" = the release that ran them: v2.34.7 + 1 = 2.34.8; today v2.35.8 > 2.34.8, eligible.
   - 06.9b (S) `session_ducks` table/reads (`duckForSession` old-row read, `legacyDuckSessionIds`, `migrateDucks` loop, `migrateLegacyStateColumn("session_ducks")`) after 06.9a ran in a Mac release (the 1.31/v2.30.0 data is migrated).
   - 06.9c (S) `SQUEAK_CLEAN_START` + `startClean` + `clean-start.test.ts` + relay `clean-start.js`/env gate + docs lines. The relay part is deployed separately; split relay part off.
   - 06.9d (S) repair: `repair.ts`, `repair-cli.ts`, `ponds-repair-plan` CLI command, `service.repairPonds`, fixture, tests; first make it run-once or just delete (it is idempotent, so a Mac that never ran it simply keeps old `ponds.json` records).
4. Hidden deps. 06.9 touches `native.db` and other migration slices queue on it (08.1, 11.2, 10.1, 17.1, 19.1, 21.6, 21.8, 25.1, 26.1, PLAN.md:850): delete in 06.9a/b BEFORE new migrations land so the `store.ts` migration list is quiet, and each needs its own backup per PLAN note. `store.ts` overlap with all of those; `service.ts` overlap for 06.9d (22.3, 02.2, 06.5 ...). Phase 1: 07.8 (agent-tools), none direct.
5. Behaviour-neutral. Yes only for a Mac that already ran the migration. A Mac that skipped from < 2.34.5 straight to a post-removal build would keep unmigrated rows (visible duck names with digits, Archived chats not turned off-duty). Sparkle auto-update makes this rare but the owner can verify the Mac fleet minimum version first.
6. First failing test. `src/native/store.test.ts`: assert `host_migrations` rows for the removed names are no longer written (`new NativeStore(...)` then `SELECT name FROM host_migrations` does not contain `duck-names-no-digits`), and that opening a DB that still has `session_ducks` data does not throw (table left in place, simply unread).
   For repair: `src/flotilla/repair.test.ts` deleted; add `index.test.ts` asserting `createFlotilla` boots with an owner-shape ponds.json without calling repair (no "pond repair" log).
7. Risks. Silent data shape drift on late upgraders; deleting `session_ducks` DDL is fine but dropping the table is not (leave it). `api-wait.ts` must not be deleted by mistake as "migration".

## Cross-cutting

File overlap (other slices that edit the same files)

| file | edited by |
| --- | --- |
| src/fleet/{types,merge,runtime,reply-router,fleet-monitor}.ts | 06.1a, 06.3b/c (fleet-monitor, merge types), 01.3, 02.3, 07.5, 22.x chat-starter |
| src/remote/remote-bridge.ts | 06.1c, 06.7a, many 02.x/03.x |
| src/squeak/app.ts | 06.1b, 06.3b (lastAgentMessage import), 06.7a (route), 06.8 (imports), phase 1 22.x |
| macos Core HostSession/DaemonAdapter/DaemonModels | 06.2b, 06.4a, 06.6b, 01.7 |
| NewPages.swift, AppModel.swift, MainPlace.swift | 06.4a/b, 22.5, 22.6 |
| NativeHostClient.swift | 12.2, 06.6b, 04.12 |
| src/flotilla/service.ts | 06.5a, 06.9d, 22.3, 02.2, 13.2, 13.6, 21.6, 25.17, 25.18, 05.9-05.11 |
| src/native/store.ts | 06.9a/b, 08.1, 11.2, 10.1, 17.1, 19.1, 21.6, 21.8, 25.1, 26.1 |
| relay handler.js, kinds.json | 06.7b, 06.9c, 02.8, 02.9, 03.1, 03.3, 26.2 ... |
| src/voice/*.ts, src/cloud/move.ts | 06.8 only (clear) |
| addons-guard.test.ts, addons/conductor/{registry,index,import-conductor,mirror}.ts | 06.3a only |

Proposed split summary (and ids)

- 06.1 -> 06.1a/b/c (M, M, S/M). 06.2 -> 06.2a folded into 06.1b + 06.2b (L Mac Core, alone).
- 06.3 -> 06.3a (S/M), 06.3b (M), 06.3c (M). 06.4 -> 06.4a (M), 06.4b (M). 06.5 -> 06.5a (S), 06.5b (S, optional).
- 06.6 -> 06.6a, 06.6b, 06.6c (three M). 06.7 -> 06.7a (S, daemon+webapp+Mac), 06.7b (S, relay, deployed last).
- 06.8 stays S. 06.9 -> 06.9a, 06.9b, 06.9c, 06.9d (four S).

Proposed order (land earliest first; each "alone" item holds the tree, merge first, rebase everyone)

1. Anytime, behaviour-neutral, no phase-1 overlap: 06.8, 06.3a, 06.9a, 06.9c (daemon side), ROOM_READ_KINDS part of 06.7a. Run 06.9a early so the `store.ts` migration list is quiet before 08.1/11.2/10.1.
2. After 01.3/02.3/07.5: 06.1a alone, then 06.1b, 06.1c in parallel; 06.3b/c after 06.1a.
3. 06.5a right after 02.2 and before 13.2/13.6 (service.ts). 06.9b after 06.9a shipped in a Mac release; 06.9d after 06.5a (service.ts).
4. After 01.7 and before the 04.12 and big Mac UI branches: 06.2b alone, then 06.6a/b/c, then 06.4a, 06.4b last of the Mac renames (also after 22.5/22.6 and 23.x land).
5. 06.7a only when the owner confirms no iPhone user still pairs by QR; 06.7b (relay) last and deployed together with the next relay release.
6. `caps` removal (spec 06 line) and `CLIQ_KEY`/`/token` forward have no 06 slice: `caps` belongs to 02.x (PLAN.md:199); date-gated items need a dated ticket.

Open questions for the owner

- 06.5: does "Firebase leaves cloud code" exclude the phone channel and Cliq RTDB provider in `src/cloud/location.ts`? Assumed yes.
- 06.6: is the app-embedded daemon always >= the app? (mac-core.md:231). Confirm via `DaemonInstaller` before the sweep.
- 06.3: terminal/Cowork/liveness go to `addons/claude-external` and `codex-external`, not `addons/conductor`: confirm and fix spec 06 wording.
- 06.9: `SQUEAK_CLEAN_START` cannot be proven run by git; is it fine to delete? And `api-wait.ts`: keep.
