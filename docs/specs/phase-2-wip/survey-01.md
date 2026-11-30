# Survey 01: chat status (slices 01.1 to 01.11)

Read at origin/master db5f042a. Spec `docs/specs/01-chat-status.md`; PLAN.md lines 160-189, collisions 796-830.

## Big finding (applies to every slice)

Spec/PLAN describe the daemon as having "about five places" and no shared rule. Reality: a partial single rule ALREADY EXISTS
in `src/fleet/`, so 01.1 is "promote and extend", not "invent":

- `src/fleet/needs-you.ts`: `NeedsYouReason` = approval|question|looping|stalled|failed (NO `plan`), `needsYouReason(input, nowMs)` (l.35),
  `failureCounts` (l.54), `FAILED_COUNTS_FOR_MS` 24 h (l.19). Already handles errorSeenAt + 24 h + looping + `stalled` input flag.
- `src/fleet/status-rollup.ts`: `rollupStatus(sessions, nowMs)` -> `{activity, working, needsYou}`; used by `src/fleet/pond-status.ts:14`
  (`/state.pondStatus`, wired at `src/fleet/runtime.ts:377`) and `src/remote/remote-bridge.ts:2341,2355` (phone).
- `src/fleet/types.ts:54` `needsYou()` (old boolean, no failed/stalled) still used by `radar.ts:41,237,238`, `duck-mood.ts:41`,
  `remote-bridge.ts:2290,5767`.
- `src/native/types.ts:128` `SessionRow.needsYou?: { reason, text? }` already on native rows (set `host.ts:772-777`).
- `src/native/room.ts:1190` calls `needsYouReason` for DuckView (`needsYou`, `needsYouReason` fields l.165,1215-1216).
- Mac Swift already decodes `needsYou` text (`HostSession.swift:94`), and `RoomRoster.swift:27` lists the same five reasons.

Pointer corrections to the spec: `native/host.ts:251` = `BUSY` set (NEEDS at :250) OK; `placement.ts:586` BUSY OK (used :464 only);
`workspaces.ts:71` `BUSY_STATUSES` OK (used :613); `server.ts:588` is the `"working"/"needs"/"other"` state mapping in
`buildDirectoryNow` (l.568-576 region; real lines ~567-576, spec says 588, drifted ~15 lines); `fleet/attention.ts` has `STALLED_AFTER_MS`
(l.61: 10 min model / 5 min api), `isStalled` (l.68), `classifyAttentions` (l.99, its `errored` kind ignores the 24 h window:
`if (!session.errorSeenAt)` l.~125), `PUSH_KINDS` (l.36) already includes stalled/looping/finished_unreviewed, NOT failed.
Spec says Mac "has no stalled": true for NeedsYouReason enum, but `StuckCard` (`ChatExtrasViews.swift:88`) and `NotifySettingsView.swift:21` exist.
Web `needsYouOf` is `webapp/src/pond/derive.ts:40` (questions only, from `duck.state==="waiting"`, `waitingFor`, open-question events).
`DirSession.state` in `buildDirectoryNow` uses 3 values (working/needs/other) via `flotilla/directory.ts:233` `buildDirectory`.
No `src/channels/` dir exists: Telegram = `src/telegram/`, Cliq = `src/cliq/`, push decisions are in `src/squeak/app.ts:1186,1192`
(`shouldPushRoomMomentTo`) and the fleet monitor `src/fleet/fleet-monitor.ts:521` (`classifyAttentions`) + `shouldPush`.
`src/shared/` has no `chat-status.ts`; it has box/encoding/member-box/pond-policy/shapes only.

## 01.1 ChatStatus classify + rollup

1. Pointers: new `src/shared/chat-status.ts` + `chat-status.test.ts`. Inputs it must absorb: `fleet/needs-you.ts` (move or re-export; keep
   `src/fleet/needs-you.ts` as thin re-export so 13 test files keep compiling: needs-you, status-rollup, pond-counts, attention,
   native-phone, remote-bridge, host, room, room-roster, room-voice, directory, states, dismiss-error-route). `src/shared` may not import
   `fleet/types.ts` types that pull Node; define the row input type locally (state strings: `working|stopping|awaiting_approval|awaiting_plan|awaiting_answer|error|idle`
   native, FleetState fleet). `toFleetState` lives in `src/native` (imported at room.ts/host.ts) and maps native status to fleet state: classify must
   take a native status string too, else every caller maps first (decide once: `classify` takes `status` + `lastTurnEndedAt`, not FleetState).
   `plan` is a NEW reason: today `awaiting_plan` maps to `awaiting_input` -> `question` (`room.ts` threadState; `needs-you.ts:37`).
2. Counts: n/a. Existing BUSY/NEEDS copies: `grep -n "\"awaiting_plan\"" src` shows 3 duplicate busy sets (host.ts:250-251, placement.ts:586, workspaces.ts:71), plus server.ts mapping.
3. Size: M is right if scoped to pure module + tables, no caller edits. Risk of L if it must also absorb `isStalled` (needs `FleetSession` fields).
   Decide: stalled enters via ctx (`stalled: boolean`), as today's `NeedsYouInput.stalled`. Keep M.
