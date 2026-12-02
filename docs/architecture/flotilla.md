# Architecture map: src/flotilla/ and src/cloud/

Mapped 2026-11-30 from the tree as it is. Read-only study; nothing here is a change. Line counts exclude tests and
test fixtures unless stated (`src/flotilla` has 42 test files, about 10.7k lines of tests; `service.ts` alone is 5,215
lines, which `docs/agents/cleanup.md:21` still lists as 4,491).

## 1. Purpose

Flotilla is where a **Pond** becomes shared: the per-Mac registry of Ponds (every project is a local Pond), the
**Members** and their roles, email **invites** through the relay, the **Pond policy** (`reachDucks`, `startDucks`), the
**Room** and **Tasks** reaching Members as sealed documents, shared threads and their commands, and **PondEnding**
(delete, leave, forget, share). `src/cloud/` is the transport underneath: which relay/store a Mac talks to, the
hosted sign-in that provisions a Mac key, the change feed, live notices, and the `x-squeak-client` version gate.

The Owner's Mac is the authority for content; the relay is the authority for people (ADR 0004, 0005).

## 2. Modules

### 2.1 `service.ts` (5,215): `FlotillaService` — the god object

- Owns, in one class (`service.ts:614`, about 200 methods), at least eleven concerns: Pond registry and `ponds.json`
  (`newPond` 1195, `ensureLocalPond` 1240, `publish` 1254); identity and account naming (`identity` 803, `updateOwnProfile`
  841); members and roles (`members` 1184, `changeRole` 2699, `removeMember` 1987); invites over the relay
  (`inviteEmails` 1660 ... `joinInvitation` 1804, `openToJoined` 1891); device adoption and account index
  (`adoptDeviceRequests` 2125, `syncAccountPonds` 2387, `reconcileAccountIndex` 2090); key distribution and rotation
  (`sendKeyTo` 1934, `rotateKey` 2974, `syncKeys` 3206); the refresh/watch/backoff scheduler (`refresh` 3035, `watch`
  3263, `schedule` 3345, `backOff` 3372, `onNotice` 3331); thread read model (`view` 3507, `liveView` 3598, `threadsOf`
  3423); `roomPort` (3860, a 230-line closure adapter for `RoomSync`); thread publish and command intake (`publishEvents`
  4205, `processCommands` 4984, `commandRefusal` 5037); diffs and artifacts (`requestDiff` 4330, `requestArtifacts` 4412,
  `artifactsResult` 4521); the Owner's approval queue for Member-asked Ducks (`receiveStart` 4802, `takeStart`
  4864, `declineStart` 4892, `applyMemberAct` 4735); the start-clean migration (`startClean` 5113).
- Interface: the class is the public surface. Callers use `index.ts`'s `Flotilla` wrapper, `mount.ts` routes, the
  bridge and `RoomSync`; none of them can use less than the whole class. It also emits events (`pass`, `line`, `departed`,
  `wiped`) consumed by `RoomSync.start` (`room-sync.ts:396`).
- Verdict: shallow in the worst way. A huge implementation behind an interface as wide as the implementation (about 110
  public methods), with a `private` boundary that no test respects. Parts are already deep modules that were carved out
  (PondEnding, pond-people, connection); the rest still shares one `LocalPond` record and one set of Maps.
- Quirk: nine "write" methods are wrapped after the class body by monkey-patching `FlotillaService.prototype`
  (`service.ts:5190-5215`, list `WRITES`) to translate the 503 `CLOUD_DOWN` into `OFFLINE_WRITE`. A decorator hiding in
  the module tail; `guard`/`within` (738, 774) already do similar work for reads.

### 2.2 `types.ts` (745): wire and stored shapes

- `Role`, `MemberDoc`, `MemberDevice`, `PondThread`, `ThreadEvent`, `Ripple`, `CommandDoc`, size caps (`MAX_*`,
  `START_PER_HOUR` 375, `ARTIFACT_FETCH_PER_HOUR` 287), `FlotillaError`, and the strict readers (`readMemberAct`, ...).
- Shallow by nature (a type module), but it mixes constants for rate limits, caps and error classes with shapes.
  Used by everything in the folder; the Mac/web/iPhone copies live elsewhere (see Leaks 5.4).

### 2.3 `permissions.ts` (22) over `src/shared/pond-policy.ts` (264): the Pond policy

- `decide(actor, action, ctx, policy)` is pure and shared with the web (ADR 0006); `canMap` builds `me.can`;
  `memberPolicyView`, `readPolicy`, `effectivePolicy`. `permissions.ts` re-exports it and adds the old `Caps` / `capsOf(role)`
  (`permissions.ts:19`) that older clients still read.
