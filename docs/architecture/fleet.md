# Architecture map: fleet (src/fleet, core, shared, utils, adapters, workflows)

Read-only map of the code as of 2026-11-30 (branch `room/polish`). Line counts are non-test `.ts`. Vocabulary: module,
interface, depth, seam, leakage as in the codebase-design skill. Product words as in GLOSSARY.md (Pond, Duck, Room).

## 1. Purpose

The fleet layer turns "what every chat on this Mac is doing" into one answer the person can act on. It observes Squeak's
own chats (the session host) and, when the external add-ons are on, Claude/Codex transcripts; merges them into
`FleetSession` rows; decides what is working, what needs the person, and what is worth pushing; and serves that as
`/state` plus Telegram/Cliq cards. It also still carries a pile of Mac-machine concerns (keep-awake, fans, hotspot,
usage) that are not about chats. `core/`, `utils/`, `adapters/`, `workflows/`, `shared/` are small helper areas.

## 2. Modules

Sizes: `src/fleet` is 40,464 lines in 170 files (incl. tests); non-test 24,498. The next sections group by concern.

### 2.1 Observers (one source each, independent by design)

- `fleet/observers/*` (claude-transcript 475, codex-rollout 302, squeak-native 243, process-liveness 228,
  claude-cowork 203, tail). Interface: `observe(): ObservedSession[]` (claimed mode takes `{ids}`). Callers: only
  `FleetMonitor.buildSnapshot` (`fleet-monitor.ts:451`). Deep enough: each hides file-tail parsing; fixture-testable.
  `squeak-native.ts` reads the session host's DB directly (`better-sqlite3`), not via the host's HTTP API.
- Add-on observers arrive as `FleetObserver` objects from `src/addons.ts` (`fleet-monitor.ts:23`, `runtime.ts:54`).

### 2.2 Merge pipeline

- `fleet/merge.ts` (285): `mergeObservations`, `applyHookEvents`, `applyLiveness` (`merge.ts:14,155,208`). Joins on the
  agent session id; precedence native > transcript > host row. Deep for its size.
- `fleet/spawn-parents.ts` (277): `applySpawnNesting`, `retireTempRuns`; persists parent map JSON (7-day TTL).
- `fleet/fleet-monitor.ts` (456): `FleetMonitor`, the scheduler (the stages are in `snapshot-stages.ts`, 5.7). Interface callers use: `start/stop`, `refresh`,
  `snapshot`, `ingestHookEvent`, `onSnapshot/onPush/onQuotaAlert`, `requestRefresh`, `rewatch`, plus 4 `set*Source`
  injectors. `buildSnapshot` runs the declared stage list (5.7).
- `fleet/change-watcher.ts` (221): fs.watch with stat-poll fallback, coalescing 250 ms / 600 ms.
- `fleet/active.ts` (~115): `isActiveSession`, `selectActiveSessions`, `newestFirst`, `DEFAULT_RECENTLY_FINISHED_MS`.

### 2.3 Hooks

- `hook-protocol.ts` (107): `normalizeHookPayload`, `stateFromHookEvent`, `classifyNotification`. Small, deep.
- `hook-install.ts` (337), `hooks-setup.ts` (267), `external-hooks.ts` (50): install/merge/remove entries in
  `~/.claude/settings.json` and Codex config; `HooksSetup` is the stateful wrapper; `reconcileExternalHooks` ties it to
  the add-on toggles.
- `hook-ingress.ts` (2,569): the HTTP server. See 2.4; the hook receiver is `handle()` (`:449`) and `dispatch()` (`:2472`).

### 2.4 Daemon HTTP server: `HookIngressServer` (`hook-ingress.ts:364`)

Not only hook ingress: it is the daemon's whole loopback HTTP surface. Routes: `GET /state` (no token, etag, 750 ms body
cache, long-poll `?wait=`, `:2384-2470`), `POST /hook`, and `/control/*`, token-gated by `x-squeak-token` (`:15-17`,
`timingSafeEqual` at `:2532`). `handleControl` runs `:539-2384` (about 1,850 lines, 40 inline
`(request.url ?? "").split("?")[0] === "/control/..."` branches, 23 body-read sites). Its interface type
`IngressControl` (`:57-~340`, ~280 lines of optional callbacks) is wider than most modules' implementations: shallow.
Control areas inside: cloud, remote account, chats/workspaces, models, flags, power, heat, keep-awake, hotspot, hands,
usage, Claude accounts, notify, send-default, presets, voice (preview, natural setup, gateway pair/approve/claim),
Telegram avatar, Cliq. Callers: `runtime.ts:153` constructs it; `squeak/app.ts` supplies `IngressControl` via `setControl`.