4. Hidden deps: none on phase 1. Overlap: none (new file). 01.10 later edits the same file (stall clock in ctx) so keep `ctx.stalled` a plain flag now.
   Spec's `notify?` and `recent` outputs: `recent` needs `now`+`lastActivityAt` (24 h); `notify` needs previous status: classify is stateless so
   `notify` cannot be computed by it alone. Recommend `notify` NOT in classify; 01.5 gets a `transition(prev, next)` helper in the same file. Flag to planner.
5. Behaviour-neutral: yes (pure addition).
6. First failing test: `src/shared/chat-status.test.ts`, table row `{status:"awaiting_plan"} -> needsYou.reason === "plan"`; second: `rollup([plan, working])` word precedence needs-you > working > error > idle (copy `status-rollup.test.ts` cases).
7. Risks: adding `plan` to the reason union breaks the Swift/phone decoders if sent early (01.4 must gate; phone wire keeps old fields, so map `plan`->`question` for phone). `src/shared` must stay Node-free: `Date.parse` ok.

## 01.2 Daemon callers switch (host rows, placement, workspaces, Room, server). Stated L.

1. Pointers (real): `host.ts:250-251` NEEDS/BUSY, used ~35 places (grep `BUSY.has` = 30+ in host.ts; lines 370,527,758,766,769,771,789,828,866,870,936,951,970,983,1043,1091,1223-1224,1247,1255,1330,1414,1421,1624,1732,1773,1864,1912,1915,1921,2102);
   `host.ts:745-780` `withBackground` is the row projection (needsYou + busy set there at 771-777); `host.ts:786` `reconcile` uses NEEDS.
   `placement.ts:464` only use of its BUSY; `workspaces.ts:613` only use of BUSY_STATUSES (plus `store.busySessionsOfProject` for server.ts:~597 `refuseWhileBusy`).
   `room.ts`: `threadState` l.1514, `activityOf` l.1236, `duckView` l.1180-1230 (calls needsYouReason l.1190), `threadOf` l.1288-1290, uses at l.1101,1129.
   `server.ts` ~567-576 directory state mapping and l.589 `ducks:` callback (`d.activity === "working"`).
2. Counts: `grep -c "BUSY.has\|NEEDS.has" src/native/host.ts` ~37. Most are control-flow guards ("is a turn running"), NOT user-facing status: must stay a BUSY predicate (`isBusyStatus`) exported from chat-status, not replaced by classify.
3. Size: too big as one. Mixes four jobs. Split:
   - 01.2a `isBusyStatus`/`isWaitingStatus` exported from `src/shared/chat-status.ts`; replace the 4 duplicate sets (host.ts, placement.ts, workspaces.ts, server.ts mapping + `flotilla/directory.ts` states). Mechanical, S. after: 01.1. Files: host.ts, placement.ts, workspaces.ts, server.ts.
   - 01.2b Host row projection (`withBackground` l.771-777) calls `classify` (adds helpers/asks/looping/stalled ctx; sends `status` object additively beside `needsYou`/`busy`). M. after: 01.2a. Files: host.ts (+ host.test.ts).
   - 01.2c Room: `threadState`/`activityOf`/`duckView` use classify (DuckActivity `needsYou`, `plan` reason, error visibility). M. after: 01.2b. Files: room.ts (+ room.test.ts, room-roster.test.ts, room-voice.test.ts). room.ts is a single-lane file in PLAN collisions: keep it alone.
4. Hidden deps: 22.4 (also in room.ts), 22.6 (server.ts), 12.1 (host.ts/server.ts), 07.8 (room.ts agent-tools): PLAN already orders them; 01.2 is first in the room.ts lane, so 01.2c must merge before 22.4 starts, but 22.4 is phase 1 (being built now): ORDER CONFLICT: phase 1 22.4 will land before phase-2 01.2c. PLAN lists 01.2 first in lane; reality is phase 1 first. Rebase 01.2c after 22.4 merges. Overlap with 05.4 (host.ts row projection moves out) and 21.2/21.8.
5. Behaviour-neutral: 01.2a yes. 01.2b yes if `status` is additive and old fields unchanged. 01.2c NO: `plan` and failure-seen visibility change Duck badges (activity "error" vs "idle"); gate by tests, ship at release.
6. First failing test: 01.2a `src/native/host.test.ts`: row with `awaiting_plan` has `needsYou.reason === "plan"` is for 01.2b. For 01.2a: a source-scan unit `chat-status.test.ts` "no `new Set(\"working\", \"stopping\"` literal in src/native/*.ts". 01.2c: `room.test.ts` Duck on `awaiting_plan` -> `needsYouReason: "plan"`.
7. Risks: BUSY guard semantics vs "status" semantics confused; `stopping` counts busy but isn't "working" to the user (check spec table).

## 01.3 Fleet + channel consumers

