# Code health

Agents pay for every line they read. Keep files small and obvious so a task needs one or two files, not ten.

## Conventions

- One concern per file; aim for under ~800 lines. Split before adding to a file over 1,500.
- Start each file with a 1-3 line comment saying what it owns and what it must not do.
- Name files after what they hold (`push-rules.ts`, not `utils2.ts`); no barrel files that hide where code lives.
- Tests sit beside the code (`x.test.ts`); a split moves the tests with the code.
- When behaviour changes, update the matching `docs/agents/*.md` in the same commit. Keep agent docs as plain bullets: no
  markdown tables (prettier pads them to the widest cell; one table here once cost 134 KB per session).
- A split is a pure move: no behaviour change in the same commit, `npm run ci` green before and after.

## Backlog: largest source files (non-test, line counts on 2026-11-21)

Split along the suggested seam, one file per PR, tests moved alongside.

- `src/remote/remote-bridge.ts` — done (04.11, 04.11b): 1,578 lines left (the loop, presence, pairing, the plain-reply branch of
  `handleCommand`); handlers in `src/remote/commands/`, the view in `phone-view*.ts`, shapes in `remote-types.ts` and
  `remote-deps.ts`, publishing in `publish.ts`, the pond/room/flock watchers in `watchers.ts`, the linked web account in
  `web-account.ts`, history in the cloud in `history-cloud-bridge.ts` (each a set of the bridge's own methods as
  functions taking `this: <Name>Host`, a `Pick<RemoteBridge, ...>`; the bridge keeps the public names)
- `src/flotilla/service.ts` (4,491) — publish/invite, members, threads, timeline sync as separate services
- `ios/SqueakCore/Sources/SqueakUI/AppModel.swift` (3,497) — extensions per feature (sessions, channel, settings,
  ponds) in their own files
- `src/squeak/app.ts` — 05.12 done: 2,880 → 816 lines; voice (`src/voice/voice-host.ts`), Telegram (`src/telegram/telegram-host.ts`), Cliq (`src/cliq/cliq-host.ts`), `addonConfigFor` (`src/squeak/addon-config.ts`), the awake/heat/hotspot/lid/energy group (`src/squeak/machine-host.ts`; slice 05.13 moves it to `src/machine/`), the `setControl` table (`src/squeak/control-table.ts`) and the phone bridge deps (`src/squeak/remote-deps.ts`) are out. Each takes an explicit input object; `app.ts` keeps construction order, the shared settings helpers and `start`/`stop`
- `src/fleet/hook-ingress.ts` (about 500 after 04.6) — done: `/control/*` routes are tables in `src/fleet/control/`; `/hook` and `/state` stay
- `ios/SqueakCore/Sources/SqueakCore/Models.swift` (2,552) — one file per model family (session, view, commands, ponds)
- `ios/SqueakCore/Sources/SqueakUI/SessionView.swift` (2,461) — subviews (header, feed rows, composer) in own files
- `macos/Sources/SqueakMac/AppModel.swift` (2,337) — extensions per feature, as on iPhone
  - 05.17 (Ponds): `PondsModel` is the first feature model. The pond-scoped lookups and lists (`ducksMode`, `hasPonds`,
    `pondsLoading`, `tabPond`, `mainPlace`, `pondSections`, `pondProject`, `duckRows`, `duckRow`, `archivedThreads`) live in
    `Ponds/PondsModel+Scope.swift` over pure `SqueakMacCore/Ponds/PondScope.swift`; `AppModel+Projects` and `tabPond` keep
    one-line forwarders (the chat tree and the Main places are AppModel's, passed in). 05.18 (Chats, Room) and 05.19
    (Settings, Updates, Voice) repeat it: pure rules in Core, a `@MainActor @Observable` model in `SqueakMac/<Feature>/`
    with its extensions, `.environment(...)` at the roots, views read `@Environment(<Model>.self)`, a scan test, then
    forwarders on AppModel only where non-view code still calls them.
  - 05.18 stage A (Artifacts, History, Chats start): `ArtifactsStore` and `HistoryModel` are environment-injected (Core
    rules `ArtifactsFeed`, `HistoryRules`, `ChatsRules`; `ChatsModel` holds the chat index, `AppModel.session` forwards).
    Still on AppModel: the chat list, selection and `lastChat` (entangled with drafts, docks and the loaded transcript);
    the history actions (`forkChat`, `submitEdit`, `restoreFiles`) need `native`, `broker` and `git`.
  - 05.18 stage B (Room store) done, so 05.18 is done (Ponds, Artifacts, History, Chats index, Room store):
    `PondRoomStore` is an `@Observable` environment-injected model over a Core `KeyedRegistry`; the host-free Room rules
    (`RoomVisit`, `RoomPostRules`, `RoomOwnerLine`) are in `SqueakMacCore/Room/RoomStoreRules.swift`. `PondRoomModel` stays
    app-side (it drives `RoomClient` and the stream). `RemoteArtifactsStore` is a keyed cache, not yet injected.
  - 05.19 (Settings, Updates, Voice) done: `SettingsModel` (hot key, notification switches, update alerts, onboarding,
    launch-at-login offer), `UpdatesModel` (owns `AppUpdater`, the one-notification-per-version rule, the "Updated to"
    note, the install-wait resume) and `VoiceModel` (Settings › Phone calls' own state and PIN/persona actions) live in
    `SqueakMac/Settings/`, are owned by `AppModel` (`settings`, `updates`, `voice`; no `.shared`) and injected at every
    root. Core: `SettingsRules.swift` (keys, sidebar search, subtitles/aliases, hot-key footnote, update-alert decision,
    highlight window, Plan first, Connections words) and `VoiceSettingsRules.swift` (`VoiceRules`, `VoicePinForm`).
    `SettingsView.swift` and `VoiceSettingsView.swift` are split by section into `Settings/`. Not moved: `purgeCache`
    and `cacheNotice` (they drive AppModel's cache and conversation maps), `saveUpdateRestore`/`restoreAfterUpdate`
    (they read `location`, drafts and windows), the `UpdateInstallController` singleton (a view-facing install wait
    that predates this). `ChannelsModel` still holds the daemon's voice state and saves.
- `src/native/host.ts` (1,994), `store.ts` (1,577), `server.ts` (1,558) — routes, turn runner, persistence
- `src/voice/memo-inbox.ts` — done (05.23): a 10-line facade over `call-in-session.ts` (438) and the parts `call-in-directory.ts`, `call-in-intake.ts`, `call-in-speech.ts`, `call-in-confirm.ts` (pure), `call-in-hold.ts` (pure), `call-in-new-chat.ts`, `call-in-types.ts` (dependency groups). Flat in `src/voice/` so the prompt scan keeps reading them
- `addons/conductor/registry.ts` (1,499) — reads vs writes vs migrations
- Also over 1,000: `NativeHostClient.swift` (1,360), `Channel.swift` (1,254),
  `natural-voice.ts` (1,246), `inbound-flow.ts` (1,237), `ChannelsModel.swift` (1,214), `WorkbenchSidebar.swift` (1,062)
