# Channels: phone channel, app wiring, Telegram and Cliq cards, add-on boundary

Areas: `src/remote/`, `src/squeak/`, `src/cliq/`, `src/telegram/` (plus `src/addons.ts`, `src/addon-host.ts` for the
add-on boundary). Mapped read-only on branch `room/polish`; line counts are from that tree.

## 1. Purpose

- The surfaces' side of the daemon: it turns the fleet snapshot and Squeak's own chats into what a phone, a browser, a
  Telegram chat and a Cliq chat see, and turns their signed or token-checked answers back into replies, new chats and
  settings.
- `src/remote/` is the phone channel (sealed documents, signed commands, LAN mirror, history cache, pond rooms).
  `src/squeak/` is the process: config, CLI, startup, and `SqueakApp`, which wires every other area together.
  `src/cliq/` and `src/telegram/` are the two chat-app cards.
- The add-on boundary is the one rule that keeps the core (`src/`) buildable with `addons/` deleted.

## 2. Modules

### Phone channel (`src/remote/`, about 10,600 lines non-test, 6,463 of them in one file)

- RemoteBridge: `remote-bridge.ts` (6,463). One class (`RemoteBridge`, line 1205) that is nine concerns in one file.
  Interface callers use: `start/stop/changed`, `tick`, `phoneView()`, `status()`, `startPairing/approve/reject/revoke/reset`,
  `accountState/linkAccountFromTicket/unlinkAccount/setAccountSettings`, `isPhoneOpen/phoneSeenWithin`,
  `pondIdOf`, `localAccess`. The interface is small, the implementation is huge, but it is not deep: its dependency
  bag `RemoteBridgeDependencies` (line 889) has about 46 optional members, and 76 import lines (42 from `../fleet`),
  so the real interface is "everything the daemon knows". Callers: `squeak/app.ts` only (plus
  `fleet/hook-ingress.ts` routes through `app.ts` closures). Inside it, by line range:
  - Pairing, device approval, account link (1529-1735, 5006-5538): `startPairing`, `approve`, `autoAddOwnDevice`,
    `readDeviceRequests`, `answerDeviceRequest`, `linkAccountFromTicket`, `unlinkAccount`, avatar refresh.
  - Pass loop and watches (1735-2160, 2378-2605): `tick` runs presence, live turn, pond threads, flock thread, pond room,
    history cloud, pairing, device requests, commands, publish, results sweep, media sweep, in that order, guarded by `busy`/`dirty`.
  - Command verification and dispatch (2607-2840): `handleCommand` checks device signature (2614, `verifyDeviceSignature`),
    expiry (<= 10 min), nonce, then a 33-branch `if (kind === ...)` chain, then the reply path (turn id match at 2795).
  - Command handlers (2841-4640): `handleStart/Native/Queue/Stop/Attach/Workspace/Setup/Rename/Pond/DuckPlace/FlockMessage/
Archive/Close/Diff/Work/History/HistoryAfter/Subagent/Image/AddonImage/AddonCommand/Media/VoiceSample`, then
    `handleHotspot/LidActions/Stats/Notify/SendDefault/ClaudeAccount/ChannelSetup/Presets/Voice` (4643-5004). About 2,400 lines.
  - Session capability helpers (4503-4640): `handleOf`, `historyReader`, `queueReader`, `hostHandle`, `namesSession`,
    `actionsFor`, `sourceOf`. This is where "what may a phone do with this chat" is decided.
  - History cloud (5151-5258): `historyCloudFor/Candidates`, `syncHistoryCloud`, `purgeHistoryCloud` (delegates to `history-cloud.ts`).
  - Publish (5599-5760): `publish`, `publishView`, `seal*`, `nextSeq`, change signatures.
  - Phone view builder (5761-6335): `phoneView`, `phoneSession`, `phoneNative`, `phoneWorkspaces`, `recentSessions`,
    `activityFor`, `questionFor`, `lastUserFor`, etc. About 580 lines of pure projection from `FleetSnapshot` to the wire shape.
  - Persistence (6336-6360): `save()` writes `RemoteConfig` to `deps.configPath`.
    Exported data shapes are a second job: 40 `*Command` interfaces (lines 189-770) are the wire contract with Swift and the web app.