1. Pointers: `fleet/types.ts:54` `needsYou()` (replace body to delegate; or delete); `fleet/needs-you.ts` (becomes re-export); `fleet/attention.ts:99` `classifyAttentions` (`errored` case must use `failureCounts`, `stalled` uses new rule), `attention.ts:36` PUSH_KINDS (add nothing: spec says Telegram stays questions+approvals ONLY, but PUSH_KINDS today includes stalled, looping, finished_unreviewed: this is a real spec/code conflict, ask owner or narrow PUSH_KINDS to `blocked_approval, blocked_question, asked_question`; changes what Telegram/Cliq users get = NOT neutral).
   `fleet/native-phone.ts`: contains NO needs-you logic (grep empty); PLAN's file is wrong. Phone flags come from `remote-bridge.ts:2290` (`needsYou: needsYou(s)`), `5767` working count, `2341/2355` rollups, `6040-6044` stalled/looping. Telegram: no needsYou code in `src/telegram/*`; it consumes `AttentionItem`s from fleet-monitor (`fleet-monitor.ts:521`) and `app.ts:1186/1192` Room moments. Cliq: `src/cliq/channel.ts:115` comment, no status rule. Consumers to switch: `radar.ts:41,237,238`, `duck-mood.ts:41`, `remote-bridge.ts:2290,5767`, `voice/chat-brief.ts:78,215` (`isStalled`), `squeak/app.ts:1100` (`isLooping`).
2. Counts: `grep -rn "needsYou(" src --include=*.ts | grep -v test` = 6 callers (radar 3, duck-mood 1, remote-bridge 2).
3. Size: M okay but touches remote-bridge.ts (6k+ lines, phone wire: Swift/Node byte-for-byte rule applies if the `needsYou` bool starts counting failures: phone fixtures `src/remote/fixtures/*.json` + `ios/SqueakCore` suites must be regenerated). Split: 01.3a fleet (types.ts/attention.ts/radar/duck-mood/voice, tests) S-M; 01.3b remote-bridge + phone fixtures M, after 01.3a. iOS deferred (memory), but wire shapes must still pass `swift test` if fixtures change.
4. Hidden deps: 07.* / 03.1 shapes not blocking. Overlap: `fleet/attention.ts` also edited by 01.10 (stall) and 08.x? Order 01.3 -> 01.10. `remote-bridge.ts` heavily shared with 04.x.
5. Behaviour-neutral: NO. Failures start counting on phone flag and radar; Telegram pushes may change. Hold behind the release, or ship dark with no caller change until 01.4.
6. First failing test: `src/fleet/attention.test.ts`: `classifyAttentions({state:"error", updatedAt: 25h old})` has no `errored`; second `radar` glyph for an unseen error = needs-you glyph.
7. Risks: widening the phone `needsYou` boolean changes iPhone badge counts (iOS deferred, acceptable); PUSH_KINDS conflict above.

## 01.4 /state and /native/sessions carry status + rollups + 24 h `recent`

1. Pointers: `/state` built in `src/fleet/hook-ingress.ts:454` `serveState` -> `runtime.ts` (session row fields ~l.200-300: `stalled` l.260, `looping` l.264; `pondStatus` l.377 already a rollup per pond). So Pond rollup EXISTS; missing: per-Stream and per-Duck rollup on `/state` (`remote-bridge.ts:2341` computes a stream rollup for phone only), `recent` flag. `/native/sessions` rows = `host.ts:withBackground` output (has `needsYou`, `busy`, `helpersWorking`). Dir state: `server.ts` `buildDirectoryNow`.
   PLAN lists `hook-ingress.ts` but real edits are `fleet/runtime.ts` (state projection) and `fleet/pond-status.ts`; hook-ingress only serves it. Add `src/fleet/runtime.ts` to files.
2. Counts: Mac consumers of `pondStatus`: `StatusRollup.of(activity:working:needsYou:)` in Core.
3. Size: M ok. One daemon-only slice. Add `recent` as boolean computed from `lastActivityAt` (24 h) on both routes.
4. Hidden deps: 03.1 (shared wire shapes) will want the same fields: coordinate `src/shared/shapes.ts` (not in files list). Overlaps server.ts, host.ts, hook-ingress.ts (lanes in PLAN). Needs Swift fixtures regen? Additive optional fields only: Mac decoders ignore unknown keys (check `HostSession` Codable: custom `init(from:)` tolerant).
5. Behaviour-neutral: yes (additive fields) PROVIDED the old `needsYou`/`busy`/`pondStatus` stay and no existing field changes meaning.
6. First failing test: `src/native/server.test.ts` or `host.test.ts`: `GET /native/sessions` row has `status.working === true` while only a Duckling runs; and `/state` row with unseen error 25 h old has `recent === false`.
7. Risks: payload size (rollup per Stream/Duck on every poll; `/state` is polled hot: measure); the 24 h flag must use daemon clock only.

## 01.5 Daemon decides notifications