- Callers: `service.ts` (`allow` 1071, `actorOf` 1053, `memberActor` 1057, `policyOf` 1066, `adoptPolicy` 2609),
  `room-sync.ts` through `RoomPort.can`. Deep: small interface (one function plus the map), lots of cases behind it.
  It is the best module in the area. Its weakness is who is allowed to skip it (5.1).

### 2.3b `pond-registry.ts` (`PondRegistry`, 05.9, split 1 of `FlotillaService`)

- Owns the local Ponds map and `ponds.json` (load with the `readPondLocation` repair, `get`/`all`/`set`/`remove`/`save`,
  `ofProject`/`findOfProject`), the leave skips (`leftUntil`: `skipLeft`, `unskipLeft`, `clearLeft`, `pruneLeft`) and
  `snapshot.json` (`snapshot`, `snapshotIds`, `remember`, `forgetSnapshot`). It decides nothing about a Pond.
- `FlotillaService` keeps its public methods and delegates through `this.registry`; the private `pondsFile` getter stays only
  for tests that write a stored record. Pinned by `pond-registry.test.ts`. Left in `service.ts` for 05.10b/05.11: standing,
  members, threads, views, account sync, the `WRITES` prototype patch.

### 2.3c `invites.ts` (`Invites`, 05.10, split 2 of `FlotillaService`)

- Owns both sides of the relay's invite record: the owner's `prepareFirstInvite`, `inviteEmails`, `people`, `resendInvite`,
  `withdrawInvite`, `inviteAgain`, the Room's join/decline lines (`tellInvites`, `syncInvites`, `AnnouncedInvites`), and the
  invited person's `invitations`/`invitationsRead`/`invitationsChanged`, `joinInvitation`, `declineInvitation`, the
  Connecting rows and the joined-but-not-yet-Members map (`joining`, read by `adoptDeviceRequests`).
- It reaches nothing through `this`: `InvitesHost` (`invites.ts`) is the explicit list of what it asks of the service (the
  relay port, clock, `changed`, the `PondRegistry`, `activePond`, the owner check, `view`/`members`, `share`, `ripple`,
  `indexAccounts`, `summary`, `forgetPond`, the account-sync nudge). `FlotillaService` keeps every public name and delegates.
- Pinned by `invites.test.ts` (the facade), `people-invites.test.ts` (owner side) and `invitee.test.ts` (invited side).

### 2.3d `membership.ts` (`Membership`, 05.10b, split 3 of `FlotillaService`)

- Owns who is in a Pond and the keys that say so: `removeMember`, `removeDevice`, `removeOwnDevice`, `removeAndRotate` (one
  removal per member at a time, `isRemoving`), `applyAccountGone`, `changeRole`, `leave`, `rotateKey`/`rotate` (the key
  version bump and who gets it), `tokenFor`, `sendKeyTo`/`sendKeyToDevice`/`sendRemoval`, `renewTokens`, `revokeToken`, and the
  Owner's pass over device requests and the web's people notes (`adoptDeviceRequests`, `applyPeopleNote`, `dropAccountDevice`).
- It reaches nothing through `this`: `MembershipHost` (`membership.ts`) lists what it asks of the service (relay port, identity,
  clock, `emit`, `PondEnding`, the device-add quota, `Invites.joining`/`told`, `activePond`/`allow`/`standing`/`members`,
  the store, `writeMember`/`put`/`ripple`/`save`, `settleIndex`/`indexAccounts`/`ownAccountId`, `deletePond`, `queueForOwner`,
  `forgetPond`). `FlotillaService` keeps every public name as a real prototype method (guarded by `offlineWrite`, 2.3g) plus the private `tokenFor`/`sendKeyTo`/`adoptDeviceRequests` that tests reach.
- Pinned by `membership.test.ts` (written before the move), `leave-remove.test.ts`, `roles.test.ts`, `offline-rotate.test.ts`,
  `account-members.relay.test.ts` and `service.test.ts`. Left in `service.ts` for 05.11: the `WRITES` patch, the account
  index (`indexAccounts`, `settleIndex`, `reconcileAccountIndex`, `ownAccountId`), Sync, ThreadHub, StartQueue.

### 2.3e `start-queue.ts` (`StartQueue`, 05.11a, split 4 of `FlotillaService`)

