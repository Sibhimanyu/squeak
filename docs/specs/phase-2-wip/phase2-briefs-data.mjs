// Per-slice brief text: test = first failing test (file: assertion), done = done-when beyond "tests green", risk = risks.
export const BRIEF = {
  "01.1": {
    test: "`src/shared/chat-status.test.ts`: `classify({status:\"awaiting_plan\"}, ctx).needsYou.reason === \"plan\"`; then `rollup` precedence needs-you > working > error > idle (copy the cases from `status-rollup.test.ts`); `transition(working, awaiting_approval)` yields one notice, the same state twice none.",
    done: "`src/fleet/needs-you.ts` and `status-rollup.ts` are re-exports and their 13 importing test files compile unchanged; `src/shared/shared.test.ts` portability guard passes (no Node imports).",
    risk: "`plan` must not reach the phone wire or Swift decoders yet (01.3b and 01.6a handle it). Take a native status string as input so callers do not map to `FleetState` first.",
  },
  "01.2a": {
    test: "`src/shared/chat-status.test.ts`: a source scan that no `src/native/*.ts` declares a `new Set([\"working\", \"stopping\"` literal.",
    done: "Every `BUSY.has`/`NEEDS.has` in `host.ts` (~37) reads `isBusyStatus`/`isWaitingStatus`; `placement.ts:464`, `workspaces.ts:613`, the server directory mapping and `flotilla/directory.ts` use the same predicates.",
    risk: "Most `host.ts` uses are control flow (is a turn running), not user-facing status: keep the predicate's meaning, `stopping` stays busy.",
  },
  "01.2b": {
    test: "`src/native/host.test.ts`: a row with only a Duckling running has `status.working === true`; a row on `awaiting_plan` has `status.needsYou.reason === \"plan\"`.",
    done: "`/native/sessions` rows carry `status`; old `needsYou`/`busy`/`helpersWorking` unchanged.",
    risk: "Duckling-only working must match `fleet/ducklings.ts` `DucklingOnlyTracker` and the `native/duckling-only-*` fixtures.",
  },
  "01.2c": {
    test: "`src/native/room.test.ts`: a Duck on `awaiting_plan` has `needsYouReason: \"plan\"`; an unseen error 2 h old reads `error`, 25 h old reads idle.",
    done: "`threadState`, `activityOf`, `duckView` call `classify`; `room-roster.test.ts` and `room-voice.test.ts` updated to the new reasons.",
    risk: "`room.ts` is a single-lane file: start only after 22.4 merged; Room voice lines change wording for plan waits.",
  },
  "01.3a": {
    test: "`src/fleet/attention.test.ts`: `classifyAttentions` on an error updated 25 h ago has no `errored` item; `PUSH_KINDS` contains no stalled, looping or finished-unreviewed kind.",
    done: "`needsYou()` callers (`radar.ts:41,237,238`, `duck-mood.ts:41`) and `isStalled`/`isLooping` users read `chat-status`.",
    risk: "Telegram and Cliq stop pushing stalls, loops and finished-unreviewed (spec says questions and approvals only): listed for the owner's veto.",
  },
  "01.3b": {
    test: "`src/remote/remote-bridge.test.ts`: a phone row for an unseen failure has `needsYou: true`; an `awaiting_plan` row's reason is `question`.",
    done: "Phone fixtures regenerated and `(cd ios/SqueakCore && swift test)` green per `docs/agents/phone-channel.md`.",
    risk: "`remote-bridge.ts` is 6k lines and also edited by 06.1c and 06.7a; keep edits to the listed lines.",
  },
  "01.4": {
    test: "`src/native/server.test.ts`: `GET /native/sessions` row has `status.working` while only a Duckling runs; `/state` row whose last activity is 25 h old has `recent === false`; each Pond in `/state.pondStatus` and each Stream and Duck has a rollup.",
    done: "Additive fields only; Mac decoders tolerate them (custom `init(from:)`); payload size measured on a 200-chat fixture and noted in the PR.",
    risk: "`/state` is polled often: keep rollups cheap. Clock is the daemon's only.",
  },
  "01.5a": {
    test: "`src/shared/chat-status.test.ts`: `transition` honours notify settings (a disabled kind yields none); `src/fleet/runtime.test.ts`: `/state.notices` lists one notice after a working → approval change, ids stable across two polls.",
    done: "Notices are published but nothing consumes them; the Mac still detects its own until 01.8.",
    risk: "Must ship in the same release as 01.8 or people get two notifications.",
  },
  "01.5b": {
    test: "`src/native/server.test.ts`: after `POST /native/focus {sessionId}` a transition on that chat produces no notice; after focus moves away it does.",
    done: "Mac calls the route when the front chat changes (`NativeHostClient`), and on app deactivate sends none.",
    risk: "Token-gated like every control route, no CORS. A stale focus (Mac crashed) must expire after a minute.",
  },
  "01.6a": {
    test: "New `macos/Tests/SqueakMacCoreTests/ChatStatusDecodeTests.swift`: decoding `Fixtures/native/status-awaiting-plan.json` gives `status.needsYou?.reason == .plan`.",
    done: "Fixtures are written by a daemon test (pattern of `scripts/make-pond-fixtures.ts`), so the two never drift; `macos/scripts/test.sh` green.",
    risk: "None beyond fixture generation; additive.",
  },
  "01.6b": {
    test: "Flip `NeedsYouTests` to decode the fixtures instead of deriving; `StreamGlyphTests` reads `status`; `HostStatusMergeTests` deleted; the new scan test lists today's view files in its allowlist.",
    done: "`NeedsYou.reason`, `StatusRollup.of`, `StreamGlyphState.of`, `HostStatusMerge`, `ClaudeActivity.resolve`, the pin parameter of `SessionOrdering` are gone; `OptimisticWork` still shows Send as working at once.",
    risk: "`ClaudeActivity.swift`/`DockDucklings.swift` are edited by 23.6 and 23.8 in phase 1: start only after both merged. Debug-build check on the owner's chats, no capture windows.",
  },
  "01.7a": {
    test: "The scan test (01.6b) with `AppModel*.swift` removed from the allowlist fails, then passes.",
    done: "Attention count (`AppModel.swift:~1226`), blocked filters (`:1149`, `:1186`), the finished/error window (`:2252`) and `effectiveState` read `status`.",
    risk: "`AppModel.swift` (2,700 lines) is the most contended Mac file: hold other Mac work while it runs; start after 22.5.",
  },
  "01.7b": {
    test: "Scan test with the sidebar files removed from the allowlist; `SessionOrdering` has no `pinned` parameter (compile).",
    done: "Sidebar and navigation draw from `status`; chat pin gone; stream pin (`ShortcutRegistry` P) kept.",
    risk: "Runs in parallel with 01.7c and 01.7d only because files do not overlap; check before starting.",
  },
  "01.7c": {
    test: "Scan test with the popup and quick files removed from the allowlist.",
    done: "Popup and Quick surfaces read `status`.",
    risk: "`QuickComposer`/`QuickContext` also change in 06.4b later; keep edits to status reads.",
  },
  "01.7d": {
    test: "Scan test with the Ponds, Room and WorkPane files removed from the allowlist.",
    done: "Pond, Room and WorkPane views read `status`.",
    risk: "Room views are a strict single lane (14.3 and 16.x touch them); 02.6b and 13.4a wait for this.",
  },
  "01.7e": {
    test: "Scan test allowlist is empty; it fails on any `.state == .working` style comparison in `SqueakMac/**`.",
    done: "`SessionDetailView` (8 `liveState == .working`), composer and cards read `status`.",
    risk: "`SessionDetailView.swift` order: 12.2, 23.6, 23.7, 23.8, 01.7e, 01.11. Regex allowlist by pattern and type (setup and voice enums are not chat status).",
  },
  "01.8": {
    test: "New `macos/Tests/SqueakMacCoreTests/BrokerNoticeTests.swift`: a daemon notice list yields exactly one `NotificationEvent`; a poll with the daemon down yields none.",
    done: "`NotificationPolicy.detect` deleted; `NotificationContext`/`NotificationText` reused for the text and reply actions.",
    risk: "Version skew (new Mac, old launchd daemon during an update) must fall back to quiet, not to the old detector.",
  },
  "01.9a": {
    test: "`src/flotilla/flotilla.e2e.test.ts`: the Owner's Duck document for a Duck waiting on approval carries `status.needsYou.reason === \"approval\"`.",
    done: "Additive sealed field; older web ignores it.",
    risk: "`service.ts` lane: after 22.3; keep the edit to the Duck document writer.",
  },
  "01.9b": {
    test: "`webapp/test/policy.test.tsx`: a Duck doc with `status.needsYou.reason === \"failed\"` yields a Needs-you item for the Owner, none for a Viewer.",
    done: "Web Needs you shows approvals, plans, loops, stalls and failures with the Mac's reason words.",
    risk: "Viewers and Members must not see Owner-only approvals: filter through `canOf`.",
  },
  "01.10a": {
    test: "`src/shared/chat-status.test.ts` clock table: progress every 8 s for 4 min stays working; 181 s of silence is `stalled`; an open tool call stays working until 10 min. `src/native/ducklings.test.ts`: a `system/task_progress` row (fixture `duckling-model-recorded.json:90`) advances `lastSeenAt`.",
    done: "The owner's report case (30 progress steps in 4 min) reads working in a replay of the recorded fixture.",
    risk: "Reuse the `lastSeenAt` field 23.6 shows (no second clock). Long silent tools: the 10 min open-tool rule is a planner call for veto.",
  },
  "01.10b": {
    test: "`src/native/server.test.ts`: after `POST /native/sessions/<id>/keep-waiting` a stalled chat reads working until 3 more silent minutes pass.",
    done: "Route is token-gated; snooze lives in memory.",
    risk: "None.",
  },
  "01.11": {
    test: "New `StallStripTests.swift`: `StallStrip.text(since: 190 s ago) == \"No progress for 3 min\"` with actions Stop and Keep waiting; a Duckling-only stall still yields the strip.",
    done: "Strip shows under the chat (also when Ducklings are present), Keep waiting calls 01.10b, Needs you counts it as \"Stopped responding\".",
    risk: "Must not double up with 23.6's amber \"last update\" on the Duckling row: the row stays, the strip is the one action.",
  },
  "07.5": {
    test: "New `src/native/pond-of.test.ts`: a project at `/tmp/p`, a session with `cwd: \"/tmp/link/\"` (symlink to `/tmp/p`): `pondOf(store, s)?.id` is the project id; the `room.ts` and `placement.ts` callers agree.",
    done: "Commit 1: one `pondOf` with today's answers (16 direct calls, 11 via `agent-tools.ts:871`, 9 raw `getProjectByRoot(s.cwd)`); commit 2: `realpath` at project registration and in `pondOf` (cached; missing folder falls back to the string). Duplicate rows resolve oldest first.",
    risk: "Commit 2 is visible (a chat behind a symlink joins its Pond). The phone's `matchPond` (`remote-bridge.ts:2371`) stays out.",
  },
  "02.1": {
    test: "New `src/flotilla/pond-standing.test.ts`: a Member on the default policy gets the `START_FROM_ROOM` sentence for `start-duck`; role `\"admin\"` behaves as Viewer for every action in `CAN_ACTIONS`; reuse the tables in `permissions.test.ts:201`.",
    done: "Matrix (Host Mac x role x policy x override x action) green; nothing wired yet; ADR 0006 says `decide` lives in `src/shared/pond-policy.ts`.",
    risk: "`hostMac` is not role alone: a local Pond and an Owner's second device; match `startsOnThisMac` (`service.ts:1041`) exactly.",
  },
  "02.2a": {
    test: "`pond-standing.test.ts`: `hostMac` equals the old `pond.role === \"owner\"` gate on owner, owner-local, member, viewer and joined-device fixtures; a scan that `service.ts` has no `.role === \"owner\"` left.",
    done: "The 42 host gates read `standing.hostMac`; `service.test.ts`, `flotilla.e2e.test.ts` green.",
    risk: "Special cases hide in these lines (`|| memberOfDevice(...)`, `pond.local`, `:1458`, `:3635`): do not flatten them.",
  },
  "02.2b": {
    test: "`flotilla.e2e.test.ts`: a Member overridden to `startDucks: members` starts a Duck directly; a Viewer's `start` command is refused with the Viewer sentence (both through standing).",
    done: "No role comparison left in `service.ts` except inside `pond-standing.ts`; `actorOf`, `memberActor`, `allow`, `allowLive` collapsed.",
    risk: "13.2 rewrites `receiveStart`/`takeStart` next: land this first. L: if it runs long, stop at the start path and hand the rest back.",
  },
  "02.3a": {
    test: "`src/fleet/native-phone.test.ts`: a Pond view with `me.can[\"message-duck\"] === true` and no `me.caps` yields `canMessage: true`; `Caps`/`capsOf` no longer exported (compile).",
    done: "`caps.test.ts` rewritten or deleted; `room-sync.ts` port reads `can`.",
    risk: "Check `grep -rn caps ios/` first: the iPhone is deferred but its decoders must still compile.",
  },
  "02.3b": {
    test: "`src/flotilla/mount.test.ts`: `GET /ponds` `canStartHere` equals `ChatStarter.plan(...).where === \"this-mac\"` for each Pond kind fixture from 22.1.",
    done: "The four places that answered \"may this person start here\" call one function.",
    risk: "Needs 22.2's `plan` and 22.4's callers merged.",
  },
  "02.4": {
    test: "`src/flotilla/mount.test.ts`: every `GET /ponds` row has a boolean `canStartHere`; `GET /native/ponds/<id>` has `me.can` for owner, member and viewer; a `satisfies PondView` with no optional fields.",
    done: "Snapshot path (`snapshotFile`, `service.ts:1441,1478`) also fills them.",
    risk: "Do not touch Swift here (02.6a does).",
  },
  "02.5": {
    test: "New `src/utils/quota.test.ts`: limit 2/h, `take(\"a\")` true, true, false; +1 h true; keys independent; `take(key, at)` with an earlier `at` does not count later entries (the `t <= at` rule at `room-sync.ts:529`).",
    done: "Four limiters replaced; `docs/ponds.md` has one table (starts 10, artifact fetches 30, Room posts 60, device adds) naming 07.8's Duck limits too.",
    risk: "`deviceAdds` has a 60 s window keyed per Pond, not per member; read `service.ts:2142-2160` before choosing the signature.",
  },
  "02.6a": {
    test: "`PondPolicyTests.swift`: role `\"admin\"` decodes as `.viewer`; a `PondCan` built with no `can` refuses `.startDuck`.",
    done: "`roleDefault` and `PondCan(role:)` gone from Core; 9 test sites (`PondLogicTests:112-114`, `PondPolicyTests:77-78`, `PondPeopleTests:58`) updated; both runners green.",
    risk: "22.5 rewrites `PondLogic.swift` and `PondDashboard*`: start after 22.6.",
  },
  "02.6b": {
    test: "Swift source scan: no `PondCan(role` and no `?? .owner` in `macos/Sources`.",
    done: "Views receive one `PondChrome` (type exists, `PondChrome.swift:57`); unknown role draws as Viewer.",
    risk: "Overlaps 01.7d's files: start after it.",
  },
  "02.7": {
    test: "`webapp/test/policy.test.tsx`: `needsYouOf(pond, data, selfId)` for a Member overridden `reachDucks: \"direct\"` includes the Duck question; with an empty id it does not.",
    done: "`People.tsx:113` passes the Pond's real policy; `ponds-store.ts` gets `selfId` from the session.",
    risk: "Web ships separately (Slate); this is a small visible fix, safe before the phase-1 release.",
  },
  "02.8a": {
    test: "New `cloud/catalyst-relay/test/pond-access.test.ts`: `leave` twice leaves tables and the `acctponds` pointer as once; after remove + revoke, `revoked/<pond>` and the `devreqs` note exist exactly once; every leaving transition from every starting state.",
    done: "`handler.js` calls `pond-access.js` for leave, remove, delete-pond, revoke; the 24 relay test files green, also under `RELAY_TRANSPORT=http`.",
    risk: "`handler.js` is 2,315 lines and the relay hot file: hold the relay lane while it runs.",
  },
  "02.8b": {
    test: "`pond-access.test.ts`: invite then join from each starting state (fresh, left, removed, declined) leaves tables consistent; a retried join is a no-op.",
    done: "Every membership transition lives in `pond-access.js`; `handler.js` only routes.",
    risk: "The Owner's Mac also writes `acctponds` via `POST /ponds/<id>/members/accounts`: keep that response shape.",
  },
  "02.9a": {
    test: "`cloud/catalyst-relay/test/people-setup.test.ts`: `peopleFor` returns people with `SQUEAK_PEOPLE_TABLES` unset; a relay built without people is not constructible.",
    done: "Switch and 19 guards gone; `live/app-config.json` drops the key.",
    risk: "Live relay has it on already; deploy order relay-first is still the rule.",
  },
  "02.9b": {
    test: "`pond-access.test.ts`: an old fat `acctponds` row reads back through the pointer with names and role from the tables; `GET /account/ponds` and `/overview` responses byte-equal before and after.",
    done: "Pointer rows (`pondId`, `ownerKey`, `left`, `deleted`) only; reconcile on read.",
    risk: "Relay data change: deploy relay first; a relay rollback does not undo rewritten rows (write the pointer beside, not over, for one release).",
  },
  "02.10": {
    test: "`src/flotilla/old-invites.test.ts` flipped: `POST /invites/<id>/accept` returns 404.",
    done: "No Mac caller of the aliases (`PondsClient.swift`); PR lists the local `rm -rf cloud/catalyst-relay/client` step.",
    risk: "Git-ignored files are not in the diff.",
  },
  "13.1a": {
    test: "`src/flotilla/permissions.test.ts`: `decide(member, \"start-duck\", direct, DEFAULT_POLICY)` is refused with `askable: true`; `approve-edit` is refused without `askable`.",
    done: "Pond view has `me.askable`; `me.can` values unchanged (Swift `PondVerdicts` and `native-phone.ts:593` rely on them).",
    risk: "None; additive.",
  },
  "13.2a": {
    test: "`flotilla.e2e.test.ts` (Member start test at `:511`): Member asks `start-duck`; the Owner's Pond view lists one request; a second ask with the same key is a no-op; after Decline a new ask within 24 h is refused.",
    done: "`AccessRequest {key, memberId, action, text, at, state}` replaces `PendingStart`; Member side `asked` shows the request; Withdraw settles it.",
    risk: "The `asked`/`answered` caches are capped at 200 and expire in 24 h: the decline rule must not depend on them. L: split at Withdraw if it runs long.",
  },
  "13.2b": {
    test: "`flotilla.e2e.test.ts`: Allow once starts exactly one Duck with the Member's message and leaves policy unchanged; Always allow sets that person's `startDucks: members`; Decline delivers the reason.",
    done: "Owner answers also arrive as an owner-device act (for the web Owner) applied by the Mac.",
    risk: "The one-time grant must be consumed by the replayed action only.",
  },
  "13.2c": {
    test: "`src/native/room.test.ts`: an access request is an Owner-only Needs-you item with Allow once, Decline, Open; it never appears in the Room feed.",
    done: "Notice through 01.5a's rule; counts in the Owner's Needs you.",
    risk: "Same item shape as a Duck question so 13.7 types it once.",
  },
  "13.3": {
    test: "`cloud/catalyst-relay/test/room-cloud.test.ts`: an `rposts` ask doc stays listed after 25 h with the Owner offline; a Viewer's put is refused.",
    done: "Member view reads \"<Owner> will see this when their Mac is back\" from `ownerOnline`.",
    risk: "No relay change expected; if `rposts` turns out to expire, stop and report.",
  },
  "13.4a": {
    test: "`PondPolicyTests.swift` (or new `AskOwnerTests.swift`): a Member `PondCan` with `askable` start-duck yields `.askOwner(label: \"Ask Sibhi\")`; an Owner-only action yields none.",
    done: "Every askable refusal shows Ask <Owner>; \"Asked · waiting\" with Withdraw; matches the approved mock.",
    risk: "Hang it off 22.5's single start control; debug build check, no capture windows.",
  },
  "13.4b": {
    test: "Core test: an access-request notice builds a notification with Allow once, Decline and Open (no Always allow).",
    done: "Owner Needs-you item; Always allow only in the app; old `approveStart` list replaced.",
    risk: "`AppModel.swift` lane.",
  },
  "13.5": {
    test: "`webapp/test/policy.test.tsx`: the Owner's `needsYouOf` includes a pending access request; a Member's control reads \"Asked Sibhi · waiting\".",
    done: "Web Owner answers through the owner-device act; Member states match the mock.",
    risk: "The web cannot sign as the Owner's Mac: never write policy from the browser.",
  },
  "13.6": {
    test: "`src/native/room-voice.test.ts`: a granted ripple renders \"Sibhi let Asha start Ducks\"; `flotilla.e2e.test.ts`: Allow once leaves no Room line.",
    done: "One quiet line per Always allow.",
    risk: "Names through `shownName` ((left)/Former marks).",
  },
  "13.1b": {
    test: "`permissions.test.ts`: `readPolicy({startDucks:\"members-approval\"}).startDucks === \"room\"`, also in a per-person override; Swift `PondPolicyTests` has no `.membersApproval`.",
    done: "No `members-approval` left outside docs (12 files today); web and Mac pickers offer room and members only.",
    risk: "Must not land before 13.4a, 13.4b and 13.5: it removes today's ask-and-approve flow.",
  },
  "13.7a": {
    test: "`src/native/agent-tools.test.ts`: `post_to_room` `kind: needs` with `format: \"choices\"` and one choice is refused, two accepted; `urgency` defaults to `now`; `RoomAsk` carries both; an `AskUserQuestion` with options becomes `choices`.",
    done: "Format and urgency on every ask item including access requests; shapes in `pond-wire.ts`.",
    risk: "`agent-tools.ts` is hot (07.8, 22.4, 07.9): after 07.9a.",
  },
  "13.7b": {
    test: "`src/shared/chat-status.test.ts`: Needs-you order puts `now` before `whenever` (then newest first); `transition` emits no notice for a `whenever` ask.",
    done: "Surfaces receive the order; none sorts on its own.",
    risk: "Phone and Telegram read the same order (fixtures).",
  },
  "13.8a": {
    test: "Core test: a `choices` ask yields N one-tap actions in order; the Needs-you list keeps the daemon order.",
    done: "Matches the mock's urgency and choice states (add them to the mock first).",
    risk: "Mock gate: the urgency and choice states are not drawn yet.",
  },
  "13.8b": {
    test: "`webapp/test/policy.test.tsx`: a `choices` ask renders N buttons; order kept.",
    done: "Same states as the Mac.",
    risk: "Mock gate as 13.8a.",
  },
  "21.6a": {
    test: "`src/flotilla/thread-shape.test.ts`-style: `readCommand({...valid, key: \"k-12345678\"}).key === \"k-12345678\"`; a 200-char key is rejected; a doc without a key still reads.",
    done: "Every writer (daemon `service.ts:4313,4421`, web `commandDoc`, `inboxDoc`, `taskRequestDoc`, `startDuckDoc`, Room `rposts`) sets a key; reuse on retry is 21.7's.",
    risk: "Do this before 03.2a so `CommandDoc` moves once.",
  },
  "21.6b": {
    test: "New `src/flotilla/idempotency.test.ts`: two `start` commands with different nonces and the same key reach `receiveStart`; `ownerStarter` is called once and the second returns the first Duck.",
    done: "`idempotency_keys(key, scope, result, created_at)` migration with a `native.db` backup step; scoped by sender id; purge after 7 days.",
    risk: "Write the key after the start succeeds, guarded by an in-flight map, or a failed start swallows the retry.",
  },
  "21.6c": {
    test: "`cloud/catalyst-relay/test/idempotency.test.ts`: a repeated invite create with the same key returns the first response and creates one invite.",
    done: "Key partition named in `relay-keys.js`; 24 h retention.",
    risk: "The relay cannot read keys inside sealed documents; only unsealed creating routes. Relay deploys first.",
  },
  "03.1": {
    test: "New `src/shared/pond-wire.test.ts`: `JSON.parse(kinds.json)` equals the generated list; `POND_ID.test(\"a\".repeat(21))` false, 22 true; `TaskState` includes `dropped`.",
    done: "`scripts/gen-relay-wire.ts` writes `kinds.json` byte-identical to today and a new `ids.js`; a vitest regenerates in memory and compares.",
    risk: "Later-spec fields (`author`, `urgency`, `paused`, access documents) are optional with a one-line doc each; `InviteState` spells `declined`.",
  },
  "03.2a": {
    test: "New `src/shared/pond-documents.test.ts`: the shared `commandDoc` writer's output is read equal by `readCommand` (daemon) and the web reader.",
    done: "Duck document readers and writers in `pond-documents.ts`; `src/flotilla/types.ts` re-exports so imports stay; `shared.test.ts` portability guard green.",
    risk: "`readThreadEvent` pulls `native/timeline.ts`: extract a Node-free reader, check its imports first; `memberIdOf` (Node crypto) must not be needed.",
  },
  "03.2b": {
    test: "`pond-documents.test.ts`: a Room post, inbox post and Task written by `roomDocOf`/`taskDocOf` read back equal; `dropped` Tasks survive.",
    done: "`room-sync.ts` imports the shared Room readers.",
    risk: "`room-sync.ts` also changes in 21.6a/b and 02.5: rebase in that order.",
  },
  "03.2c": {
    test: "Round trip: daemon writes each document, the web reads it back equal (`webapp/test`).",
    done: "`room-format.ts`/`duck-format.ts` are view mappers over the shared readers; twin comments gone.",
    risk: "Web output types change; lossy mappings (web `DuckEvent` subset) explicit and tested.",
  },
  "03.3": {
    test: "New `cloud/catalyst-relay/test/kinds.test.ts`: `FEED_KINDS` equals `POND_KINDS` (both derived); `scoped.js` guest write scope equals the derived set; id and email regex table tests.",
    done: "One list per set, one Pond id regex, one null-safe `normEmail` (shape regex and the stricter `mail.js` deliverable regex kept as two named ones), one `INVITE_TTL_MS`; partition keys in `relay-keys.js`.",
    risk: "Relay hot file: edits to `handler.js` stay in its declaration block (~100-200).",
  },
  "03.4": {
    test: "`src/shared/shared.test.ts`: `signedText` from `flotilla/crypto.ts` and `member-box.ts` is the same function; `crypto.ts` imports `NONCE_BYTES` instead of redeclaring `NONCE`; vectors in `src/flotilla/fixtures/web-vectors.json` pass on both paths.",
    done: "One layout module; no byte changes.",
    risk: "Any byte change breaks live Ponds: do not touch the phone channel layout.",
  },
  "03.5a": {
    test: "The six importers (`ponds.test.tsx`, `auth.test.ts`, `harness.tsx`, `signin.test.tsx`, `invite.test.tsx`, `owner-mac.ts`) import from `webapp/test/fake-relay.ts`; `webapp/src` has no `relay/fake.ts`.",
    done: "`npm run ci` green.",
    risk: "None.",
  },
  "03.5b": {
    test: "`webapp/test/relay-contract.test.ts`: \"putDoc twice on rposts returns 409\" against the real handler passes and against the fake fails (the drift the slice exists for).",
    done: "Scenario table runs on both; live leg skipped unless `SQUEAK_SMOKE_RELAY_URL` is set; mismatches left as `it.fails` with a ticket each.",
    risk: "Importing the CJS relay from `webapp/test` crosses the package boundary: check the vitest include globs first.",
  },
  "07.1": {
    test: "New `src/utils/json-file.test.ts`: `writeJsonAtomic(f, {a:1}, {mode: 0o600})` leaves mode 0600 and no `.tmp`; a throwing `renameSync` leaves the old file intact; `readJson` returns null for missing and for schema mismatch.",
    done: "8 fleet stores use it; `hook-install.ts` and `ask-format.ts` (backup writers) untouched.",
    risk: "Each store keeps its own default on null.",
  },
  "07.2": {
    test: "Scan test `src/voice/atomic-write.test.ts`: no non-test voice file outside `natural-setup`/`natural-cache` calls `renameSync`.",
    done: "11 stores converted; modes stay 0600.",
    risk: "`call-trace` and `clip-store` are hot writers: no extra `mkdir` per call.",
  },
  "07.3": {
    test: "Extend 07.2's scan to `src/native`, `src/cloud`, `src/squeak`, `src/remote` JSON writers (binary moves excluded).",
    done: "About 11 writers converted.",
    risk: "`compact.ts` is phase-1 12.1's: after it merges.",
  },
  "07.4a": {
    test: "New `src/utils/git.test.ts` with an injected runner: `run(cwd, [\"status\"], {timeout: 1})` resolves `{ok:false, code:\"ETIMEDOUT\"}`; `placement.test.ts` fakes still typecheck.",
    done: "Three named files adopt it through adapters with the old return values.",
    risk: "Do not change any caller's null-versus-throw contract.",
  },
  "07.4b": {
    test: "A scan in `git.test.ts`: no `execFile(\"git\"` left in `src/native` outside `src/utils/git.ts`.",
    done: "About 10 native files use it; sync callers use `runSync`.",
    risk: "`agent-tools.ts` and `workspaces.ts` are hot: one wrapper each.",
  },
  "07.4c": {
    test: "The scan extends to `src/fleet` and `src/flotilla`.",
    done: "Six files use it.",
    risk: "`spawn-parents.ts:169` is synchronous.",
  },
  "07.6": {
    test: "New `src/voice/voice-constants.test.ts`: `dialog.ts` `MAX_PIN_TRIES` and `inbound-flow.ts` `PIN_TRIES` are the constant module's value (fails today: two literals).",
    done: "PIN, hold timings (two named maxima), sample rate in one module; no number people hear changes.",
    risk: "The HA add-on bundle (`gateway-entry.ts`) must not pull fleet or Cliq code through it.",
  },
  "07.7": {
    test: "New `src/native/words.test.ts`: 30 sample texts through the old `words`/`tokens` and the new wrappers give identical output; both consumers import the same `STOP_WORDS`.",
    done: "One list and tokenizer with options; the two `cleanSummary`s renamed (`room.ts:37` and `room-duck-summary.test.ts` follow).",
    risk: "Do not unify tokenizer behaviour (moves Task scoring); `decider.ts` is phase-1 22.4/22.8's: after them.",
  },
  "07.9a": {
    test: "New `src/native/limits.test.ts`: for every limit, the refusal says what to do and, for a time window, \"wait until\" a clock time; `agent-tools.test.ts` greps for old strings updated.",
    done: "`LIMITS` and the Stream caps live in `limits.ts`; same numbers.",
    risk: "Starts from post-07.8 `agent-tools.ts`.",
  },
  "07.9b": {
    test: "`agent-tools.test.ts`: the same refusal twice in a row returns a stop result and posts one person-facing line; no third retry.",
    done: "Message, start and image ledgers through `Quota`; restart still forgets.",
    risk: "Agents read tool text: keep the stop sentence short and plain.",
  },
  "06.8": {
    test: "New `src/voice/naming.test.ts`: no `src/voice` file named `addon-*` and no export matching `/ADDON$|^Addon[A-Z]/`.",
    done: "Six files moved, importers fixed; `OLD_ADDON` text unchanged.",
    risk: "Keep HA's own \"add-on\" words, Supervisor URLs and `scripts/build-voice-addon.sh`.",
  },
  "06.3a": {
    test: "`src/addons-guard.test.ts`: \"add-ons import only these src modules\" snapshot (46 specifiers today); `src/utils/branch-name.ts` no longer exists.",
    done: "Moves done; `toClaudeCliModel` imported from `src/native/claude-model.ts` by `claude-runner.ts`, `import-conductor.ts`, `mirror.ts`.",
    risk: "A bad model alias makes the CLI exit 1 (`docs/agents/conductor.md`).",
  },
  "06.9a": {
    test: "`src/native/store.test.ts`: a new store writes no `host_migrations` row for the five removed names; opening a DB that has them still works.",
    done: "Five migrations and tests gone, table kept; `DEFAULT_AUTO_COMPACT_TOKENS` moved to `project-settings.ts`.",
    risk: "A Mac that jumps from below 2.34.5 keeps old rows (rare with Sparkle). Two call lines in `host.ts`/`room.ts`: rebase over 12.1/22.4.",
  },
  "06.9b": {
    test: "`store.test.ts`: opening a DB with `session_ducks` rows does not throw and nothing reads them.",
    done: "Reads gone, DDL kept, table not dropped.",
    risk: "None.",
  },
  "06.9c": {
    test: "`src/flotilla/index.test.ts`: `SQUEAK_CLEAN_START=1` no longer calls `startClean`; relay test: the clean-start route is gone.",
    done: "Docs lines removed; relay part deployed with the next relay release.",
    risk: "Dev-only switch; git cannot prove it was ever used (owner veto).",
  },
  "06.9d": {
    test: "`src/flotilla/index.test.ts`: `createFlotilla` boots an owner-shape `ponds.json` without a repair pass.",
    done: "Repair code, CLI command and tests gone.",
    risk: "`service.ts` lane: after 06.5.",
  },
  "06.1a": {
    test: "`src/fleet/runtime.test.ts`: a session built with `withHost({hostSessionId: \"h1\"})` serialises `hostSessionId === \"h1\"` and `conductorSessionId === \"h1\"`.",
    done: "Generic names lead; aliases emitted; `withConductorHost` renamed in ~25 test files.",
    risk: "Holds the fleet tree: merge fast, rebase others.",
  },
  "06.1b": {
    test: "A scan in `src/addons-guard.test.ts`: no `conductor` word in `src/fleet` non-test code outside an allowlist of compatibility names.",
    done: "Wording neutral (\"a chat\"); Conductor words come from the add-on's `rules.label`.",
    risk: "Agent system-prompt strings in `app.ts:194-201` stay add-on-sourced.",
  },
  "06.1c": {
    test: "`src/remote/remote-bridge.test.ts`: a phone row has both `hostSessionId` and `conductorSessionId`.",
    done: "iPhone decoders unchanged; both suites run.",
    risk: "Phone wire rule (`docs/agents/phone-channel.md`).",
  },
  "06.2": {
    test: "`DaemonTests.swift` (inline JSON at `:40`, `:60`): a row with only `hostSessionId` maps to `hostSessionId == \"c1\"`; one with only the old key maps the same.",
    done: "Core and the Swift Conductor add-on use the new names; both keys decode for one release.",
    risk: "L and wide: run alone after 01.7 lands.",
  },
  "06.3b": {
    test: "`src/addons-guard.test.ts` snapshot updated; `src/fleet/external-agents.test.ts`: with the add-ons off, `fleet-monitor` has no Cowork observer.",
    done: "Terminal replier and Cowork load only through the external add-ons.",
    risk: "`hands.ts` stays core (used by `hotspot.ts`, `mac-controls.ts`).",
  },
  "06.3c": {
    test: "Guard snapshot updated; `merge.ts` still types `LiveAgentProcess` from core.",
    done: "Observer class in the add-ons; parsers in `fleet/process-table.ts`.",
    risk: "None beyond the guard.",
  },
  "06.4a": {
    test: "`NewPagesTests.swift`: `.placeKind(.hostWorkspace(id))` yields the same page as the old `conductorWorkspacePlus`; `HostSession` has no `conductorWorkspaceId` (compile).",
    done: "Conductor identity stays add-on data (`provider == \"conductor\"`), not core constants.",
    risk: "After 22.5/22.6 (rewrite `NewPages.swift`) and 01.8 (deletes `NotificationPolicy`).",
  },
  "06.4b": {
    test: "Swift scan: no `conductorWorkspace` in `macos/Sources/SqueakMac` outside `macos/Addons`.",
    done: "Views use the place kind; Conductor add-on regression tests green.",
    risk: "Last of the Mac renames.",
  },
  "06.5": {
    test: "`src/flotilla/pond-ending.test.ts:558`: invite create never sends `pondName`; `invites-port.test.ts`: a 404 on `/share` throws instead of returning `unsupported`.",
    done: "`PondRecord.location` typed `CloudLocation`; wording says relay.",
    risk: "Relay 1.5.0 has the routes; the Firebase provider in `src/cloud/location.ts` stays for the phone channel and Cliq.",
  },
  "06.6a": {
    test: "`PondModelsTests`: a Pond detail missing a required field fails decode (where it was \"older daemon\" tolerated), optional fields still decode.",
    done: "73 lines in 21 files reviewed: each fallback deleted or kept with a reason.",
    risk: "Precondition: the app-embedded daemon is never older than the app (`DaemonInstaller`); check and state it in the PR.",
  },
  "06.6b": {
    test: "`NativeStatusTests` deleted; a daemon test shows the Conductor observer emits new status words only.",
    done: "`NativeStatus` gone; `store.ts:128-135` status rewrite gone.",
    risk: "`NativeHostClient.swift` order: 12.2, 06.6b, 04.12.",
  },
  "06.6c": {
    test: "Scan: no \"older daemon\" comment left in `macos/Sources`.",
    done: "Remaining fallbacks removed.",
    risk: "Keep `lenient` for genuinely optional fields; do not bulk-delete `decodeIfPresent`.",
  },
  "06.7a": {
    test: "`src/squeak` control test: `POST /control/remote {action: \"pair\"}` refuses; `status()` has no `pairingOpen`; web account approvals still show the six-digit code.",
    done: "QR and code pairing gone; `ROOM_READ_KINDS` deleted.",
    risk: "Old iPhones lose QR pairing (owner veto); keep `pairingCode` for web approvals (`remote-bridge.ts:5388-5416`).",
  },
  "06.7b": {
    test: "`pond-wire.test.ts`: generated `kinds.json` has no `pairing`.",
    done: "Deployed with the next relay release.",
    risk: "`kinds.json` lane: 03.1, 19.1, 26.2.",
  },
  "24.2": {
    test: "n/a (acceptance).",
    done: "Mac release through the `mac-release` agent; the owner runs spec 24's phase-2 cases on their Mac.",
    risk: "Daemon, relay and web deploy order: relay first, then web, then the Mac release.",
  },
};