1. Pointers: today the Mac detects: `macos/.../Policy/NotificationPolicy.swift:62` `detect(previous:current:at:)` called from `Broker/Broker.swift:357`; `NotificationContext.swift` (419 lines: reply/quick-reply context, `recentWindow` 120 s at l.122) and `NotificationText.swift` stay. Daemon side: no notice stream exists for native chats. Fleet side `fleet-monitor.ts:521` `classifyAttentions` + `shouldPush` already produce push items for Telegram/phone (attention items, `/state.attention`). PLAN's "`host.ts`, fleet notify path" is vague: a NEW notice channel is needed (e.g. `notices[]` on `/state` with id, kind, title, body, `sessionKey`, `at`), plus the "none when open on the Mac" rule which requires the Mac to tell the daemon what it has open (a new Mac -> daemon signal: nothing exists; search `grep -rn "openChat\|focused" src` negative). That is a protocol design, bigger than M.
2. Counts: 1 Swift detector; `NotificationEvent` kinds: see `NotificationPolicy.swift:38` `eventId`.
3. Size: M understated; borderline L because of "open on Mac" signal + dedup ids stable across daemon restart. Split: 01.5a daemon emits notice (transition detector `transition(prev,next)` in chat-status + notices list on `/state`, pure, S-M); 01.5b "chat open on this Mac" presence route + suppression (Mac POST + daemon filter, S-M). after: 01.5a.
4. Hidden deps: 19.11 (collab notice filters) later; 13.x Ask the Owner notices; notify-settings (`src/fleet/notify-settings.ts`, `NotifySettingsView.swift:21` `stalled` toggle) must be honoured by the daemon: settings already live in daemon (`notifySettings` in app.ts:1186) good. Overlaps host.ts lane (01.2,01.4,01.5,01.10).
5. Behaviour-neutral: 01.5a yes if notices are emitted but nothing consumes them (Mac still detects). 01.5b yes alone. Switch happens in 01.8 (not neutral).
6. First failing test: `src/native/host.test.ts` or new `src/shared/chat-status.test.ts`: `transition({working}, {awaiting_approval})` -> one notice `{kind:"blocked"}`; same state twice -> none.
7. Risks: duplicate notices (daemon + old Mac detector) between 01.5 and 01.8 releases; must ship 01.5 + 01.8 in one Mac+daemon release (daemon fixes need a Mac release, memory).

## 01.6 Mac Core decodes ChatStatus; delete reasons/rollups/ordering. Stated L.

1. Pointers (real, in `macos/Sources/SqueakMacCore/`): `Policy/NeedsYou.swift` (95 lines; `NeedsYou.reason` l.30, `failureCounts` l.42, `PondNeedsYou.items` l.73), `Policy/StatusRollup.swift` (68; `StatusRollup.of(marks:)` l.17, `.of(activity:...)` l.29, `PondRowMark.of` l.60), `Policy/StreamGlyphState.swift` (65; `.of` l.11/21/26), `Policy/ChatMarks.swift` (147; `ChatMark.of` l.54, `waitingKind` l.66, `top`/`combine`), `Policy/SessionOrdering.swift` (45; `order` l.28 takes `pinned`), `Policy/ClaudeActivity.swift` (130; `resolve` l.42, `DucklingSurface.make` l.112 stays? it draws ducklings), `Adapters/HostStatusMerge.swift` (15; `next` l.11, tests `HostStatusMergeTests`). Also `Policy/SessionGrouping.swift:14` `recentWindow` (kept for lists until daemon `recent` flag) and `SidebarSections.swift:216` (second 24 h constant).
   Existing tests to flip/delete: `Tests/SqueakMacCoreTests/NeedsYouTests.swift`, `LoopingNeedsYouTests.swift`, `StreamGlyphTests.swift`, `HostStatusMergeTests.swift`. New `Fixtures/native/status-*.json` produced by daemon tests (mirror `scripts/make-pond-fixtures.ts` approach).
   `OptimisticWork.swift` (170) is the overlay to KEEP.
2. Counts: callers of the to-be-deleted API: `grep -rnE "NeedsYou\.|ChatMark\.of|StatusRollup\.of|StreamGlyphState\.of|ClaudeActivity|SessionOrdering|HostStatusMerge|NotificationPolicy" macos/Sources/SqueakMac*` = 22 hits in 5 files (AppModel.swift, AppModel+NeedsYou.swift, Broker.swift, etc.); so 01.6 forces edits in AppModel.swift (2744 lines) and call sites: it is Core + app glue, not Core-only.
3. Size: too big/risky for one agent. Split:
   - 01.6a Core model: `ChatStatus` struct + Codable decode in `HostSession` + fixture tests; additive, nothing deleted. S-M. after: 01.4.
   - 01.6b Switch call sites in Core + AppModel to read `status`; delete `NeedsYou.reason`, `StatusRollup.of(marks)`, `StreamGlyphState.of`, `HostStatusMerge`, `SessionOrdering` pin param; flip the 4 test files. L (AppModel.swift touched, lane with 01.7/01.8). after: 01.6a. Keep `ChatMark` (the visual mark kind) but derive from `status`.
   - `ClaudeActivity` deletion: depends on the daemon already sending helpers-aware `working` (`helpersWorking`, `ducklings`); keep `DucklingSurface` (UI), delete only `resolve/apply`. Do inside 01.6b only after confirming 01.2b `status.working` covers the duckling-only rule (daemon twin: `fleet/ducklings.ts:DucklingOnlyTracker`, fixtures `native/duckling-only-*`).