### 2.5 /state assembly: `runtime.ts` (403)

- `createFleetRuntime` wires monitor, store, ingress, readers (`runtime.ts:130-200`).
- `serializeState` (`:309`) and `serializeSession` (`:213`) build the `/state` JSON. Computed fields: `stalled`,
  `looping`, `source` (`sourceOf`, `:296`), `originLabel`, `replyTarget`, `distinctTitle`, `duck`, `pondStatus`, `others`
  (cap 80), `archived` (cap 500), `attention`. Host-specific top-level fields arrive through `stateFields` from add-ons
  (`app.ts:551`). `AwakeView` (`runtime.ts:10-35`) is the awake/power/heat sub-document.
- `status-rollup.ts` (40) + `pond-status.ts` (15) + `pond-counts.ts` (26) + `needs-you.ts` (62): rollup per pond.
  `needs-you.ts` states itself as "the one rule" (`needs-you.ts:1-14`); see Leaks 5.1.
- Deep: `rollupStatus`, `needsYouReason`. Shallow: `serializeState` takes 8 positional args.

### 2.6 Attention, push, stalls

- `attention.ts` (207): `classifyAttentions`, `shouldPush`, `isStalled`, `isLooping`, `scoreAttention`, `sortAttention`;
  constants `STALLED_AFTER_MS` (10 min model, 5 min api, `:61`), `PUSH_KINDS`, `DEFAULT_CONTEXT_PRESSURE_PERCENT`.
- `looping.ts` (168), `work-split.ts`, `background-work.ts` (246), `codex-subagents.ts` (249), `subagent-activity.ts` (170),
  `ducklings.ts` (137): transcript-derived annotations (looping, background tasks, subagents).
- `duck-mood.ts` (83): `deriveDuckState` for the menu-bar duck.
- `question.ts`/`pending-question.ts`/`choices.ts`/`ask-format.ts`: detect "ends on a question" and parse A/B choices.
- Callers: monitor (classify), app/controller (pushes), runtime (serialize), `voice/chat-brief.ts`, `remote-bridge.ts`.

### 2.7 Replying

- `fleet-controller.ts` (1,038): `FleetController`, Telegram radar, cards, callbacks, diffs, replies; helper predicates
  `canReplyFromCard`, `canTakeMessageNow`, `canAnswerSession`, `nativeDecisionFor` (`:948-1022`). Built at
  `squeak/app.ts:1205`. Mixed concerns: Telegram rendering, reply routing, approval decisions, diff paging, store writes.
- `reply-router.ts` (249), `reply-types.ts`, `native-reply.ts`, `answer.ts`, `answer-command.ts`, `terminal-reply.ts`
  (423), `terminal-process.ts`, `terminal-screen.ts`, `terminal-addon-replier.ts`: choose Squeak-native, add-on, or
  Terminal replier by key prefix. `ReplyOutcome` union is the interface.
- `radar.ts` (721): Telegram text/keyboard rendering (`renderRadar`, `renderAttentionCard`, `attentionCardKeyboard`)
  plus label helpers (`sessionLabel`, `streamName`, `originLabel`) reused by `/state`.
- `card-text.ts`, `diff-view.ts` (390), `git-state.ts` (231): what changed on disk for a card; `GitStateReader` shells to git.

### 2.8 Persistence: `fleet-store.ts` (483)