- Owns the Members' asks to the Owner's Mac: `requestStart`, `askOwner`/`withdrawAsk`, `queueForOwner` (the sealed `rposts`
  queue), `applyQueuedActs`/`applyMemberAct`, `receiveStart`/`receiveAsk`, the Owner's open requests (`takeStart`,
  `restoreStart`, `declineStart`, `settleRequest`, `answerRequest`, `replayRequest`, `ownerRequests`), the Member's own
  "Waiting" rows (`requestsView`, `noteAllowed`, `noteAnswered`), the idempotency helpers (`dedupe`, `keySeen`), the start-slot
  quota and the bridge's `setOwnerStarter`/`setReplayer`.
- `StartQueueHost` lists what it asks back (clock, identity, registry, ledger, `activePond`/`allow`/`standing`, the store and
  signed reads, `put`, `ripple`, `setPolicy`, the guarded `removeDevice`, `removeAndRotate`). Pinned by `start-answer.test.ts`,
  `roles.test.ts`, `shared-diff-start.test.ts` and the e2e rig. Tests that poked `ownerStarter`/`startRequest` now go through
  `setOwnerStarter` / `service.startQueue`.

### 2.3f `thread-hub.ts` (`ThreadHub`, 05.11b, split 5 of `FlotillaService`)

- Owns the Pond's Ducks as a Mac serves and reads them: the read model (`threadsOf`, `threads`, `view`, `idleView`, `staleView`,
  `readView`, `liveView`, `rippleView`), the thread and event documents (`publishThread`, `updateThread`, `noteParticipant`,
  `setThreadPrivate`, `allocSeq`, `publishEvents`, `readEvents`), the commands, diffs and files a member asks for
  (`sendCommand`/`sendCommandTo`, `requestDiff`, `publishDiffResult`, `diffResult`, `requestArtifacts`, `artifactFile`...)
  and the starter's side (`processCommands`, `drainCommands`, `verifyCommand`, `commandRefusal`). The download map, the
  command chains and the file quota moved with it (`forgetDownloads` for `wipeLocalCopy`).