4. Hidden deps: 23.6/23.8 (Duckling rows, `Policy/*` Duckling progress, `DockDucklings.swift`) touch `ClaudeActivity.swift`/`DucklingSurface`: ClaudeActivity.swift is shared; 22.x `NewDuckSlash`, `NativeChatLogic`. Phase 1 changes `SessionDetailView` and `AppModel`: rebase conflicts guaranteed.
5. Behaviour-neutral: 01.6a yes. 01.6b NO (Mac visual status source changes; `plan` vs `answer` marks).
6. First failing test: new `Tests/SqueakMacCoreTests/ChatStatusDecodeTests.swift`: decode `Fixtures/native/status-awaiting-plan.json` -> `status.needsYou?.reason == .plan`.
7. Risks: Mac "optimistic overlay" regressions (Send shows working: `OptimisticWork`); fixtures must come from daemon tests so the two never drift.

## 01.7 Views read status; sweep ~91 raw checks in 27 files; Pin removed; source-scan test. Stated L.

1. Pointers: views in `macos/Sources/SqueakMac/` (root + `Ponds/`, `Room/`, `WorkPane/`). Pin to top: `SessionOrdering.pinned` (Core), `WorkspaceNavigation.pinnedFirst` (`WorkspaceNavigation.swift:60`, pins of WORKSPACES), `ShortcutRegistry.swift:114` `.pinRow` "Pin or unpin the focused stream" (KeyChord P): these are STREAM pins, not chat pins; spec says "Pin to top is dropped": confirm scope with owner (chats `pinned` in SessionOrdering vs stream pins in sidebar). No chat-pin UI found in `SqueakMac/` (grep -i pin finds none outside tabs/PinControl=voice).
2. Counts (greps over `macos/Sources/SqueakMac`, excluding `DemoData`, `*Capture*`): NOT reproducible as 91/27.
   - `grep -rnE '\.state *(==|!=)|(==|!=) *\.(working|blocked|finished|idle|error)\b|case \.(working|blocked|finished|idle|error)\b|\.role *(==|!=)|\.looping|\.stalled|\.backgroundOnly|\.conductorWaiting|\.helpersWorking|\.waitingKind|ChatMark\.of|NeedsYou\.'` = 180 lines in 58 files, but ~60 are message `.role ==` (not status), setup/voice/updater enums (`SetupSteps` 11, `VoiceSettingsView` 8, `System` 7, `Account*`, `Uninstall`, `Updater`).
   - Excluding `.role` and `queued|sending|failed` message states: 156 lines in 55 files, still includes the non-session enums above.
   - Estimated true session-state sweep: ~85-100 lines in ~25-30 files. The "~91 / 27" claim is plausible; the exact number depends on regex. Biggest: `AppModel.swift` 22 (+ `AppModel+NeedsYou` 4, `+Native` 2), `SessionDetailView.swift` 15 (incl. 8 `liveState == .working`), `WorkbenchSidebar` 8, `Ponds/PondHome` 5, `Room/RoomTaskViews` 5, `ChatHistoryPopover` 5, `QuickComposer` 5, `PopupHome` 5, `PopupSession` 4.
   - Helper funcs they route through: `SessionGrouping.kind(of:)` (AppModel 1026,1043,1070), `effectiveState` (AppModel 1544,2049), `liveState`: 25 uses.
3. Size: too big for one agent (~30 files, includes AppModel + SessionDetailView). PLAN says "run alone, hold the tree". Split by folder:
   - 01.7a `AppModel.swift` + `AppModel+NeedsYou.swift` + `AppModel+Native.swift` + `AppModel+Home/Ducks`: state logic in the model (attention count l.1226, blocked filters 1149/1186, finished/error window 2252, `effectiveState`). L-ish, M-L. after: 01.6b. Biggest conflict file (lane 22.5, 01.8, 13.4 ...).
   - 01.7b Sidebar and navigation: `WorkbenchSidebar`, `WorkbenchCentre`, `WorkbenchInspectorTabs`, `ConversationSidebar`, `WorkspaceViews`, `HomePage`, `CommandPaletteView`, `StreamStateMark`, `MenuBarIcon`; Pin removal + `ShortcutRegistry` .pinRow. M. after: 01.6b.
   - 01.7c Popup/quick surfaces: `PopupHome`, `PopupSession`, `PopupScaffold`, `QuickComposer`, `QuickContext`, `ChatHistoryPopover`, `HistoryViews`, `ThreadPanel`. M. after: 01.6b.
   - 01.7d Ponds + Room + WorkPane: `Ponds/PondHome`, `PondDashboard`, `PondsModel`, `PondStateViews`, `Room/RoomTaskViews`, `RoomInspector`, `RoomHeader`, `DuckAvatarRowView`, `WorkPane/*`. M. after: 01.6b. (Room views are a strict single lane.)
   - 01.7e `SessionDetailView.swift` + composer/cards (`ChatComposerBox`, `NativeCardsView`, `NeedsYouCards`, `QueueStack`, `MessageViews`) + the source-scan test. M. after: 01.7a. Merge last: 01.11 follows it.
   The source-scan test (new `Tests/SqueakMacCoreTests/NoRawStatusInViewsTests.swift`; no scanner exists today: existing `contentsOfFile` tests are Canvas/Files only) lands in 01.7e with an allowlist file, shrinking as sub-slices land (add allowlist at 01.6b, shrink in each).