- Crypto: `remote-crypto.ts` (112). `seal/open` (AES-256-GCM, optional deflate), `verifyDeviceSignature` (P-256), `generateChannel`,
  `pairingCode`. Deep: five functions, no callers need to know the format. Callers: bridge, `local-channel`, `history-cloud`, cloud account code.
- Stores: `rtdb-rest.ts` (235, `RtdbRest`: get/set/list/delete/`watch` over SSE, `readEvents`, `toDoc`), `mirror-store.ts` (305,
  `DocTree`, `MirrorStore` in-memory copy with change notify), `fake-rtdb.ts` (98, tests only). Both real stores implement
  `ChannelStore` (declared in the bridge, `remote-bridge.ts:811`, not beside the stores). `cloud/catalyst-store.ts` is the third
  implementation, outside this area.
- LAN path: `local-channel.ts` (653: `LocalChannelServer`, `LocalAdvertiser`, `lanHosts`, `parseTarget`, `parseDoc`) and `local-auth.ts`
  (154: HMAC request and response signing under a key derived from the channel key). Interface is small (`LocalAccess`,
  `LocalChannelOptions`); wired only by `squeak/app.ts:841`. Reasonably deep.
- Live and history documents: `live-turn.ts` (365, verbose turn publisher, `LiveTurnPublisher`, `condenseHistory*`),
  `subagent-feed.ts` (131, one subagent's steps), `history-delta.ts` (92, `readHistoryAfter` cursor pages),
  `history-cloud.ts` (402, sealed copy of recent chats in the cloud, `HistorySync`), `phone-image.ts` (117, `readPhoneImage`, the
  "may this file leave the Mac" checks). Each is a focused module with a narrow interface; they are the good part of this area.
- Pond documents for a phone that has a pond open: `pond-room.ts` (386, `buildPondRoom`), `pond-threads.ts` (146, `buildPondThreads`,
  `onMainFolder`), `flock-thread.ts` (164, `reduceFlockEvents`, `buildFlockThreadDoc`), `pond-match.ts` (88, `matchPond`, `placeInRows`,
  `pondByFolder`). Pure builders; the bridge owns when they are written and deleted.
- Small pieces: `command-kinds.ts` (46, `CORE_COMMAND_KINDS`, add-ons may not register these), `network-change.ts` (56, shared by
  `rtdb-rest.ts` and `cloud/catalyst-store.ts`).

### App wiring and process (`src/squeak/`)

- `app.ts` (2,935): `SqueakApp`, one class. Constructor is 830 lines (396-1227) that builds fleet runtime, controller, remote bridge,
  local channel, Cliq, voice, memo inbox, ingress, add-on host and every closure between them; 126 import lines. Then `start/stop`,
  the voice settings and call plumbing (1455-2345, about 900 lines, `memoTargets`, `naturalView`, `gatewayView`, pin actions...),
  the `apply*` setting handlers (2345-2460), notification fan-out (`announce`, `pushToChannel`), the Telegram poll loop and
  `handleUpdate` (2568-2674), and `createCliq/createVoice`. Shallow: it is a composition root plus three other jobs.
- `cli.ts` (399): `main(argv)`, commands `start, host, native-compact, setup, init, config-path, install-hooks,
uninstall-hooks, hooks-status, uninstall, cliq-relay, voice-*`, plus any add-on's CLI commands (`addonCommands`, 55). Loads heavy
  modules lazily on purpose.
- `config.ts` (336): `loadSqueakConfig`, `SqueakConfig` (135-195), env parsing and validation. `paths.ts` (27): support dir and `.env` paths.
- `flags.ts` (213): the flag registry (`docs/flags.md`). `startup.ts` (95): `StartupReporter`, `startup.json` the Mac app reads.
  `early-listen.ts` (102): binds the port before anything loads and answers `/state` with `EARLY_STATE`.
  `shutdown.ts` (53): `runStopSteps`. `orphan-watch.ts` (251): runs `uninstall --orphan` when Squeak.app is gone ten minutes.
  `system-proxy.ts` (226): macOS proxy to child env, shared with the session host. `uninstall.ts` (747): plan and steps for removal.
  Each is a clean single-concern file with its own test; the directory name is the only thing wrong with them (they are "daemon process").
- Channel setup: `channels-setup.ts` (370: `.env` writer behind the signed `telegram` and `cliq` phone commands, `TOKEN_KEY`...),
  `telegram-status.ts` (178: `TelegramStatus`, `channelsControl`, the Mac Settings status and test send).

### Telegram (`src/telegram/`)

- `client.ts` (568): `TelegramClient` Bot API wrapper and error classes (`isTransientTelegramError`...). `avatar.ts` (94): bot profile photo from `brand/logo`.
  Both are thin and deep enough. The cards themselves are not here: they are `src/fleet/fleet-controller.ts` (1,038, radar, callbacks,
  replies, diff pages) and `fleet/radar.ts`; the Telegram command parsing is in `squeak/app.ts:2593`.

### Cliq (`src/cliq/`)

- `channel.ts` (511): `CliqChannel`, cards out (`pushAttention`, `pushRoomCard`) and inbox poll in (`pollOnce`, `handle`, `answer`, `command`, `converse`,
  `proposeSend`). `client.ts` (167): `CliqWebhook`, `parseCliqWebhookUrl` (host allowlist), `markdownToCliq`. `inbox.ts` (250): `CliqRelayInbox`,
  signed records from the bot's Deluge handlers over a `RelayStore`. `handlers.ts` (263) and `setup.ts` (259): generate and write the Deluge scripts,
  `writeCliqRelay`, `setEnvValues`. Channel is a mid-sized, mostly cohesive module; it imports helpers from Telegram's controller (see leaks).

### Add-on boundary (`src/addons.ts` 427, `src/addon-host.ts` 509)

- Contract: `AddonManifest`, `AddonContext`, `AddonHandle` (observers, repliers, `newChat`, `workspaceActions`, `chatModels`, `projectIcons`,
  `routes`, `stateFields`, `cli`, `uninstall`, `maintenance`, `sessionAnnotators`, `phoneViewFields`, `phoneSessionFields`, `phoneCommands`,
  `phoneImages`, `phoneMedia`; `src/addons.ts:261-276`). `AddonHost` owns `addons.json`, loads add-ons by filesystem discovery
  (`discoverAddons`, `src/addons.ts:334`, scans `dist/addons/` then `addons/`, dynamic import), and answers core's questions only from enabled add-ons.
  Deep and well shaped: core calls `frontApps()`, `repliers()`, `observers()`, `remotePhone()`, `routes()`, nothing about a named add-on.
- Four add-ons exist: `addons/claude-external`, `codex-external`, `conductor`, `rasanai`.

## 3. Data and state

- `<support dir>/remote.json` path comes from `deps.configPath`. `RemoteConfig` = `{projectId, channelId, key, devices[], account?, historyCloudToken?}`
  (`remote-bridge.ts:146`), mode 0600, written by `save()` (6346) via temp-file rename. Only the bridge writes it; account link and device approval mutate it.
  Source of truth for paired devices and the channel key.
- Seen nonces: `seenNonces` Map in memory, trimmed by `forgetOldNonces` (5590); `seenNonces` (`remote-bridge.ts:1210`) is never written to disk, so a restart forgets it. The bound is `MAX_COMMAND_LIFETIME_MS` (1121, 10 min): a signed command replayed within 10 minutes across a restart is not caught. Question for owner (section 7).
- Media ledger `remote-media.json` (`mediaLedgerPath`, 4472): chunk doc ids with expiry, swept at start. Bridge-owned.
- In the cloud store (Catalyst or RTDB): `channels/<id>/<kind>/<doc>` sealed boxes, kinds `state`, `commands`, `results`, `live`, `media`, `hist`, `pairing`,
  `devreqs`. The bridge writes `state`, `results`, `live`, `media`, `hist`; the phone writes `commands`, `presence`. Copies, not truth: the fleet snapshot is truth.
- Bridge caches: `pondsCache`, `pondHostSessions`, `pondThreadsOut/roomOut/flockOut` (last written signature, to skip identical writes), `lastPublished*`,
  `phoneCaps`, `presenceWatching/Flock/Room` (the phone's own words about what it has open), `autoAddTimes`. All derived, rebuilt by a pass.
- `addons.json` (`AddonHost`): `{enabled: {id: {enabledAt}}}`, absent = all off. Written by `/control/addons`.
- Telegram and Cliq: card ledgers (Cliq's in `CliqStore`, `setCliqCard/getCliqCard/setCliqPending`; Telegram's in `FleetStore`, with mutes `setMute`, per-session `snooze`, anchored radars), SQLite owned by `src/fleet`.
  Cliq config in the daemon `.env` (`WEBHOOK_KEY`, `EMAIL_KEY`, `OWNER_ID_KEY`, `channels-setup.ts:19-23`); Telegram token and allowed chat ids likewise.
- `startup.json` (`StartupReporter`), `flags.json` (`flags.ts:124`), `.env` (`paths.ts`), uninstall state: all in the support dir, one writer each.

## 4. Seams

- Phone to Mac: sealed documents. Mac writes the view (`publishView`), phone writes signed commands; Mac trusts a key (`handleCommand` 2607). Which side decides: the Mac
  decides every computed field (`actions`, `source`, `pond`, `question`, `usage`); the phone draws. `actionsFor` (4587) is the single decider of per-chat actions.
- Wire shapes: TS in `remote-bridge.ts` 189-770 and `remote/fixtures/*.json`; Swift in `ios/SqueakCore` and `macos`; web in `webapp/`. Fixtures are the contract
  (`docs/agents/phone-channel.md`).
- Core and add-ons: `RemoteAddonPhone` (`remote-bridge.ts:564`) is the only door: `command(kind)`, `image()`, `media()`, `viewFields()`, `sessionFields()`;
  `CORE_COMMAND_KINDS` (`command-kinds.ts:6`) stops shadowing; `AddonHost.claimKinds` (`addon-host.ts:143`) enforces it. Add-on code runs only after core verified signature,
  expiry, nonce and size (`handleAddonCommand` 4194, size cap `ADDON_COMMAND_MAX_CHARS`).
- Daemon to fleet: the bridge consumes `FleetSnapshot`, `FleetReplier`, `RemoteReplier` (replies), `RemoteNative` (session host), `RemoteChatStarter`, `workspaceActions`,
  `renamer/closer/archiver`. All injected via `RemoteBridgeDependencies`; `app.ts` builds the closures.
- Daemon to cloud: `HttpAccountRelay` (`cloud/account.ts`) for account link and device requests; `CatalystStore` or `RtdbRest` as `ChannelStore`; `history-cloud.ts` for the `hist` kind.
- Telegram: `TelegramClient` polled by `app.ts:pollLoop`; cards by `FleetController`; `/state` and `/control/channels` by `telegram-status.ts`.
- Cliq: out through `CliqWebhook.post`; in through `CliqRelayInbox` over `RtdbRest` or the cloud store (`app.ts:cliqInboxStores` 2680), poll plus stream wake.
- Process: `/state` early answer (`early-listen.ts`), `startup.json`, launchd signal handlers (`shutdown.ts`).

## 5. Leaks

- **God file: `remote-bridge.ts` 6,463 lines.** Cleanup backlog says 6,147 (`docs/agents/cleanup.md`), it has grown 5% since. The suggested seam is right: handlers by
  command kind, view builder, publisher. Evidence: 63 `kind ===`/`.kind` references, 120 methods, 40 command interfaces in the same file, tests in `remote-bridge.test.ts` plus `remote-bridge-account.test.ts`.
- **God file: `squeak/app.ts` 2,935.** The constructor alone is 830 lines. About 900 lines are voice/call plumbing (1455-2345) that is not channel wiring; `handleUpdate` and
  `helpText` (Telegram command handling) are in the composition root (`app.ts:186,2593`) though `docs/agents/cleanup.md` already lists this split.
- **Command-kind list in four places.** `CORE_COMMAND_KINDS` (`command-kinds.ts:6`, 36 kinds), the `if (kind === ...)` chain in `handleCommand` (2650-2750), the `*Command`
  interfaces (`remote-bridge.ts:189-770`), and the Swift/web enums. A test (`command-kinds.test.ts`) keeps the first two honest; nothing keeps the interfaces and the chain
  together, and a handler that forgets the signature/expiry gate would not be caught because each handler is called after the shared gate by convention only.
- **Reply-safety rule implemented three times.** "The reply must name the chat's current turn" is `lastTurnId` match in the bridge (`remote-bridge.ts:2795`), `turnOf`/`cardMovedOn`
  in Telegram's controller (`fleet-controller.ts:436,447`), and `turnStamp` in Cliq (`cliq/channel.ts:64,315`). Three stamps (`lastTurnId`, `id:<id>` or text sha256 slice, text sha256 slice)
  with three refusal messages. The "busy rules are the same as Telegram" comment (`remote-bridge.ts:2805`) is a convention, not a shared function.
- **Chat commands duplicated.** Telegram's `handleUpdate` switch (`app.ts:2625`) and Cliq's `command()` (`cliq/channel.ts:348`) both implement `radar/status/start`, `snooze/mute`, `unmute`,
  `usage`, `hooks`, `help`, each with its own `SNOOZE_MS` constant (`fleet-controller.ts:33`, `cliq/channel.ts:33`) and its own help text (`app.ts:186`, `cliq/channel.ts:35`).
  Telegram's `/snooze` calls the callback `fleet:mute:60`; the card button `snooze` snoozes one session (`fleet-controller.ts:330`); Cliq `snooze` mutes everything (`setMute("*")`).
  One name, two meanings.
- **Shared helpers live in the Telegram controller.** `canReplyFromCard`, `deliveredText`, `FleetReplier` are exported from `fleet/fleet-controller.ts` and imported by `cliq/channel.ts:4`
  and `voice/voice-channel.ts:1`. A Telegram file is the shared reply module for three channels.
- **Capability rules in three places.** `actionsFor` (phone, `remote-bridge.ts:4587`), `canReplyFromCard`/`canAnswerSession` (Telegram, Cliq, voice), `ReplyRouter.canReply`
  (`fleet/reply-router.ts:61`). `actionsFor` branches on `hosted = Boolean(session.hostId || session.conductorSessionId)` and `session.origin === "squeak"`: the same
  "who handles this chat" fact is re-derived at `4530, 4572, 4592, 4632`.
- **Identity under two names.** `session.hostSessionId ?? session.conductorSessionId` (9 occurrences in `src/`, e.g. `app.ts:612-613`), `hostId || conductorSessionId` in the bridge (4530, 4572, 4592),
  `namesSession` accepting both (4576). `conductorSessionId` is in 17 non-test files under `src/` and is still emitted on the wire for old phones (`remote-bridge.ts:5989`). The
  `conductor` word is a legacy alias for "a chat some other host owns".
- **Add-on leakage by name (not by import).** The guard test (`src/addons-guard.test.ts`) is satisfied: `grep "addons/"` finds no import from `addons/` in `src/`. But `src/remote` has 82 and `src/squeak`
  37 lines naming Conductor (119 across the four areas, non-test): `sourceOf` returns `{id: "conductor", label: "Conductor"}` when `conductorSessionId` is set (`remote-bridge.ts:4632`);
  `handleWorkspace` error strings say "Conductor didn't make the workspace" (3297-3444); `finished: "conductor"` aliasing (5844); `early-listen.ts:11` hard-codes `conductorLinked: true`;
  `app.ts:1213` has `openConductorSession: null`; Telegram's `helpText` (`app.ts:191-203`) tells a user about "a Conductor chat" and "Conductor's own window" even when the add-on is off.
  This is behaviour for old apps, but it means disabling the add-on leaves core strings and field names that speak for it.
- **Add-ons reach into core internals.** `addons/*` import 46 distinct `src/` modules in 27 files besides the contract (top: `utils/logger` 7, `fleet/chat-starter` 3, `adapters/claude-code` 3,
  `fleet/transcript`, `fleet/question`, `fleet/model-labels`, `fleet/external-hooks`, `fleet/fleet-monitor`, `remote/phone-image`). The direction is legal (add-on to core), but it means the real
  add-on API is the whole of `src/fleet`, not `AddonContext`; any `src/fleet` refactor can break an add-on at build time only (`scripts/addons.sh`), and the esbuild bundle (`scripts/addons.sh:22-28`) copies
  those modules, so module-level state (loggers, caches) is not shared with the daemon.
- **Word collision: "addon".** `src/voice/addon-*.ts` and `app.ts` constants (`CALLBACK_ADDON`, `HOLD_ADDON`, `OLD_ADDON`, 25 `*_ADDON` references in `app.ts`) mean the Home Assistant voice add-on, an
  unrelated thing from `addons/`. `app.ts` imports both under the same word (`AddonHost`, `AddonVersionCheck`, `checkGatewayAddon`). Dangerous for a reader and for any lint or grep that enforces the add-on rule.
- **`addonConfigFor` duplicated.** `squeak/app.ts:224` and `squeak/cli.ts:68` are the same 17-line function (the config the add-ons get). Adding a field to one and not the other is a silent bug (the CLI loads add-ons without it).
- **Pairing vocabulary is stale.** Memory and `phone-channel.md` say no QR or codes anywhere; the bridge still has `startPairing` returning a QR payload (`remote-bridge.ts:1574`), `pairingCode`,
  `PendingPairing.code`, `readPairing/answerPairing`, and `remote-crypto.ts:5` says "phones that scanned its pairing QR code". It is live for guests and non-own-account devices per the doc, so not dead, but not "no codes".
- **`ChannelStore` interface defined in the consumer** (`remote-bridge.ts:811`) while its three implementations (`RtdbRest`, `MirrorStore`, `CatalystStore`) are elsewhere; `rtdb-rest.ts` docstring says it is kept only for the voice add-on rendezvous, Cliq inbox and the old store, yet it is still the bridge's
  live store when `SQUEAK_REMOTE_DATABASE_URL` is set (`app.ts:693`).
- **Seen-nonces are not persisted.** See section 3: restart forgets them; the 10-minute expiry and device signature bound the window but the guarantee "its nonce is new" in `phone-channel.md` is per process.
- **Pond identity helper is in the phone package.** `pond-match.ts` (`placeInRows`, `pondByFolder`) is imported by `flotilla/directory.ts:2,4`; `onMainFolder` lives in `pond-threads.ts:68` and is used by the bridge. Flotilla depends on `remote/`
  for a rule ("pond = project id; never match by name") that belongs to the pond model.
- **Config read in two ways.** `config.ts` is the loader but `process.env` is read directly 3 times in `app.ts` and again in `cli.ts` (`hookPort`, `cli.ts:84`, duplicating `SqueakConfig.hookPort`).

## 6. Deepening candidates (ranked)

1. **Phone command pipeline: one module per command kind behind a registry.** Owns: the gate (signature, expiry, 10-minute cap, nonce, size) in one function and a table
   `kind -> handler`. Sketch: `interface PhoneCommandHandler { kind: string; run(ctx: CommandContext, command: unknown): Promise<CommandResult> }`, `registerCoreCommands(deps): Map<string, handler>`,
   `verifyCommand(doc, config, nonces): Verified | Refused`. Deletes: the 33-branch chain, the duplicated `CORE_COMMAND_KINDS` (derived from the registry), per-handler refuse boilerplate.
   Tests that become possible: one test per kind with a fake `CommandContext`, plus a single test that every registered kind went through the gate. Risk: high mechanical size
   (2,400 lines), behaviour-preserving move only. Unlocks 2 and 3.
2. **Phone view builder: `buildPhoneView(snapshot, readers) -> PhoneView` as a pure module.** Owns the projection (5745-6335, about 580 lines), capability set (`actionsFor`, `sourceOf`, `handleOf`),
   `PhoneView` types and the signatures (`snapshotSignature`, `stepsSignature`). Interface: `buildPhoneView`, `phoneSession`, `sessionActions(session, caps, readers)`. Deletes the view half of the bridge; the Swift fixtures
   test it byte for byte with no bridge instance. Risk: the builder reads about 20 bridge fields (caches, `phoneCaps`); pass them in as one `ViewInputs` struct. Do after 1 or alone.
3. **One "who handles this chat" model for all channels** (`ChatHandler` or `SessionRoute`). Owns: `handleOf`, `hosted`, `hostHandle`, `namesSession`, `canReply`, `sourceOf`, the
   `hostSessionId ?? conductorSessionId` fallback, and the current-turn stamp. Interface: `routeOf(session): { handle, owner: "host"|"squeak"|"terminal", source, actions(): string[] }`, `turnStamp(replier, route)`.
   Deletes 9 copies of the alias fallback, the three turn-stamp implementations, `canReplyFromCard` in the Telegram controller. Moves `conductorSessionId` to a single legacy emit site. Tests: one table
   test of every session shape against all three channels. Risk: Telegram/Cliq/phone wording differs; keep messages per surface, share only the decision.
4. **Chat-app command layer shared by Telegram and Cliq** (`src/channels/commands.ts`). Owns `radar/snooze/unmute/usage/hooks/help` semantics, `SNOOZE_MS`, help text from the command list (`COMMANDS` in
   `app.ts:175`), the assistant `converse` actions (mute, unmute, send-as-card). Interface: `runChatCommand(text, ctx) -> { reply: string } | null`. Deletes `app.ts handleUpdate` switch body and
   `cliq/channel.ts command()`. Fixes the snooze naming mismatch and the Conductor wording in help. Risk: low; a pure move with one product decision (section 7).
5. **`SqueakApp` split into composition root plus voice and channels services.** Move voice/call plumbing (1455-2345) to `src/voice/voice-host.ts` (`VoiceHost` with `view()`, `apply()`, `start()`, `stop()`) and
   Telegram handling to `src/telegram/` (`TelegramLoop`). Root left at construction and `start/stop`. Also makes `addonConfigFor` a single export of `squeak/config.ts`. Deletes duplicate in `cli.ts`. Risk: medium: voice closures
   capture `this`; do it after 3 so the new modules take routing as input.
6. **`ChannelStore` and transports package: `src/remote/store/`** with the interface beside `RtdbRest`, `MirrorStore`, and a conformance test run against all three implementations (`FakeRtdb`, in-memory mirror, a Catalyst fake).
   Owns `get/set/list/delete/watch/streamHealthy` semantics (what `watch` guarantees, "an event only wakes a pass"). Today the contract is only described in prose in `phone-channel.md`.
7. **Add-on API surface report and narrowing.** Add a test beside `addons-guard.test.ts` that lists every `src/` module add-ons import and fails on a new one, then move the dozen used (`chat-starter`, `transcript`, `question`,
   `model-labels`, `external-hooks`, `observers/process-liveness`) behind `AddonContext.services`. Gives core refactors a visible blast radius. Risk: low for the test, medium for the narrowing (touches 27 add-on files).
8. **Persist nonces.** Small module `NonceLedger` (`seen(nonce, expiresAt)`, file under support dir, bounded to 10 minutes). Closes the restart replay window noted in section 3. Risk: low; do after 1 so it lives in the gate.

Dependencies: 1 before 8; 3 before 4 and 5; 2 independent; 6 independent; 7 independent.

## 7. Open questions for the owner

- Should `conductorSessionId` and `conductorWorkspaceId` stay on the wire for old phone and Mac apps? Recommend: keep the fields as the compatibility emit, but stop reading them in core (use `hostSessionId`),
  and set a removal version once the oldest supported app (iPhone is deferred, so Mac and web only) no longer needs them.
- Telegram help text and Conductor wording: with the Conductor add-on off, should core say "Conductor" at all? Recommend: neutral words ("a chat"); take Conductor naming from the add-on's `rules.label` (already used at `remote-bridge.ts:4632`).
- Should `/snooze` mean the same everywhere? Telegram's `/snooze` is global mute, the card button snoozes one chat, Cliq `snooze` is global. Recommend: command snoozes all, button snoozes one, both rendered as such in help; share the constant.
- Do commands that were verified before a restart need replay protection after one? Recommend: yes, persist nonces for the 10-minute window (candidate 8), because a restart is exactly when the Mac is busiest with the phone reconnecting.
- Are QR/code pairing (`startPairing`, `pairingCode`) still wanted for guests and non-own-account devices? Memory says no QR anywhere; the doc and code keep it for guests. Recommend: confirm, then delete the QR/code path or say plainly in the docs that it is the guest path.
- Is `RtdbRest` for the phone channel itself still a supported production path, or only for Cliq and the voice rendezvous? Recommend: decide which; if the latter, `ChannelStore` consumers should not need `SQUEAK_REMOTE_DATABASE_URL`.
- Rename the Home Assistant "addon" constants and `src/voice/addon-*` to "gateway" (the code already says `checkGatewayAddon`), so "add-on" means only `addons/`. Recommend: yes; pure rename, one commit.