- `ThreadHubHost` is the 40-odd things it asks back (the largest host: the view reads members, policy, summary rows, holds,
  connection and the membership's `rotate`). `PondThread` and `readThread` are untouched. `REMOTE_NO_CODE`, `VIEWERS_READ`,
  `noMessageWithoutAsking` moved here and are re-exported by `service.ts`. Left in `service.ts`: `roomPort` (the Room's port),
  `setPresence`, `ripple`, holds (`hold`, `releaseHold`, `heldBy`), the pond list and `summary`.

### 2.3g `sync.ts` (`Sync`) and `writes.ts`, 05.11c

- `Sync` owns how a Mac keeps its Ponds in step with the relay: `syncAccountPonds`, `refresh` (pending and active passes),
  `refreshMemberNames`, `syncKeys`, `watch`/`onNotice`, `start`/`stop`, `schedule`/`wake`/`backOff`/`pass`, the five-minute
  counters (`takeStats`, `backoffLeft`) and their maps (`watches`, `wakeTimers`, `backoffs`...). `SyncHost` lists what it asks
  back. `FlotillaService` keeps `pendingWake`/`indexChecks` (the list's `refreshSoon` and the account index use them).
- `writes.ts` replaces the loop at the end of `service.ts` that patched nine prototype methods (`WRITES`). `offlineWrite(work)`
  turns a 503 `CLOUD_DOWN` into the one `OFFLINE_WRITE` sentence and passes every other error through; `removeMember`,
  `removeDevice`, `changeRole`, `leave`, `rotateKey` (to `Membership`), `sendCommandTo` (to `ThreadHub`), and `renamePond`,
  `deletePond`, `hold` (bodies renamed `...Now`) call it themselves, so each stays a real, async-safe prototype method.
  Pinned by `writes-guard.test.ts` (written before the change). The shared sentences (`CLOUD_DOWN`, `OFFLINE_WRITE`,
  `ACCESS_ENDED`, `WAITING_FOR_KEY`, `OWN_THREADS_OFF`) live in `sentences.ts`; `service.ts` re-exports the public ones.

### 2.4 `pond-ending.ts` (324): `PondEnding`

- One module for every way a relationship with a Pond ends, plus `share` (`pond-ending.ts:1-20`). Interface:
  `offerFor(facts)` (116), `end(pondId, kind)`, `removeMember`, `share`, `sharing`. Steps are named and idempotent
  (`PLANS`, line 32), recorded in `ponds.json` under `ending`, and the service supplies each step through `EndingPort`
  (`service.ts:2792 endingPort`, `runEndStep` 2843).
- Deep and good: surfaces draw `EndOffer` and never choose local versus shared. Callers: `service.ts` (`end` 2766,
  `endOffer` 2773, `share` 2778), `mount.ts` routes `end`, `sharing`, `share`, `leave`, `forget`, `delete`.
- It stops short: the port implementation is still 160 lines in the service, so the module cannot be tested without
  a `FlotillaService`.

### 2.5 `pond-people.ts` (127), `invites-port.ts` (311), `relay.ts` (288): people and relay

- `pond-people.ts`: `buildPeople(members, invites)` joins members and invite records into one `PeopleView`; `owedLines`
  and `AnnouncedInvites` decide which invite changes the Room says out loud. `POND_CAP = 10` (line 9). Deep, pure.
- `invites-port.ts`: `PondInvites` port plus `HttpPondInvites`; `readInvite` / `readInvitation` strict readers;
  `InviteRefused`. The relay's invite record is the only source of an invite's state.
- `relay.ts`: `PondRelay` port, `HttpPondRelay`, `IssuedToken` (`join` | `member` | `guest`), account index calls,
  `RelayRefused`. Shallow-ish HTTP adapters, correct as seams (they are the relay boundary).

### 2.6 `room-sync.ts` (984): the Room and Tasks across Members

- `RoomSync` (377). Owner side: `publish(pondId)` (634) writes posts as sealed `room` and `rtasks` documents, `drain`
  (550) ingests `rposts` (Members' queued asks) in the cloud's order. Member side: `page(pondId, opts)` (740) reads a
  page, `makeTask` (960), `blob` (940), `watch` (977). `RoomPort` (60) is the seam to the service: 18 members.
- Owns its own rate limit (`takeSlot` 531, `ROOM_MEMBER_POSTS_PER_HOUR = 60`, line 36) and in-memory
  `published` / `inboxPosts` / `slots` maps. The strict readers (`readRoomDoc` 166, `readInboxDoc` 212,
  `readRoomTaskDoc` 237) and the builders (`roomDocOf` 263, `taskDocOf` 331) live here too.
- It imports `Room`, `RoomTasks`, `Role`-aware policy and `NativeStore` from `src/native/` (6+6 imports). The Room is
  native; its sync to Members is flotilla. The decider (ADR 0001) is in `src/native/room-tasks.ts:873` and
  `src/native/decider.ts`, not here. Medium depth: three jobs (owner publish, member read, owner drain) in one class.

### 2.7 `bridge.ts` (798): `FlotillaBridge`

- Turns a Duck's host events into a shared thread's `ThreadEvent`s, and a Member's `CommandDoc` into host calls
  through `HostPort` (36, 17 members). Uses `Normalizer` (`normalize.ts`, 121). Callers: `index.ts`, `mount.ts`.
- Reasonably deep for what it does, with one leak: `HostPort` lets the bridge send as the Member and set
  `setGuestTurn` (nothing is auto-allowed), a rule living on the host side of the port.

### 2.8 `mount.ts` (671): `FlotillaRoutes`

- `/native/ponds/*` HTTP routes: about 45 `if (parts...)` branches (`mount.ts:88-586`) with `exact()` strict bodies
  (line 56). It also contains thread-start logic: `b === "threads"` POST (334-395) picks `own` vs `shared`, calls
  `startOwn` (and, until 22.6, `startInProject`, now `ChatStarter.startInPond`), handles `work split`, `NEW_THREAD_MODE` (line 6), `execFile` use (line 1).
- Intended as a thin router; the thread-start branch is 60 lines of policy (5.2). Callers: `native/server.ts`.

### 2.9 `directory.ts` (325): the Pond directory

- `buildDirectory(input)` (233) is pure: it turns pond records, projects, workspaces and sessions into the rows every
  surface draws (`DirPond`, 72) with sorting (`sortRows` 172, `mapOrder` 224), `placeSessions`, `joinedAccess` (108).
  Deep and testable. `withFleetSessions` (310) is the one place that touches fleet sessions. `pondByFolder` is
  re-exported from `src/remote/pond-match.ts` (4).

### 2.10 Small, single-purpose files

- `crypto.ts` (157): AES-GCM sealing bound to a document path, member keypairs, `SecretFile` (0600 JSON). `blobs.ts` (91):
  sealed pictures and files. `connection.ts` (66): `connectionOf` = live / reconnecting / owner-offline / update-required,
  pure. `standing.ts` (15), `person.ts` (27, computer name), `normalize.ts` (121).
- `index.ts` (358): `createFlotilla(deps)` wires service, relay, invites, bridge, room sync and
  `hostPortFor(host)` (152); it is the composition root and the only file that knows all of them.
- Test-only: `admit-member`, `relay-mac`, `relay-world`, `live-relay-world`, `people-journey`, `room-host`,
  `named-account` fixtures and `journey-support.ts` (82, `FakeHost`, shipped as a non-test `.ts` file in `src/`).

### 2.11 `src/cloud/`

- `store.ts` (53): `CloudStore` (`get`/`set`/`list`/`delete`/`watch`, optional blob calls). Deep seam: Firebase's
  `RtdbRest` and `CatalystStore` implement it; the Pond code never knows which.
- `catalyst-store.ts` (776): the relay client: HTTP plus a Data Streams WebSocket, retry/backoff, polling,
  `readMany`; `change-feed.ts` (228): `FeedMirror`, one cursor per Pond, applied to a held copy; `live-notices.ts` (341):
  `LiveClient`, the SSE stream to `squeak-live`, handover at 35 s, `LiveState` that the service renders as
  "Reconnecting".
- `switchable-store.ts` (123): `SwitchableStore` keeps reading the old store for 10 minutes after a move. `move.ts` (100):
  the sealed `move` document. `location.ts` (122), `config.ts` (213): which provider, `cloud.json` (0600),
  `createCloudStore`, `activeLocation`.
- `hosted.ts` (474): `HostedCloud` state machine (needs-sign-in / connecting / ready / error), per-Mac key via
  `POST /account/macs/provision`. `account.ts` (200): `HttpAccountRelay`, `readDeviceRequest`, x963 key checks.
  `control.ts` (296): the Settings > Cloud routes; self-host routes answer 410. `client-version.ts` (67): `relayFetch`,
  `updateGate`, `UPDATE_REQUIRED_STATUS = 426`.
- `src/cloud/` depends on `src/voice/*` (5 imports in `account.ts`/`move.ts`/`control.ts`), `src/remote/*` (6) and
  `src/fleet/hook-ingress` (1), while two `src/cloud` files import `../flotilla/crypto` and `../flotilla/connection`
  (see 5.6). Deep overall: callers see `CloudStore` and `HostedCloud`; the transport mess stays inside.

## 3. Data and state

- Support dir `flotilla/` (0600 via `SecretFile`, `service.ts:660-663`): `identity.json` (this Mac's member key pair and
  account), `ponds.json` (`LocalPond`, `service.ts:210-292`: keys by version, role, `ownerKey`, local flag, status, ending,
  policy, threads, nonces, issued tokens, pending starts, asked), `snapshot.json` (the last good read per Pond, so offline
  views draw something). Written only by `FlotillaService.save` (892); read by it and `directory`.
- Source of truth: people (accounts, memberships, invites, devices) in the relay's Data Store tables (ADR 0005); Pond content
  (threads, Room posts, Tasks, blobs) sealed in the NoSQL table and Stratus bucket, numbered by the relay's per-Pond
  `seq`; the Pond key only on devices; Pond policy in the Owner-signed `pond/meta` document; the local `LocalPond` is a copy
  everywhere except for local-only fields (`projectId`, `local`, `requests`, `ending`, `ingestedSeq`).
- In memory (`service.ts:623-648`): `watches`, `stores`, `nameChecks`, `indexChecks`, `deviceAdds`, `deviceSkips`,
  `commandChains`, `echoes`, `wakeTimers`, `lastRunAt`, `backoffs`, `summaryCache`, `ownerSeen`, `lastPresence`,
  `pendingWake`, plus `legacyRelay`, `expecting`, `joining`, `removing`, `downloads`, `publishing`. About 20 caches and
  schedulers in one object. `RoomSync` adds `published`, `inboxPosts`, `timers`, `chains`, `slots`.
- Rate limits are memory-only and reset on restart (`service.ts:4950`, `room-sync.ts:36`).
- `src/cloud`: `cloud.json` (location, relay key; `config.ts:64`), `hosted-account.json` (30-day account token until the
  key arrives, `hosted.ts`), the macOS client version cache (`client-version.ts:18`).

## 4. Seams

- `/native/ponds/*` (`mount.ts`): from `native/server.ts`. The Mac and the phone ask, this area answers; refusals are
  fixed sentences (`FlotillaError`).
- `/state` and the phone view: `src/remote/native-phone.ts` and `src/remote/remote-bridge.ts`, `pond-room.ts` read
  `FlotillaService.list/view/roomPort`; `me.can` comes from `canMap`. `native-phone.ts:589-598` still re-derives message
  ability from `role` when `can` is absent (5.1).
- Relay HTTP: `HttpPondRelay` (tokens, account index, share), `HttpPondInvites`, `HttpAccountRelay`, `CatalystStore`;
  every call through `relayFetch` adds `x-squeak-client` and trips the 426 gate.
- Session host: `HostPort` (`bridge.ts:36`) and `hostPortFor` (`index.ts:152`); `RoomPort` (`room-sync.ts:60`) for the Room;
  `startOwn` / `starter.startInPond` (`mount.ts`) for starting; `native/chat-starter` is imported by `index.ts`.
- Events: `FlotillaService` emits `pass`, `line`, `departed`, `wiped`; `Room` emits `post`; `RoomTasks` emits `job`.
- Shared with web: `src/shared/{pond-policy,box,member-box,shapes}.ts` (daemon and `webapp/` compile the same files).
- Deciders: the Owner's Mac enforces policy where requests arrive (`allow`, `commandRefusal`, `applyMemberAct`); the relay
  enforces removal; the Member's Mac and web only draw `can`.
- Importers of `src/flotilla/`: `src/native/{main,server}.ts`, `src/squeak/{app,cli}.ts`, `src/remote/native-phone.ts`,
  `src/remote/{remote-bridge,history-cloud,local-channel,mirror-store,rtdb-rest,fake-rtdb}.ts` (the last four for crypto or
  types). `src/cloud/` is imported by flotilla (about 50 import lines), remote, voice and the app.

## 5. Leaks

### 5.1 Role checks outside `decide` (the Pond policy's own rule)

- ADR 0006 says every decision is `decide(...)`. In `service.ts` there are 105 mentions of `role`; `pond.role === "owner"`
  or `!== "owner"` appears 59 times (grep `role === "owner"|role !== "owner"` in `service.ts`), e.g. lines 1037, 1044,
  1381, 1458, 1563, 1683, 1725, 2045, 2976 ("Only an owner can change the pond key" while `allow(pond, "invite"...)` is used
  nearby), 3112, 4414, 4449, 4499, 4649, 4682, 4697, 4737, 4788, 4804, 4834. Most are "am I the Owner's Mac?" (a location
  fact, not a permission). That fact has no name: it is spelled `pond.role === "owner"` everywhere, and means three
  different things: Owner role, this Mac holds the folder, and this Mac is the authority that applies asks.
- `rotateKey` (2976) and `deleteResult`-style checks bypass `allow`, with their own sentence. `allow(...)` carries the
  refusal sentence at each call site ("Only an owner can invite" repeated 5 times, 1619-1706; "Only an owner can remove
  a member" 3 times: 1998, 2020, 2534), so the same sentence is not owned by `decide`.
- `capsOf(role)` (`permissions.ts:19`, used at `service.ts:2694`, 3686, 3882, and by `RoomPort.caps`) is a second, older
  permission model that answers "start" as `true` for every non-viewer regardless of `startDucks`. The comment says
  "until no app does" read it. `native-phone.ts:589-598` is such a reader.
- Surfaces: the web has `webapp/src/pond/can.ts:28 canOf(role, memberId, policy, starter)`, a re-implementation of the
  decision for the browser (it passes `DEFAULT_POLICY` in `People.tsx:113`, and `canOf(pond.role, "", data.policy)` in
  `derive.ts:41`), plus 9 files in `webapp/src` that read `m.role === "owner"`/`role === "viewer"`. The Mac has role logic in
  `macos/Sources/SqueakMacCore/Ponds/` (`PondAccess.swift`, `PondDashboardPlan.swift:121,142`, `PondStates.swift:178`,
  `PondSharing.swift:46,52`, `PondPeople.swift:405`). "Surfaces decide nothing" holds for `me.can` where it is sent; it
  is false for who may change a role, who sees "Leave", and what counts as a Member's start.

### 5.2 Thread-start policy lives in the route, not in the service

- `mount.ts:334-395` chooses own versus shared, applies `NEW_THREAD_MODE = "bypassPermissions"` (6) and the work-split
  brief, and resolves a project fallback. The same decision exists inside the service as `startsOnThisMac` (1041),
  `assertCanStart` (2599), `receiveStart` / `takeStart` (4802-4883) and `processCommands`' `commandRefusal`
  (5037). Four places answer "may this person start a Duck here, and where does it run".
- `bypassPermissions` as the default for a pond thread is a constant in `mount.ts`; native's default is a second constant
  (the comment at `mount.ts:5` names `NEW_THREAD_PERMISSION_MODE` in native/server.ts). Two sources of one rule.

### 5.3 The same rate limiter written three times

- `takeStartSlot` (`service.ts:4951`, `START_PER_HOUR`), `takeArtifactSlot` (4966, `ARTIFACT_FETCH_PER_HOUR`),
  `RoomSync.takeSlot` (`room-sync.ts:531`, `ROOM_MEMBER_POSTS_PER_HOUR`), and `deviceAdds` with
  `DEVICE_ADDS_PER_MINUTE` (`service.ts:503, 2187, 2227`). Same sliding-window array filtered by time, four constants in
  three files, all memory-only.

### 5.4 Shapes copied across areas

- `InviteState` is declared three times: `src/flotilla/invites-port.ts:8`, `src/shared/shapes.ts:11`,
  `webapp/src/relay/client.ts:73`. `shapes.ts:1-3` says "never copied twice", and the readers still differ.
- `Role`: `flotilla/types.ts:10` versus `shared/shapes.ts` `PondRole` (imported in `permissions.ts` as `PondRole as Role`).
- Sealing code: `flotilla/crypto.ts` (node:crypto) and `shared/box.ts` + `shared/member-box.ts` (WebCrypto) implement the same
  wire format twice, held together by `shared.test.ts`, and `src/remote/remote-crypto.ts` is a third path
  (`crypto.ts:5`, `box.ts:2-5`). Intentional (browser versus node), but a format change is three edits.
- Status vocabulary: `StoredStatus` uses `denied`, `PondStatus` says `declined` (`service.ts:204-206`; 8 occurrences);
  invites say `declined`. Two spellings of one state and a mapper between them.

### 5.5 Firebase is still threaded through a Catalyst-only product

- Hosting is the Catalyst relay and Firebase self-host is gone (`cloud/control.ts` answers 410), yet `service.ts` documents
  every relay option as "Catalyst only ... Absent with Firebase" (355-364), and still carries `legacyRelay` (`service.ts:652`),
  a `NO_CLOUD` sentence naming Firebase (194), and `storeFor`/`location: unknown` typed escape hatches. `cloud/config.ts`
  (13 mentions), `location.ts` (10), `control.ts` (24) still model `firebase` | `catalyst` | `hosted` and the `legacy` states
  (`hosted.ts:40`). Dead branches that make every cloud read two-way.
- The 13 `../remote/rtdb-rest` and 13 `../remote/fake-rtdb` imports from `src/flotilla` are mostly tests: the Pond tests
  still build on the Realtime Database double (`fake-rtdb`), not the relay one.

### 5.6 Layering inversions and cross-area coupling

- `src/cloud` imports up into flotilla (`cloud/..` -> `../flotilla/crypto`, `../flotilla/connection`) while flotilla imports
  `cloud/*` about 50 times. `connection.ts` is about the relay's liveness, which is cloud vocabulary; `crypto.ts`
  serves the phone channel as much as ponds.
- `src/cloud` also reaches into `src/voice/*` (`pair-protocol`, `relay-protocol`, `claim-protocol`, `addon-pairing`) and
  `src/fleet/hook-ingress`: the cloud layer is the transport for the phone channel, voice add-on and Ponds, with no
  seam that names them separately. `move.ts` has two seal paths (`sealPhoneMove`, `sealAddonMove`), a phone/voice concern
  in the Pond cloud folder.
- `src/flotilla` depends on 30 `src/native/*` and `src/fleet/*` modules (`native/types` 12, `native/host` 10, `native/store`
  8, `native/room-tasks` 6, `native/room` 6, `remote/native-phone` 1, `fleet/activity`, `fleet/work-split`...). The folder is
  a vertical slice of the host, not a layer.
- `src/shared/box.ts` and `member-box.ts` mention `src/flotilla/crypto.ts` in comments: shared code that is documented
  by reference to daemon code.

### 5.7 Others

- `journey-support.ts` (82) with `FakeHost` is a test helper in a non-test filename, so it ships into `dist/`.
- `startClean` (`service.ts:5113`, `index.ts` `cleanStartRequested`), `SQUEAK_CLEAN_START`: one-off migration kept
  live in the service, flagged off until a release flips them.
- Two Room "caps" paths: `RoomPort.caps()` (old) and `RoomPort.can()` (new) both in `room-sync.ts:60-70`.
- `docs/agents/cleanup.md:21` says `service.ts` is 4,491 lines and "publish/invite, members, threads, timeline sync as
  separate services": the split was named and never done; it has grown 16% since.

## 6. Deepening candidates (ranked)

1. **Pond authority: one `Standing` per pond (location + role + policy)**. New small module `pond-standing.ts` that owns
   "who am I in this pond and what does that mean": `{ isAuthority, isMember, isLocal, role, can(action, ctx) }`. Interface:
   `standingOf(pond, members, policy): Standing`, `standing.can(action, ctx): Decision` (wraps `decide`),
   `standing.require(action)` (throws `FlotillaError` with the sentence). Deletes 59 `role === "owner"` checks, the
   5 repeated "Only an owner can ..." strings, `capsOf` and `Caps`, `memberActor`/`actorOf`/`allow`. Tests: the policy
   matrix per (location, role, policy) without a service. Risk: low per step, many touch points; do it call-site by
   call-site. Prerequisite for 2 and 4.
2. **Split `FlotillaService` along its seams**. Extract: `PondRegistry` (LocalPond store, `ponds.json`, `snapshot.json`,
   `newPond`, ensureLocal, project mapping); `Membership` (members, roles, devices, account index, key send/rotate); `Invites`
   (already half in `pond-people` + `invites-port`: move the 13 methods at 1617-1856); `PondSync` (refresh, watch, backoff,
   `onNotice`, summary cache); `ThreadHub` (view, publishEvents, processCommands, holds, diffs, artifacts); `StartQueue`
   (pending starts, approve/decline, `takeStartSlot`). Keep a thin `FlotillaService` facade for `mount.ts` until callers are
   moved. Deletes: the prototype patching (5190-5215), `service.ts` to under 1,500. Tests: `Membership` and `StartQueue` with
   in-memory stores; today every test needs the whole class. Risk: high; shared `LocalPond` record means ownership of fields
   must be assigned first (candidate 1 helps). Do after 1; `docs/agents/cleanup.md` already asks for it.
3. **One `Quota` (sliding window per key)**. `Quota(limit, windowMs, now).take(key): boolean` plus `reset(prefix)`, optionally
   persisted. Replaces `takeStartSlot`, `takeArtifactSlot`, `takeSlot`, the `deviceAdds` loops (5.3). Tests: window edges and
   restart behaviour in one file. Risk: very low. Can be done first and independently.
4. **Thread start as one decision**. `ThreadStart.plan(pond, requester, spec): { where: "this-mac" | "owner" | "ask" | "refuse", mode, reason }` used by `mount.ts`,
   `receiveStart`, `applyMemberAct` and `commandRefusal`. Deletes the route's 60-line branch, `NEW_THREAD_MODE`, and the
   duplicate tests. Interface to host stays `startOwn`/`starter.startInPond`. Depends on 1.
5. **Drop Firebase from flotilla and cloud**. Remove `legacyRelay`, the Firebase wording, `location: unknown`, the
   Firebase branch in `createCloudStore`, `legacy` states in `HostedCloud`, and repoint tests from `fake-rtdb` to the relay
   world. `CloudStore` stays as the seam (it keeps the double). Risk: medium (the phone channel still uses RTDB through
   `src/remote`, which stays; only Pond and Cloud settings lose it). Ask the owner (Q2).
6. **A `PondWire` package for shapes shared with the web**. Move `InviteState`, `Role`, `ThreadState`, invite and member
   readers to `src/shared/shapes.ts` only, imported by flotilla, webapp and the Swift fixtures. Gives one place that "a shape
   change regenerates fixtures". Deletes 2 of 3 `InviteState`s. Risk: low.
7. **Move `connection.ts`/`crypto.ts` to where their callers are**. `connection.ts` into `src/cloud/`, and sealing into
   `src/shared/`-adjacent `src/crypto/` or `src/shared` (daemon half). Removes the cloud-to-flotilla back edge (5.6). Risk: low,
   mechanical.
8. **Rename `journey-support.ts` to `*.test-fixture.ts`** and drop the clean-start migration when the release that
   flips them has shipped (Q3). Tiny.

## 7. Open questions for the owner

1. Should "the Owner's Mac" be a first-class idea in the product vocabulary (GLOSSARY has the Owner and "the Member whose
   Mac holds the folder") separate from the Owner role, so code and sentences can ask about the Mac, not the role?
   Recommended: yes; add "Host Mac" or reuse the GLOSSARY term and use it in code (needed by candidate 1).
2. Is Firebase self-hosting dead for Ponds and Cloud, so Pond and cloud code may drop Firebase? Recommended: yes for Ponds
   (candidate 5); keep Realtime Database for the phone channel only.
3. Is `SQUEAK_CLEAN_START` still needed on any Mac in the field? Recommended: remove once the
   release that sets the flag has been out for one version.
4. Should a Member's per-hour limits (starts 10, artifact fetches 30, Room posts 60) be Pond policy the Owner can see, or
   stay product constants? Recommended: constants, but one `Quota` and one documented table in `docs/ponds.md`.
5. May the old `caps` (`see`, `diffs`, `message`, `answer`, `start`) be removed from the pond view and `RoomPort` once the
   Mac 2.35.x and web read `me.can`? Recommended: yes, after one release; today `native-phone.ts:589-598` still falls back.
6. Is it acceptable to split `service.ts` into several files over a few weeks with a facade kept for `mount.ts`, with the
   people journey (`people-journey.relay.e2e.test.ts`) as the gate? Recommended: yes; it is the one test that must stay green.