4. Hidden deps: 22.5/22.6 (AppModel, NewChatIn, dashboard button), 23.x UI polish, 21.x one-conversation, 09.1 (WorkbenchCentre), 13.4, 06.1/06.2 renames hold the tree. In PLAN 01.7 is also in `after:` of 13.x/21.17/19.x slices: splitting means those should depend on 01.7e/01.7a as relevant.
5. Behaviour-neutral: NO in intent (marks change), but each sub-slice can be made neutral only if `status` already matches old derivation: not true (plan/answer, stalled, failed 24h). Release together.
6. First failing test: `NoRawStatusInViewsTests`: scan `SqueakMac/**/*.swift`, fail on `\.state == \.(working|blocked|finished|error)` outside allowlist; initial allowlist = current files, then each sub-slice removes its own.
7. Risks: AppModel.swift merge hell with phase 1 (22.5 editing in parallel); regex heuristics produce false positives (setup enums): allowlist by pattern + type, not file.

## 01.8 Mac shows daemon notices; delete NotificationPolicy.detect

1. Pointers: `Policy/NotificationPolicy.swift:62` `detect`, `:96 blocked`, `:105 event`, `eventId` l.38 (keep id scheme if daemon sends ids); call `Broker/Broker.swift:357` (`previousForNotifications` state in Broker); `AppModel.swift` receives broker events (`AppModel.swift:745` filters `n.kind == .blocked/.question/.plan`). PLAN names `AppModel.swift` only; Broker.swift is the real change site. Quiet when daemon down: `DaemonManager` status.
2. Counts: 1 call site of detect.
3. Size: S stated: M realistic (Broker + AppModel + NotificationContext interplay + tests `NotificationContextTests`; plus old tests of detect). Keep M, or S if 01.5 delivers a ready `Notice` Codable fixture.
4. Hidden deps: 01.5a/b, 01.6a; AppModel lane. `NotifySettingsView` toggles map to daemon settings (already daemon-side).
5. Behaviour-neutral: NO (notification source changes; must ship with 01.5).
6. First failing test: `Tests/SqueakMacCoreTests/BrokerNoticeTests.swift` (new): feeding a daemon notice list yields exactly one `NotificationEvent`; a poll with the daemon down yields none.
7. Risks: duplicate/missing notifications on version skew (old daemon, new Mac: must fall back to quiet; or keep detect until daemon version check).

## 01.9 Web `needsYouOf` reads Duck-doc status

1. Pointers: `webapp/src/pond/derive.ts:40` `needsYouOf` (questions only; ignores approval, plan, looping, stalled, failed); callers `webapp/src/state/ponds-store.ts:117`, views `Pond.tsx`, `Ponds.tsx`, `app.tsx`. Duck document status written by the Owner's Mac: `src/flotilla/service.ts:~3485-3500` (`stateLine`, `waitingOn`, thread `state: working|waiting|error|idle`, `waitingFor`) from `room.ts` thread frames; Pond Duck document shape in `src/shared/shapes.ts` (not in PLAN files: add). So the daemon writer must publish `needsYouReason` into the Duck document (flotilla/service.ts + mount.ts) before web can read it: that is a daemon+shared-shape change hidden in "web" slice. Also `docs/specs/03` shapes (03.1).
2. Counts: n/a.
3. Size: M realistic only if the doc already carries the reason. It does not (DuckView has it at `room.ts:1215`, but the flotilla thread/Duck doc maps `waiting` only). Split: 01.9a daemon publishes `status` (reason, text, since) in the Duck document (`flotilla/service.ts`, `shapes.ts`, sealed; relay unchanged since boxed) S-M, after 01.4; 01.9b web reads it (`derive.ts`, `ponds-store.ts`, tests) S-M.
4. Hidden deps: 03.1 shapes, 02.x pond standing (`can.ts` decide for Viewer rule), 02.7 (web pond lane). Web `webapp/src/pond` lane: 02.7, 08.6, 17.6, 18.8...
5. Behaviour-neutral: 01.9a yes (additive field in sealed doc; old web ignores). 01.9b no (web shows approvals/failed in Needs you); users see it.
6. First failing test: `webapp/src/pond/derive.test.ts` (check exists; else `webapp/src/pond/*.test.ts`): a Duck doc with `status.needsYou.reason === "failed"` yields a NeedsYou item; a Viewer still gets none.
7. Risks: a Viewer/Member must not see Owner-only approvals (`decide`); relay stays zero-knowledge, so reason text is sealed content only.

## 01.10 Stalled means really stalled (3 min, last-event clock)