`FleetStore` on `bridge.db` (own connection): tables `fleet_snapshot`, `fleet_review`, `fleet_notification`,
`fleet_radar`, `fleet_handle` (64-byte callback aliases), `fleet_quota_alert`, `fleet_reply_target`, `fleet_mute` (`fleet-store.ts`;
`cliq_card`, `cliq_pending`, `cliq_seen` are `CliqStore`'s, `src/cliq/cliq-store.ts`, same file and connection). Plus JSON files: `archived-sessions.ts` (v1 doc),
`spawn-parents.ts`, `notify-settings.ts`, `chat-presets.ts`, `send-default.ts`, `power-mode.ts`, claude accounts dir.

### 2.9 Phone / Pond view

- `native-phone.ts` (939): `NativePhone implements RemoteNative`; builds `PhonePond`, `PhoneFlock*` views from the
  `PondDirectory`, talks to the session host over `native/client`, `searchableText` from `native/store`. This is
  phone-channel/Pond logic living in `fleet/`; its consumer is `src/remote/`.
- `project-inference.ts` (229), `repo-identity.ts`, `room-moments.ts` (249), `window-tabs.ts` (206), `chat-presets.ts`,
  `chat-models.ts`, `model-labels.ts`, `chat-setup.ts`, `chat-starter.ts`, `new-chat.ts`, `phone-attachments.ts`.

### 2.10 Mac machine concerns (not about chats)

- Keep-awake: `awake-session.ts` (649), `awake-backstop.ts`, `caffeinate.ts`, `lid-actions.ts` (512), `lid-sleep.ts`
  (360), `power-monitor.ts`, `power-mode.ts`, `user-idle.ts`, `mac-controls.ts` (528), `hotspot.ts` (612), `heat.ts`
  (532). About 4,000 lines; reached through `/control/power*`, `/control/keep-awake*`, `/control/hotspot`, `AwakeView`.
- Usage and cost: `usage-stats.ts` (627), `claude-usage-api.ts`, `claude-limits*.ts`, `claude-credentials.ts`,
  `claude-accounts.ts`, `claude-cost.ts`, `claude-pricing.ts`, `codex-usage.ts`: about 2,700 lines.
- `assistant.ts` (455): a spawned Codex helper, imports `buildCodexChildEnv` from `adapters/`.
- `hands.ts`, `hands-grants.ts`: Squeak Hands (macOS permissions helper) grants.

### 2.11 Small areas

- `src/core/repository.ts` (13): `normalizeRemoteUrl`; callers `fleet/project-inference.ts:6`, `fleet/repo-identity.ts:4`.
  The whole `core/` directory is one function.
- `src/workflows/types.ts` (27): `WorkflowStatus`/`WorkflowProgress`, carried opaque through `FleetSession` (`fleet/types.ts:13`);
  the RasanAI add-on owns meaning. Pure types, correct seam.
- `src/shared/` (613): `pond-policy.ts` (264, ADR 0006, pure `decide(actor, action, ctx, policy)`), `shapes.ts`, `box.ts`,
  `member-box.ts`, `encoding.ts`: shared by daemon and web (WebCrypto). Deep (`decide`), no leaks seen.
- `src/utils/` (312): `tg-format.ts` (Markdown to Telegram HTML, `splitMarkdown`; used by telegram, cliq, controller, app),
  `logger.ts`, `telegram-command.ts` (5 lines), `workspace-priority.ts` (70) and `branch-name.ts` (35).
- `src/adapters/` (1,050): `claude-code.ts` (582) and `codex-app-server.ts` (468): Conductor-era agent drivers.

## 3. Data and state

- Sources of truth: session host DB (`nativeDbPath`, read by `squeak-native.ts`, written by `src/native/`); Claude
  transcripts and Codex rollouts (read-only, claimed mode unless add-on on); hook events (in-memory
  `hookEvents` map in the monitor, `fleet-monitor.ts`: "Latest hook report per agent session id"); process table.
- Derived and persisted by fleet: `bridge.db` tables above (writer: `FleetStore`, via monitor `recordState` and controller;
  readers: monitor, controller, `cliq/channel.ts:256,293,344,445`); archive JSON; spawn parents JSON; notify settings JSON.
- In-memory caches: monitor `latest` snapshot, `/state` body cache 750 ms with etag (`hook-ingress.ts:2384`),
  last-message cache keyed `key|lastActivityAt`, background-work reads, `handsGrants` 2 s cache.
- Copies: `FleetSession.state` is a copy of host status after mapping; `conductorSessionId` duplicates `hostSessionId`.
  The `/state` `attention` list is a copy of the monitor's; Swift and web re-derive "needs you" (Leaks 5.1).
- Secrets: hook token file (`tokenPath`, mode 0600, `ensureToken` `:376`); credentials read from the keychain/file in
  `claude-credentials.ts`.

## 4. Seams

- Hooks to daemon: `POST /hook` with `x-squeak-token`, `x-squeak-agent`, `x-squeak-hook-pid` (`hook-ingress.ts:15-17`);
  the daemon decides state from the event (`hook-protocol.ts:49`); scripts only forward.
- Daemon to surfaces: `GET /state` (unauthenticated, loopback, no CORS), long-poll etag; `/control/*` token-gated. Mac
  app, web and iPhone (through `RemoteBridge`) draw it. Computed fields from `serializeState`.
- Fleet to add-ons: `FleetObserver` (observe, resolve, hostId, rules), `AddonReplier`, `AddonRoute`, `stateFields`,
  `liveness`, `watchSpecs` (all types from `src/addons.ts`). `src/` imports only types from it (verified: no `addons/`
  import in fleet; only `../addons.js` type imports, `fleet-monitor.ts:23`, `hook-ingress.ts:10`, `reply-router.ts:5`,
  `runtime.ts:54`, `terminal-addon-replier.ts:1`).
- Fleet to session host: `native/client.ts` (`NativeHostError`, `NATIVE_HOST_DOWN`), plus a direct DB open in
  `squeak-native.ts` and `native-phone.ts`.
- Fleet to phone channel: `remote/remote-bridge.ts` consumes `FleetMonitor` snapshots and `needsYou()`
  (`remote-bridge.ts:2290,5767`); `NativePhone` implements the `RemoteNative` interface in the same file family.
- Fleet to Telegram/Cliq: `FleetController` and `radar.ts` render; `cliq/channel.ts` reads `cliq_*` tables through `FleetStore`.
- Add-on to core helpers: `addons/conductor` imports `src/adapters/*`, `src/utils/branch-name.ts`,
  `src/utils/workspace-priority.ts` (`registry.ts:18-19`).

## 5. Leaks

### 5.1 "Needs you" is decided in at least four places

- `fleet/types.ts:54` `needsYou()` (blocked, finished-with-ask, looping) vs `fleet/needs-you.ts:35` `needsYouReason()`
  (adds stalled and unseen failure; documented as "the one rule", `needs-you.ts:1`). They disagree on failures and stalls.
- `needsYou()` callers: `duck-mood.ts:41`, `radar.ts:41,237,238`, `remote-bridge.ts:2290,5767`. `needsYouReason` callers:
  `status-rollup.ts:31`, `native/room.ts:1190`, `native/host.ts:772`. So the phone's per-chat `needsYou` flag
  (`remote-bridge.ts:2290`) does not match the pond rollup that counts failures.
- `attention.ts` also classifies kinds (approval, question, looping, stalled, context) independently
  (`classifyAttentions`, `:99`): a third copy of the same taxonomy.
- Surfaces re-derive: `macos/.../Ponds/PondGlance.swift:65` (`f.looping ? .needsYou : PondThreadState(f.state)`) and `awaiting_approval`
  literals in 11 Mac and 9 iOS Swift sources (grep `awaiting_approval`). That breaks "Surfaces decide nothing".
- `isLooping` (`attention.ts:84`) is a pass-through to `isLoopingSession` (`types.ts:63`); logic lives in a types file.

### 5.2 `hook-ingress.ts` is a god file under a misleading name

- 2,569 lines: hook receiver, `/state` server, ~35 control routes, voice gateway pairing, Cliq routes, power/heat/hotspot
  routes, account link; 40 duplicated `(request.url ?? "").split("?")[0] ===` branches, 23 body-read sites, one 280-line
  `IngressControl` interface. Already flagged in `docs/agents/cleanup.md:25`. Route handlers duplicate
  method check, token check, body parse, size cap, error shape every time; nothing enforces "token-gated" per route except
  discipline (AGENTS.md: control routes must be token-gated).
- Hook ingress is the only module whose failure must never block an agent; it shares a process, a class and a switch
  statement with voice and account routes.

### 5.3 Conductor vocabulary in the core model

- `conductor` appears in the non-test fleet source 150+ times; `merge.ts` alone 55 (`merge.ts:50-123`: a variable named
  `conductor` that is any host row via `pickHost`), `types.ts` 29, `fleet-controller.ts` 35. Fields `conductorSessionId`
  and `conductorWorkspaceId` are on `ObservedSession` and `/state` (`runtime.ts:239`), 67 occurrences across `src/`, next to
  the newer `hostSessionId`/`hostWorkspaceId`: same concept, two names.
- `radar.ts`, `reply-types.ts`, `window-tabs.ts`, `active.ts` all mention Conductor semantic cases (headless `sdk`
  origin, "unclaimed headless", helper runs under Conductor roots, `active.ts:106`) although the Conductor add-on owns it.
- `replyTarget` on `/state` is the Conductor session id when present (`runtime.ts:244-248`): the surface address is a
  host-specific id.

### 5.4 Machine control and usage live in the fleet folder

- About 4,000 lines of keep-awake/heat/hotspot/power and 2,700 lines of usage/cost have no dependency on `FleetSession`;
  they reach surfaces through the fleet's `/state` (`AwakeView`, `runtime.ts:10`) and ingress routes. `serializeState`
  hand-flattens `awake` into 12 top-level keys (`runtime.ts:340-360`).
- `native-phone.ts` (939 lines) is phone-channel Pond logic (`phonePondsOf`, `PhoneFlock*`) inside fleet; it opens the
  host DB itself and imports `native/store.ts`.
- `radar.ts` mixes presentation text (Telegram) and shared naming (`sessionLabel`) that `/state` also uses.

### 5.5 Duplicated or competing derivations

- Active/recent window: `DEFAULT_RECENTLY_FINISHED_MS` (`active.ts:11`) is mirrored in Swift (`ConductorStatus`, `SessionOrdering`,
  per `docs/agents/fleet.md`). Not deleted when the Mac moved to native sessions.
- Two atomic JSON writers: `writeFileAtomic` (`lid-sleep.ts`), `writeJsonObject` (`hook-install.ts:218`), and eight
  hand-rolled `writeFileSync(temp)` + rename blocks (`notify-settings.ts:341`, `chat-presets.ts:279`,
  `archived-sessions.ts:109`, `spawn-parents.ts:141`, `send-default.ts:61`, `power-mode.ts:210`).
- Duck state: `deriveDuckState` (`duck-mood.ts`) and `radar.ts` both count "working" and "done" using `needsYou`.
- Pond membership by session: `pondIdOf` is injected into `serializeState`, `ProjectInference.infer` is a second
  placement guess (`project-inference.ts`; sources native/remote/folder/corrected) for the same fact.

### 5.6 Dead or add-on-only code in core

- `src/utils/workspace-priority.ts` (70) and `src/utils/branch-name.ts` (35): only importer outside tests is
  `addons/conductor/registry.ts:18-19`. They are Conductor-add-on logic placed in core.
- `src/adapters/claude-code.ts` (582): `ClaudeCodeAdapter` imported only by `addons/conductor/index.ts:4`; only the 20-line
  `toClaudeCliModel` is used by core (`native/claude-runner.ts:6`). `CodexAppServerAdapter` is used by `native/host.ts:16`,
  so `adapters/codex-app-server.ts` is live; the Claude adapter is not.
- `src/core/` is one 13-line function in a directory named like a module boundary.
- `src/utils/telegram-command.ts` (5 lines, one use at `squeak/app.ts:169`).
- `FleetStore` has a `cliq_*` section (3 tables, `fleet-store.ts:96-115`): a channel's private data in the fleet store.

### 5.7 Pipeline ordering is declared (05.14)

`FleetMonitor.buildSnapshot` used to be a nine-deep nested call whose order lived in comments. It is now a declared
list in `src/fleet/snapshot-stages.ts`: `Stage { name, needs?, run(ctx) }` over a small mutable `SnapshotContext`, run in
list order by `runStages`; `validateStages` (called in the monitor's constructor) throws unless every `needs` names an
EARLIER stage, so reordering `retire-temp` ahead of `alive` fails at construction (tested). Stages, in order, with
`needs`: `observe`; `read-processes`; `merge` [observe]; `resolve-host` [merge, read-processes]; `hook-events`
[resolve-host]; `nest-spawned` [hook-events]; `alive` [nest-spawned, read-processes]; `hold-terminal-helpers` [alive];
`retire-temp` [alive, hold-terminal-helpers]; `archived` [retire-temp]; `annotate` [archived]; `asks` [annotate];
`attention` [asks]; `prune-snapshots` [attention]; `git` [attention, prune-snapshots]; `cost` [git]; `push` [cost];
`quota`; `assemble` [cost, quota]. Stage bodies reach the monitor through a narrow `StageHost` (deps, clock, hook events,
caches, `emitPush`, `checkQuotaAlerts`), so `FleetMonitor` keeps only scheduling, watching and listeners
(878 to 456 lines). `fleet-monitor-stages.test.ts` pins the whole snapshot from a fixed fixture.

## 6. Deepening candidates (ranked)

1. **One `needs-you` module and a single `/state.needsYou` field.** Owns: reason per session (`needsYouReason` plus kind
   taxonomy from `classifyAttentions`), `isLooping`, `isStalled`, failure window. Interface: `attentionOf(session, nowMs):
{ reason, since, push } | null`. Delete `types.ts:needsYou`, `isLoopingSession` duplicate, the second taxonomy in
   `attention.ts`; radar, duck-mood, remote-bridge and rollup call it. Emit it per row in `serializeSession`, so Swift and
   web stop re-deriving (`PondGlance.swift:65`). Tests: one table test of every state x ask x loop x stall x error age.
   Risk: Telegram push kinds and phone flags will change where the two rules disagreed; needs owner's call (7.1).
   Prerequisite for 2 and 3.
2. **Split `hook-ingress.ts` into a small router plus route modules.** `HookIngress` (hook + `/state`, nothing else) and
   `ControlRouter` with `route(method, path, {auth: "token"|"none", schema}, handler)` registered per area
   (`control/voice.ts`, `control/power.ts`, `control/accounts.ts`...). Auth, body cap, JSON parse and error shape are
   written once and token-gating becomes a property of registration, testable by iterating the routes. Replaces the
   `IngressControl` mega-interface with per-area interfaces. Risk: low-medium (mechanical); each route keeps its test.
3. **`StateAssembler`: the `/state` document as one module.** Takes a monitor snapshot plus named providers (awake,
   usage, add-on fields, project/pond placement) and returns the document and etag; the 750 ms cache and `wait` live
   beside it. Replace `serializeState`'s 8 positional args with a providers object; nest awake as `awake{...}` while
   keeping legacy flat keys behind an adapter. Tests: golden JSON against fixtures, shared with the Swift suite.
4. **Rename the host seam: remove `conductor*` from the core model.** `ObservedSession` keeps `hostSessionId`,
   `hostWorkspaceId`; `merge.ts` calls the row "host". `conductorSessionId` stays only as an add-on-provided alias on the
   wire until clients migrate. Deletes ~60 duplicated names; makes "core must build with `addons/` deleted" literal.
   Risk: wire-shape change; follows the phone-channel fixture rule (Swift and Node suites).
5. **Move machine control out: `src/machine/` (awake, lid, heat, hotspot, power, mac-controls) and `src/usage/`.**
   Each exposes `{ state(), settings(), apply(...) }` and a control module from candidate 2. `fleet/` then holds only
   observe, merge, attention, push, replying. Large but mechanical; reduces `fleet/` by about 6,700 lines.
6. **(Done, 05.14.) Explicit pipeline in `FleetMonitor`.** `const stages: Stage[]` with named ordering requirements (`needs: ["alive"]`),
   so tests can run any prefix. Candidate for a `SnapshotBuilder` that the monitor only schedules.
7. **Move add-on-only helpers into `addons/conductor/`:** `workspace-priority.ts`, `branch-name.ts`, `ClaudeCodeAdapter`
   (keep `toClaudeCliModel` in `native/`), and `normalizeRemoteUrl` into `flotilla/` or `fleet/repo-identity.ts` (drop `core/`).
   Smallest, safest first step; no dependencies.
8. **One `writeJsonAtomic(file, value, mode)`** in `utils/`, replacing the 8 hand-rolled copies. Trivial; independent.

Order: 7 and 8 (quick), then 1, 2, 3, then 4, then 5 and 6.

## 7. Open questions for the owner

1. Should failures and stalls count as "needs you" on every surface (the phone flag and Telegram radar today exclude
   failures, `types.ts:54`)? Recommend yes: failures and stalls count everywhere, with the 24 h unseen-failure window of
   `needs-you.ts:19`; Telegram pushes stay limited to `PUSH_KINDS`.
2. Do external-session features (Terminal replier, Cowork, process liveness) stay in core `fleet/` while the add-ons are off
   for everyone? Recommend moving them behind the add-on seam when candidate 4 lands (`terminal-addon-replier.ts` already half-moved).
3. Can `conductorSessionId`/`conductorWorkspaceId` leave `/state` and the phone shape? Recommend a deprecation
   window: add `hostSessionId` everywhere, keep the old names for one release, then drop.
4. Is `ClaudeCodeAdapter` (582 lines) still needed by anything but the Conductor add-on? Recommend moving it into
   the add-on; keep only the model alias function.
5. Should keep-awake, heat, hotspot and usage stay as Squeak features at all, and under which name? Recommend keep, but as
   `machine` and `usage` areas, not "fleet".
6. Is the Cliq card store (`cliq_*` tables in `bridge.db` via `FleetStore`) meant to stay in the fleet store?
   Recommend move to `cliq/` with its own store; no behaviour change.
7. Is Telegram radar (`radar.ts` 721, `FleetController` 1,038) still a first-class surface? If Telegram and Cliq are
   secondary, their rendering could shrink the fleet core by about 2,000 lines. Recommend keep, but isolate under `src/telegram/`.