1. Pointers: today stall = `fleet/attention.ts:61` `STALLED_AFTER_MS` (10 min model / 5 min api) + `isStalled` l.68, fed from the CLAUDE transcript observer (`fleet/observers/claude-transcript.ts:211-212` `waitingOn`/`waitingSince`; `merge.ts:132-133` copies for native). Native-host side: runner `claude-runner.ts:547` `activity(): {busy,lastAt}` with `lastStreamAt` (any stream message) is the per-Duck clock source; Codex runner type `native/types.ts:105` optional. Ducklings: `native/ducklings.ts` `DucklingTracker` (`feedTask` l.373: `task_started`/`task_notification`/`task_updated` set `lastSeenAt`; helper's own rows set `owner.lastSeenAt` l.202); `system/task_progress` is NOT referenced anywhere in `src` (`grep -rn task_progress src` = empty), so the owner-reported progress rows are not handled by name (they fall to generic `hooks.onMessage` path at claude-runner.ts:~420; verify in the stream whether task_progress passes NOISY_SYSTEM; whether it advances `lastSeenAt`: it does not, since feedTask only accepts 3 subtypes and tracker only reads `row.kind` of those): this is likely the owner's bug root cause: the progress rows exist but the Duckling clock ignores them. Needs `claude-runner.ts` (add `task_progress` to the stored/tracked subtypes + `trackTask`) too; PLAN lists only chat-status.ts, host.ts, ducklings.ts. Also `fleet/ducklings.ts` (`helpersKeepWorking`, `REPORT_GRACE_MS`) and `fleet/types.ts:327` `lastSeenAt` wire.
   "Keep waiting" route: none exists (grep `keepWaiting|Keep waiting` empty): new `POST /native/sessions/:id/keep-waiting` in `server.ts` (adds server.ts to files; collision lane) and a host in-memory snooze (reset the clock).
2. Counts: n/a.
3. Size: M stated; real L-ish (daemon-only but 5 files: chat-status.ts, host.ts, ducklings.ts, claude-runner.ts, server.ts + tests + attention.ts retiring the 10/5 min constants). Split: 01.10a clock + `stalled` in classify (last-event timestamp per session from `activity().lastAt` and per Duckling `lastSeenAt` incl. `task_progress`; 3 min constant; table test progress keeps working, 180 s silence flips) M; 01.10b "Keep waiting" snooze route + host state + `recordKeepWaiting` S. after: 01.10a, plus server.ts lane after 01.4.
4. Hidden deps: 23.6 (Duckling "last update 4s ago", amber after 60 s) needs the SAME per-Duckling last-update timestamp: it is Mac-only today? 23.6 says `Policy/*` Duckling progress (Mac), so it needs `lastSeenAt` on the wire (`ducklings.items[].lastSeenAt` already exists at `native/ducklings.ts:33,128`, check it is serialised); coordinate: 01.10a must not rename it. 23.8 (Duckling Stop, `ducklings.ts`) edits the same file (lane: 23.8, 01.10, 08.5, 21.13). Phase 1 23.6/23.8 land first; 01.10a should reuse their field, not add another clock. After 01.1 and also 01.2b (host row projection) to expose `stalled` in rows.
5. Behaviour-neutral: NO (changes when chats read stuck: from 5/10 min to 3 min; makes "stalled" count in Needs you).
6. First failing test: `src/shared/chat-status.test.ts` (clock table): events at t=0..4 min each 8 s -> `classify(... lastEventAt=now-8s)` not stalled; `lastEventAt = now - 181 s` -> `needsYou.reason === "stalled"`. Plus `src/native/ducklings.test.ts`: a `system/task_progress` row advances the Duckling `lastSeenAt`.
7. Risks: false stalls during long tools (spec says any event incl. tool results counts; a 10 min `npm test` with no output would flip: attention.ts comment says tools must never count: need a `waitingOn:"tool"` exclusion to be decided with owner).

## 01.11 Mac strip "No progress for 3 min · Stop / Keep waiting"

1. Pointers: `SessionDetailView.swift:683-695` shows `StuckCard(stall:)` (`ChatExtrasViews.swift:88`) with only Stop; `extras.stalled` (`DaemonStall`: `on`, `since`, `DemoData.swift:152` demo). Condition `ducklings == nil, working` hides it when ducklings exist: owner's case (Duckling working) never shows a card. "Room/*": `Room/RoomRoster*` + `SqueakMacCore/Room/RoomRoster.swift:27` already knows `stalled` reason; `DuckAvatarRowView`. Needs-you card: `NeedsYouCards.swift`. Text "Stopped responding" in Needs-you list: `NeedsYou.swift` / `PondNeedsYou.help`.
2. Counts: n/a.
3. Size: S ok if 01.7 already routed status; real S-M (StuckCard rewrite, Keep waiting call in `NativeHostClient.swift`: PLAN lane `NativeHostClient`: 12.2, 06.6), plus Duck rows in Room.
4. Hidden deps: 01.10b route; 23.7/23.6/23.8 touch the same composer strip area of SessionDetailView (lane order: 12.2, 23.6, 23.7, 23.8, 01.7, 01.11): consistent with PLAN, but 23.6/23.8 Duckling rows (phase 1) own the "ducklings != nil" branch that currently hides StuckCard: coordinate so the strip shows for Duckling-only stalls too.
5. Behaviour-neutral: no (new UI string/button).
6. First failing test: Core string test `Tests/SqueakMacCoreTests/StallStripTests.swift` (new, pure presenter): `StallStrip.text(since: 190 s ago)` == "No progress for 3 min" with actions ["Stop","Keep waiting"]; a snoozed stall returns nil.
7. Risks: strip duplicates the Duckling row's amber "last update" (23.6): one place should win; keep presenter in Core to test it.

## Cross-cutting

File-overlap table (who else edits):

| File | 01.x slices | Others (PLAN collisions) |
| --- | --- | --- |
| `src/native/host.ts` | 01.2a/b, 01.4, 01.5, 01.10 | 12.1, 08.2, 08.5, 21.x, 19.x, 26.5, 05.4 |
| `src/native/room.ts` | 01.2c | 22.4, 08.x, 11.2, 16.x, 13.6/7, 17.x, 19.x (single lane) |
| `src/native/server.ts` | 01.2a, 01.4, 01.10b | 12.1, 22.2, 22.6, 23.4, 11.3, 10.x ..., then 04.2-04.4 |
| `src/native/placement.ts` / `workspaces.ts` | 01.2a | 07.5, 08.1, 26.10 |
| `src/native/ducklings.ts` / `claude-runner.ts` | 01.10a | 23.8, 08.5, 21.13 / 22.9, 12.x |
| `src/fleet/attention.ts`, `types.ts`, `needs-you.ts` | 01.3a, 01.10a | 08.x idle |
| `src/fleet/runtime.ts`, `hook-ingress.ts` | 01.4 | 02.4, 23.4, 11.3, 27.1, 04.5-7 |
| `src/remote/remote-bridge.ts` + phone fixtures | 01.3b | 04.x, 03.x |
| `src/flotilla/service.ts`, `src/shared/shapes.ts` | 01.9a | 22.3, 02.2, 13.2, 13.6, 21.6, 03.x |
| Mac `AppModel*.swift` | 01.6b, 01.7a, 01.8 | 22.5, 13.4, 08.3, 11.4, 19.7 |
| Mac `SessionDetailView.swift` | 01.7e, 01.11 | 12.2, 23.6, 23.7, 23.8 (phase 1), 21.x, 27.12 |
| `Policy/ClaudeActivity.swift`, `DockDucklings.swift` | 01.6b | 23.6, 23.8 |
| Mac Room views | 01.7d, 01.11 | 14.3, 16.5, 17.5, 18.x ... strict single lane |
| Web `webapp/src/pond` | 01.9b | 02.7, 08.6, 17.6, 18.8 ... |

Corrections to PLAN: 01.3 lists `fleet/native-phone.ts` (no status logic there; use `remote/remote-bridge.ts`, `fleet/radar.ts`, `duck-mood.ts`); 01.4 should list `fleet/runtime.ts`, `fleet/pond-status.ts`, `shared/shapes.ts`; 01.5 needs `fleet/fleet-monitor.ts`/`squeak/app.ts` and Mac `Broker/Broker.swift`; 01.8 real site `Broker.swift:357`; 01.10 needs `claude-runner.ts` and `server.ts`; 01.9 needs `flotilla/service.ts`. `server.ts:588` is `~567-576` now.

Spec/code conflicts to raise with the owner before slicing:
1. Telegram stays "questions and approvals" but `PUSH_KINDS` (attention.ts:36) also pushes stalled, looping, finished_unreviewed today.
2. `plan` as its own reason: native `awaiting_plan` currently maps to `question` everywhere in the daemon and the phone wire; phone keeps `question`.
3. Stall exclusion for long tools (see 01.10 risk).
4. "Pin to top" has no chat-pin UI; only `SessionOrdering.pinned` (Core, unused param?) and stream pins `.pinRow` (P shortcut).
5. `notify?` in `classify` is stateless-impossible; make it `transition(prev, next)`.

Proposed order (daemon first, neutral first):
1. 01.1 (neutral, pure) -> 01.2a (neutral, mechanical) -> 01.2b (additive row `status`) -> 01.4 (additive, `/state` + `/native/sessions` + `recent`) -> 01.5a (notices emitted, unused) -> 01.5b (presence) -> 01.9a (additive Duck doc status). All can land on master before the phase-1 release (neutral), except rebase around 22.4/12.1 in host/room/server lanes.
2. Behaviour-changing daemon slices ship together with the Mac release: 01.2c, 01.3a, 01.3b (phone fixtures), 01.10a, 01.10b.
3. Mac: 01.6a (neutral, decode + fixtures) -> 01.6b -> 01.7a -> 01.7b/c/d (parallel only if file-disjoint; Room views one lane) -> 01.7e -> 01.8 -> 01.11. 01.9b web any time after 01.9a.
4. Hold the tree for 01.7a (AppModel.swift); do 01.7b-e after it merges; never overlap 01.7a with 22.5.
