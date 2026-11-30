# Survey: spec 02 (Pond standing) and spec 13 (Ask the Owner)

Read at master db5f042a. Paths relative to the repo. `decide` is `src/shared/pond-policy.ts:213`; `src/flotilla/permissions.ts` only
re-exports it (22 lines) plus `Caps`/`capsOf` (ADR 0006 line 6 wrongly says `decide` lives in permissions.ts).

## Corrections that apply to many slices

- **Name collision.** `src/flotilla/standing.ts` ALREADY EXISTS (15 lines): `type Standing = "left"|"former"`, `shownName`, `readStanding`
  (Room "(left)" marks, from PR #128). PLAN 02.1 and 13.1 name `src/flotilla/standing.ts`; spec 02 names `pond-standing.ts`. Use
  `src/flotilla/pond-standing.ts` and a type name other than `Standing` (e.g. `PondStanding`). Fix PLAN 02.1/13.1 file lists.
- **`/state` is the wrong route.** `src/fleet/hook-ingress.ts:454` `/state` is the fleet snapshot and has no Pond fields. The Pond view is
  `GET /ponds` (list, `mount.ts:~100-108`, where `canStartHere` is added) and `GET /native/ponds/<id>` (pond view built in
  `service.ts`). `me.can` is built at `service.ts:3628`, `:3707`, `:3883`; `statusLine` at `:432/:1412`; `endOffer?` at `:441`;
  `counts` at `:548`. So 02.4 files are `src/flotilla/service.ts` (types `PondView`/summary at ~:420-550, optional today) and
  `mount.ts`; drop `hook-ingress.ts`. "Required" means: TS fields lose `?` (`me.can?`, `endOffer?`) and Swift `PondModels.swift:84-138`
  stops decoding `canStartHere` as `Bool?`/`lenient`.
- **Web paths are wrong.** `webapp/src/pond/parts.tsx` and `webapp/src/pond/Pond.tsx` do not exist. Real: `webapp/src/pond/can.ts`
  (`canOf`, line 28, calls shared `decide`), `webapp/src/pond/derive.ts:41` (`needsYouOf`, passes `""` as member id),
  `webapp/src/views/parts.tsx:99` (`props.role === "viewer"`), `webapp/src/views/Pond.tsx:432` (`pond.role === "owner" ? "Starting…"`),
  also `views/People.tsx:113` (`canOf(pond.role, props.selfUserId, DEFAULT_POLICY)`, ignores the real policy), `views/Duck.tsx:71`,
  `views/Pond.tsx:224,385`. The web never receives `me.can` (no daemon): "web uses `canOf`" = shared `decide`, not the daemon answer.
  "Changed 4 files, +120 -30" wording: only `derive.ts:146` "Changed 4 files · Open on your Mac" exists; no "+120 −30" string in webapp.
- **`ChatStarter` exists on master** (`src/native/chat-starter.ts`, 253 lines, `class ChatStarter` :45) but has NO `plan` method
  (22.2 adds it, in another branch). So 02.3's `after: 22.4` is a hard dependency on unmerged phase-1 work.
- **`src/utils/quota.ts` does not exist** (`src/utils` has branch-name, logger, tg-*, workspace-priority only). 02.5 creates it.
- Ask-the-Owner already half exists as **pending starts** (see 13.2): `pond.pendingStarts`, `holdStart/takeStart/restoreStart/declineStart`
  (`service.ts:4830-4900`), Member side `pond.asked`/`pond.answered`/`noteAnswered` (`:4780`), `PendingStartView` (`:4905`), routes
  `approveStart/declineStart` in Swift `PondsClient.swift:254/259`, Mac `PondsModel.swift:583,842-878`, `PondDashboardPlan.swift:277-305`.
  It is gated on `startDucks: members-approval`. 13.2/13.4 should generalise this, not build a parallel stack.

---

## 02.1 standingOf and can(action)

1. Pointers: `decide` shared/pond-policy.ts:213; `canMap` :244; `CAN_ACTIONS` :223; `effectivePolicy` :112; `Context` :125. Service
   wrappers to fold in later: `actorOf` service.ts:1053, `memberActor` :1059, `policyOf` :1070, `allow` :1074, `allowLive` :1082.
   New file `src/flotilla/pond-standing.ts` (NOT standing.ts, see above).
2. Counts: none claimed.
3. Size: M realistic. Pure function + one big test.
4. Hidden deps: none. Overlap: 13.1 edits the same two files (after 02.1, ok). 22.2 `plan` will want `standing`; 22.2 lands first
   in phase 1, so 02.1 should expose `can()` so `plan` can take it later.
5. Behaviour-neutral: yes (pure addition, not wired).
6. First test: new `src/flotilla/pond-standing.test.ts`: `standingOf(pond: role "member", hostMac false, default policy).can("start-duck")`
   returns the `START_FROM_ROOM` sentence; an unknown role string (`"admin"`) behaves exactly as Viewer for every action in `CAN_ACTIONS`.
   Existing `permissions.test.ts:201` already has START/REACH tables; reuse them for the matrix.
7. Risks: `hostMac` is not derivable from role alone (a local Pond has `pond.local` and Owner role; Owner's second device). Define it
   from `pond.role==="owner" && !pond.local`? Check `startsOnThisMac` (:1041: owner || local || flag) semantics before freezing.

## 02.2 Route the role checks in FlotillaService

1. Pointers: `src/flotilla/service.ts` is 5215 lines. Helpers above (:1053-1095). `capsOf`/`capsIn`: :2692-2695, :3686, :3706, :3882, :3943, :3977.
2. Counts: claim "59". Real (grep `(===|!==) "(owner|member|viewer)"`, service.ts): **67 comparison lines**; of these
   `pond.role (===|!==) "owner"` = **42** (all "is this the Owner's Mac" gating, not permission), the other 25 compare a *target
   member's* role (`m.role !== "owner"`, `from.role !== "member"`, `found.role === role`, `mine.role`). Plus 17 `this.allow(` calls
   (already via `decide`) and 6 `capsOf/capsIn` uses. `grep -c role` = 132 lines total.
3. Size: **too big and mixes two kinds of change. Split.**
   - 02.2a `hostMac` predicate: replace the 42 `pond.role === "owner"` / `!== "owner"` host gates with `standing.hostMac`; files
     `service.ts` (+ `pond-standing.ts`). M. after: 02.1. Mechanical, safe, one grep proves it.
   - 02.2b permission-bearing checks: the ~25 target-role comparisons and `from.role` in `applyMemberAct :4735`, `receiveStart :4802`,
     `takeStart :4834`, `startsView :4919`, `verifyCommand :5067-5086`, collapse `actorOf/memberActor/allow/allowLive` into standing,
     delete `capsOf` uses (but not `Caps` type: 02.3 does that). M-L. after: 02.2a. Many of these lines are rewritten again by 13.2
     (receiveStart/holdStart/takeStart/declineStart), so 02.2b must land before 13.2.
4. Hidden deps: 22.3 (service.ts LOCAL_ONLY, :193) and 21.6 (service.ts) edit the same file in parallel; rebase risk, not blocking.
   Overlap: 02.3, 02.4, 02.5 (`takeStartSlot` :4951), 13.2, 13.6 all touch service.ts: serialize them (see order).
5. Behaviour-neutral: yes if each replaced check is proven equal by the matrix test and existing `service.test.ts`, `flotilla.e2e.test.ts`.
6. First test: extend `src/flotilla/pond-standing.test.ts`: for each of the 42 host gates, `standingOf(...).hostMac` equals the old
   `pond.role==="owner"` on a fixture of (owner, owner-local, member, viewer, joined-device). Then a source scan test:
   `service.ts` contains no `.role === "owner"` outside `pond-standing.ts` (pattern from the Swift source scan idea).
7. Risks: the `|| memberOfDevice(...)` and `pond.local` special cases hide in these lines (:1458, :3635); do not flatten them.

## 02.3 mount.ts, start queue, commandRefusal, phone bridge use standing and plan; remove caps

1. Pointers: `mount.ts:106` `canStartHere: service.startsOnThisMac(...)` (service.ts:1041). `commandRefusal` service.ts:5037
   (maps reason to fixed sentences `ONLY_OWNER_STOPS`/`VIEWERS_READ`), called :5081. "Start queue" = `applyQueuedActs :4695`/`applyMemberAct
   :4735`/`takeStartSlot :4951`. Phone bridge: `src/fleet/native-phone.ts:587-598` reads `me.caps.message`. `caps` readers also:
   `src/flotilla/room-sync.ts:50,72,86` (Room port `caps()`), `src/remote/remote-bridge.ts` (only phone *presence* caps, a different
   thing: do NOT touch), `src/native/artifacts.ts` (hit on "Caps" word; verify it is not `Caps` from permissions), tests `caps.test.ts`,
   `journey.e2e.test.ts`, `room-sync.test.ts`, `permissions.test.ts`. `src/flotilla/permissions.ts` `Caps`/`capsOf` :11-22.
   `PondView.me.caps?` service.ts:469/:531.
2. Counts: "four places answer may-start" holds: mount.ts:106, `startsOnThisMac :1041`, applyMemberAct :4762/receiveStart :4806, verifyCommand :5076.
3. Size: M, but needs `ChatStarter.plan` (22.2, unmerged) and 22.4 (edits mount.ts, agent-tools.ts, room.ts, decider.ts). If 22.2/22.4 are
   not on master when this starts, do only the `caps` removal (separate 02.3a: `permissions.ts`, `native-phone.ts:587`, `room-sync.ts`,
   `service.ts` caps fields; S-M, no 22.x needed) and keep the `plan` switch as 02.3b after 22.4.
4. Hidden deps: 22.2/22.4 (explicit), 22.5 reads `canStartHere`. Overlap with 02.4 on mount.ts:106 (22.2 also changes it: "/state carries it
   per Pond"): 02.4's `canStartHere` should be taken from `plan` once 22.2 lands, else two answers again.
5. Behaviour-neutral: caps removal yes (older Mac apps read `caps` until none do: the app embeds its daemon, but iPhone 1.x reads
   `me.caps`; iOS deferred, so OK. Confirm no `ios/` reader: `grep -rn "caps" ios/` before removing). `plan` switch: no (wording).
6. First test: `native-phone` test: a pond view with `me.can["message-duck"] = "..."` and NO `me.caps` yields `canMessage:false`; then
   assert `capsOf`/`Caps` no longer exported (compile-level). Existing `caps.test.ts` is deleted or rewritten.
7. Risks: older iPhone app reading `caps`; `room-sync.ts` `caps()` port is used by the Room's own tests heavily.

## 02.4 `me.can`, `endOffer`, `statusLine`, `counts`, `canStartHere` required

1. Pointers: see "/state is wrong route". Files: `src/flotilla/service.ts` (types at :432, :441, :469, :531-533, :548), `src/flotilla/mount.ts:106`.
   Swift `PondModels.swift:84,122,138`; web/fixtures decoding. Nothing in `hook-ingress.ts`.
2. Counts: n/a.
3. Size: S in daemon; if Swift decoding and `PondModels` tests change it becomes M and is Mac + daemon. Keep daemon-only: make TS fields
   required and add them to the fixtures; leave Swift lenient until 02.6.
4. Hidden deps: 22.2 (adds per-Pond start answer in the same list); 01.4 adds `status` rollup to the same pond rows (`PondSummary`) ;
   cursor-free. Overlap: 02.6/02.7 consume it.
5. Behaviour-neutral: yes (fields already sent; only types tighten).
6. First test: `src/flotilla/mount.test.ts`: `GET /ponds` rows each contain `canStartHere` (boolean) and `me.can` on `GET /native/ponds/<id>`
   for owner, member, viewer; and a type-level `satisfies PondView` with no optional.
7. Risks: offline/stale snapshots (`snapshotFile` :1441, :1478) build views without `me.can`; required fields must be computed on that path too.

## 02.5 Quota

1. Pointers: `takeStartSlot` service.ts:4951 (map `startLog` :4964, constant `START_PER_HOUR`=10 imported :84, from types); `takeArtifactSlot`
   :4966 (`artifactLog`, `ARTIFACT_FETCH_PER_HOUR`=30); `RoomSync.takeSlot` room-sync.ts:531 (`ROOM_MEMBER_POSTS_PER_HOUR`=60 :36, caller :581;
   NOTE it keys by the *member's own clock* `at`, not `now`); `deviceAdds` service.ts:629 (use :2142: 60 s window, a different window and
   it keeps a list per pond, not per member). Callers of takeStartSlot: :4749, :4762, :5097; artifact :5098. `docs/ponds.md:368-370` words the
   limits in prose; there is no limits table yet.
2. Counts: four limiters confirmed; they are not alike: three hour windows keyed `pond:member`, one 60 s window keyed `pond`.
3. Size: M ok. Create `src/utils/quota.ts` (+test), swap 4 sites, add table to `docs/ponds.md`.
4. Hidden deps: 07.8 (Duck limits in agent-tools.ts: `LIMITS.streamsPerHour`, uses `store.markOnce`, a persisted limiter) is a fifth
   limiter; keep it out of scope but name it in the table. 13.2 "after 02.5" (one open request per person per action, 24 h) wants `Quota`.
   Overlap with 02.2b on service.ts :4749/:4762/:5097.
5. Behaviour-neutral: yes, if `Quota.take(key, at?)` accepts the caller's clock for the Room's backlog rule. A restart still resets (in memory).
6. First test: new `src/utils/quota.test.ts`: limit 2 per hour, `take("a")` true, true, false; after `now()` +1 h true; keys independent;
   `take(key, at)` with an earlier `at` than the last entry does not count later entries (the `t <= at` rule at room-sync.ts:529).
7. Risks: the Room's `t <= at` rule is easy to lose; deviceAdds window 60 s is limit 10? read :2142-2160 before choosing signature.

## 02.6 Mac PondChrome from daemon fields; delete roleDefault and PondCan(role:)

1. Pointers: `PondCan` `macos/Sources/SqueakMacCore/Ponds/PondPolicy.swift:46-78` (`roleDefault` :57). `PondChrome` ALREADY EXISTS
   `Ponds/PondChrome.swift` (91 lines; `init(access:ownerName:can:policy:)` :57) so "built once" means passing one instance down, not a new type.
2. Counts: claim "12 PondCan(role:) sites". Real `grep -rn "PondCan(role" macos/Sources` = **22** lines in **14 files** (8 in SqueakMacCore:
   PondAccess:47, PondEndOffer:84, PondPeople:401, PondStates:307/314, PondLogic:314/346/362/374, PondDashboardPlan:83/279/357; 8 in SqueakMac views:
   PondsModel:234, PondStateViews:90, PondThreadView:48, PondHome:241, PondDashboard:15/263, PondSettingsView:76/337, RoomInspector:89, DuckSubheader:65),
   plus 9 more in tests (`PondLogicTests:112-114`, `PondPolicyTests:77-78`). Claim "default unknown to Owner in 8 places": **8 confirmed**
   (`?? .owner`: PondsModel:226,234; PondSettingsView:40; PondHome:241; PondDashboard:14,50; RoomInspector:24; DuckSubheader:62).
   Claim "7 role-comparing views": real role comparisons are in **7 Core files** (PondEndOffer:67, PondPeople:405, PondStates:178,
   PondSharing:46/52, PondPolicy:59-61, PondLogic:365/378, PondDashboardPlan:43/121/142/145) and **2 views** (PondHome:25, PondSheets:151);
   `ThreadGlance:53` is a different role enum. So ~16 production files, not 7.
3. Size: **too big (L, ~20 files incl. tests, 8 view files). Split:**
   - 02.6a Core: `PondCan` requires verdicts (or `.unknownViewer`), delete `roleDefault` and `init(role:)`; fix the 8 Core sites + Core tests
     (`PondLogicTests`, `PondPolicyTests`, `PondPeopleTests:58` role default test); unknown role decodes as `.viewer` (PondModels). Files: PondPolicy,
     PondAccess, PondEndOffer, PondPeople, PondStates, PondLogic, PondDashboardPlan, PondSharing, PondModels + tests. M-L. after: 02.4.
   - 02.6b views: remove the 8 `?? .owner`/`PondCan(role:)` view sites (pass `PondChrome`), PondHome:25, PondSheets:151, add a source-scan test
     (no `PondCan(role` and no `?? .owner` in `Sources/`). Files: PondsModel, PondStateViews, PondThreadView, PondHome, PondDashboard, PondSettingsView,
     RoomInspector, DuckSubheader, PondSheets. M. after: 02.6a.
4. Hidden deps: 22.5 edits PondLogic.swift, PondDashboard.swift, AppModel (deletes `NewThreadTarget`, `PondStartThread`) and will conflict
   with 02.6a/b; do 02.6 after 22.5/22.6 merge. 01.7 sweeps 27 view files (overlap on DuckSubheader, PondHome...). 23.x also touches
   SessionDetailView (not in this slice). 13.4 edits Ponds/* and Room/*: after 02.6b.
5. Behaviour-neutral: 02.6a no for an unknown-role pond (draws Viewer instead of Owner: intended); for normal ponds yes.
6. First test: `macos/Tests/SqueakMacCoreTests/PondPolicyTests.swift`: decoding a pond with role `"admin"` gives `PondRole.viewer` and
   `PondCan` for a detail with no `can` refuses `.startDuck`. Plus the source-scan test described above.
7. Risks: `macos/scripts/test.sh` runs two runners; Swift Testing files that build `PondCan(role:)` fail to compile all at once.

## 02.7 Web uses canOf with the real member id

1. Pointers: corrected above (`webapp/src/pond/derive.ts:41`, `can.ts:28`, `views/parts.tsx:99`, `views/Pond.tsx:432`, `views/People.tsx:113`).
   `needsYouOf(pond, data)` has no `selfId`; callers `webapp/src/state/ponds-store.ts:117`. Real id: `state.selfId` (Pond.tsx:224).
2. Counts: none. 4 web sites pass a wrong/empty id or DEFAULT_POLICY: derive.ts:41, People.tsx:113 plus role strings parts.tsx:99, Pond.tsx:432.
3. Size: S ok (webapp only). Wording "Mac's wording" is only partly present; limit it to the strings that already exist in `src/native` or cut it.
4. Hidden deps: spec says after 02.4 but the web does not read daemon fields; it can start now. 13.5 and 13.8 after it. Overlap: webapp/src/pond/can.ts
   also changes in 13.1 (new `askable`).
5. Behaviour-neutral: no, small user-visible fix (override counts a person's questions).
6. First test: `webapp/test/policy.test.tsx` (exists, :134): `needsYouOf(pond, data, selfId)` for a Member overridden `reachDucks: "direct"` returns
   the Duck question; with the old empty id it does not (already arguable at `policy.test.tsx:119`).
7. Risks: `ponds-store.ts` has no selfId at hand; needs plumbing from `session.ts`.

## 02.8 Relay pond-access module

1. Pointers: `cloud/catalyst-relay/functions/squeak_relay/handler.js` is **2315 lines**; `people.js` 870 (tables: `enter :265`, `createPond :301`, `addMember :316`,
   `removeMember :324`, `setRole :338`, `deletePond :347`, `join :578`, `invite :638`); `people-datastore.js` 120, `people-memory.js` 75;
   `pond-access.js` does not exist. Membership functions in handler.js: `handlePondAccounts :1028`, `handleOverview :1088`, `handleInvitation :1151`,
   `handleAccountPonds :1231`, `ejectAccount :1265`, `accountDeviceIds :1282`, `restoreAccount :1293`, `handlePondLeave :1310`, `revokeAccountIn :1336`,
   `peopleNote :1348`, `indexRole :1360`, `handlePondPeople :1374` (people / delete :1421 / remove :1427 / role :1439), `handlePondDevice :1459`,
   `registerDevice :1512`, `removeAccountDevice :1525`, `/pond-revoke` :2156 and its undo :2169. That is **~14 functions (spec: "about eight")**, ~500 lines.
2. Counts: five stores confirmed: `people_memberships` (people.js), `acctponds/<user>` (`ACCT_PONDS_PK` :140, 20 uses), `revoked/<pond>` (:407,1276,1294,1340,1534,2156,2169),
   `devreqs` notes (:683,712,1285,1349,1535), sealed `members` (written by the Owner's Mac, not the relay).
3. Size: **L, but really ~1.5 days and one file of 2315 lines with ~65 `deps.people` uses: split.**
   - 02.8a `pond-access.js` for the *end* transitions: leave (`:1310`), remove (`:1427`, `ejectAccount :1265`), delete-pond (`:1421`), revoke (`:2156`),
     `revokeAccountIn`, `restoreAccount`, `peopleNote`; with a new `test/pond-access.test.ts` (every transition x every starting state, retried = no-op).
     Files: new pond-access.js, handler.js (call sites ~:1265-1450, :2150-2175), tests `leave-remove.test.ts`, `viewer-writes.test.ts`. L.
   - 02.8b the *entering* transitions: invite/join (`handleInvitation :1151`), Mac-driven add (`handlePondAccounts :1028`), `setRole`/`indexRole`,
     device add/remove (`:1459-1540`). M-L. after: 02.8a.
4. Hidden deps: 21.6 (relay passes idempotency key; handler.js) and 13.3 touch handler.js; keep conflict windows short (21.6 is phase 2: sequence 02.8a/b
   before or after, not parallel). `clean-start.js` redeclares `ACCT_PONDS_PK` (relay.md:187): any pk rename must update it.
5. Behaviour-neutral: yes (refactor under `test/*` relay suite, ~25 test files drive the handler via `test/transport.ts`). The idempotent-order change can alter an
   edge outcome; call it out in the test names.
6. First test: new `cloud/catalyst-relay/test/pond-access.test.ts`: `leave` called twice leaves tables and `acctponds` pointer in the same state as called once
   (second returns the same 200), and after `removeMember` + `revoke`, `revoked/<pond>` and `devreqs` note both exist exactly once.
7. Risks: `deps.people` is undefined in some tests (switch off) so guards persist until 02.9; module must accept `people` undefined or 02.9 must go first.

## 02.9 acctponds shrinks; people tables always on

1. Pointers: switch is `index.js:243` `process.env.SQUEAK_PEOPLE_TABLES !== "on"` (only 2 hits in code: index.js:239,243) and
   `cloud/catalyst-relay/live/app-config.json:9` (`"SQUEAK_PEOPLE_TABLES": "on"`). Files named: `people-datastore.js`, `people-memory.js` need no change
   for the switch; they matter only for "reconcile on read".
2. Counts: claim "65 `SQUEAK_PEOPLE_TABLES` guards". Real: `grep -c "deps\.people" handler.js` = **65 uses** of `deps.people`; real *guards*
   (`if (!deps.people)`, `deps.people ?`, `deps.people &&`) = **19**. The env var is read once. So "drop the switch" is a 1-line change in index.js; the
   work is deleting 19 dead `deps.people` guards and making `createPeople` mandatory in tests (`test/relay.test.ts` x7 constructions, `viewer-writes`, `invites`).
3. Size: M-L: the switch drop is trivial; "acctponds shrinks to a pointer" is the real work (rows currently carry role, names, left/deleted, ownerKey; handlers at
   :1028-1100, :1231-1260, :1360-1440 read role/names from it; `GET /account/ponds` and `/overview` draw from it) plus a reconcile-on-read for old rows.
   Suggest 02.9a drop the switch + 19 guards (S, after nothing, can go first), 02.9b shrink rows (M, after 02.8b, migration yes).
4. Hidden deps: `webapp` and the Mac read `acctponds`-derived fields via `/account/ponds`/`/overview`; response shape must not change (additive).
   The Owner's Mac writes `acctponds` through `POST /ponds/<id>/members/accounts` (handlePondAccounts) so Macs are a second writer.
5. Behaviour-neutral: 02.9a yes. 02.9b no until reconciled (deploy relay first, per PLAN).
6. First test: `cloud/catalyst-relay/test/people-setup.test.ts`: `peopleFor` returns people when `SQUEAK_PEOPLE_TABLES` is unset (drop the switch);
   relay with no `people` dep is no longer constructible (remove guards).
7. Risks: relay deploy order; a Catalyst relay deployed with the guards removed but no tables breaks every route.

## 02.10 Remove old Mac invite aliases and `client/` residue

1. Pointers: `cloud/catalyst-relay/client` exists (dir in `ls`); check `git ls-files cloud/catalyst-relay/client` (spec says git-ignored). Mac invite aliases:
   `/invites/<id>/accept|decline` are daemon routes in `src/flotilla/mount.ts` (not under `macos`), see `src/flotilla/old-invites.test.ts`, `invites-port.ts`.
   The spec's "files: `macos` invite routes" is wrong: it is the daemon's `mount.ts` and `macos` callers (`PondsClient.swift`).
2. Counts: none.
3. Size: S.
4. Hidden deps: after 02.3, 02.6 as listed; also check Mac `PondsClient` calls before deleting a daemon route (the Mac is app-embedded, so same-release).
5. Behaviour-neutral: yes if nothing calls the aliases; no for older Mac apps (only matters against a live relay, and these are daemon routes).
6. First test: `src/flotilla/old-invites.test.ts` flipped: `POST /invites/<id>/accept` returns 404.
7. Risks: git-ignored files are not in the diff: say what to `rm` locally in the brief.

---

## 13.1 `decide` returns `{ refused, askable }`; drop members-approval

1. Pointers: `Decision` type pond-policy.ts:136 (`{ok:true;approval?} | {ok:false; reason}`); `START_DUCKS` :64; approval sites :167, :173; `canMap` :244; web `can.ts`;
   Swift `PondPolicy.swift:91-100,179-200` (`.membersApproval`, `waitsForOwner`, `personTitle "Ask first"`). `src/flotilla/standing.ts` is the wrong file (collision above).
2. Counts: `members-approval` occurs in 12 non-doc files: `pond-policy.ts` (5), `service.ts:4799`, `room-sync.ts:583`, `PondPolicy.swift` (6), `PondChrome.swift:48`, `webapp/src/pond/can.ts:23`,
   tests: `permissions.test.ts`, `flotilla.e2e.test.ts:511`, `room-sync.test.ts:683`, `admit-member.test-fixture.ts:42`, `webapp/test/policy.test.tsx`, `webapp/test/pond.test.tsx:79`,
   `macos/Tests/.../PondPolicyTests.swift`.
3. Size: **mixes an additive change with a destructive one: split.**
   - 13.1a `askable`: add `askable?: true` to the refused `Decision` for `start-duck`, `message-duck` (and what else grantable), additive `me.askable: string[]` next to `me.can`
     (do NOT change `can` values to objects: Swift `PondVerdicts` skips non-string/bool entries as "unknown", and `native-phone.ts:593` requires `=== true`). Files: pond-policy.ts, pond-standing.ts,
     service.ts view, `can.ts`. S-M. after: 02.1. Neutral: yes.
   - 13.1b retire `members-approval`: normalise at READ in `readPolicy` (pond-policy.ts:85, also per-person overrides) so an older Member's Mac that still signs it reads as `room`; delete the `approval`
     branches; Swift `StartDucks` enum and the picker choices; web; tests. M-L (Swift + TS + web). after: 13.2 and 13.4, NOT before (see 5).
4. Hidden deps: **migration mechanism mismatch.** `host_migrations` is a table in the native store (`src/native/store.ts:243`, helpers :1585/:1589) but the Pond policy lives in
   `FlotillaService` state (`pond.policy`, `pondsFile`) and the Owner's signed `pond/meta`. `FlotillaService` has no store handle. So "guarded by `host_migrations`" does not fit;
   use read-time normalisation (idempotent, no marker) plus a one-time Owner re-sign on next `setPolicy`/start. If a marker is wanted, add it to the flotilla file, not `native.db`.
   Also 22.x (`plan` consumes `can`) and 13.7 none.
5. Behaviour-neutral: 13.1a yes. 13.1b **no, and a regression if it lands before Ask the Owner**: a Pond on `members-approval` today lets a Member ask for a Duck and the Owner Approve/Decline
   (existing pendingStarts); converting it to `room` removes that until 13.2/13.4 ship. Also Member Tasks stop waiting for approval (`pond-policy.ts:167`).
6. First test: `src/flotilla/permissions.test.ts`: `decide(member, "start-duck", {via:"direct"}, DEFAULT_POLICY)` equals `{ok:false, reason: TALK_IN_ROOM/START..., askable:true}`;
   `decide(member, "approve-edit", ...)` has no `askable`; `readPolicy({startDucks:"members-approval"}).startDucks === "room"`.
7. Risks: `readPolicy` normalising silently re-signs nothing; an Owner on an older Mac that still offers the picker would write it back.

## 13.2 access-request / access-answer, ledger, Allow once / Always allow / Decline / Withdraw

1. Pointers: **no existing `access-request`** (grep: only docs). The Member to Owner channel is `rposts` documents carrying a `MemberAct`: `MemberAct` and `readMemberAct`
   `src/flotilla/types.ts:718-745` (variants leave, removeDevice, start); queue applied by `applyQueuedActs service.ts:4695` / `applyMemberAct :4735`; relay stores `rposts`
   durably (feed.js:38, client-gate.js:23, handler.js:434-446 refuses a Viewer). `COMMAND_KINDS` (types.ts:239) is the `tcmds` kinds list (message, steer, ..., start): the older per-thread
   route, not needed for requests. Owner-side ledger exists: `pond.pendingStarts` + `holdStart :4833` / `takeStart :4857` / `restoreStart :4878` / `declineStart :4885`; Member side
   `pond.asked`, `pond.answered`, `noteAnswered :4780`, `PendingStartView :4905`. `src/remote/pond-room.ts` is the PHONE's Room doc builder (iPhone deferred): drop from files.
   `src/native/room.ts` has `RoomAsk` (:227, `askOf :1334`): Duck questions only. `src/flotilla/mount.ts` has the `approveStart/declineStart` routes (used by Swift `PondsClient.swift:254`).
2. Counts: `after:` list has 5 ids (13.1, 02.5, 02.8, 03.1, 21.6): the longest dependency list in phase 2; 02.8 is probably not needed (the relay already holds rposts; no membership change).
3. Size: **L stated, really 2 days; split into three:**
   - 13.2a Request ledger + wire: `MemberAct.ask {key, action, text?}` in the `pond-wire.ts` terms (03.1), generalise `PendingStart` to `AccessRequest {key, memberId, action, text, at, state}`
     (one open per person per action, 24 h decline rule via `Quota`/ledger), Member `asked` side; Withdraw as a second act. Files: types.ts (or pond-wire.ts), service.ts, `src/flotilla/pond-standing.ts`. M-L. after: 13.1a, 03.1, 21.6, 02.2b.
   - 13.2b Owner answers: Allow once (a one-time grant: a new `Context.grant` honoured by `decide`; then replay the original action: for `start-duck` the existing `ownerStarter` path),
     Always allow (write the matching override via `setPolicy`: start-duck -> `startDucks: members`, message-duck -> `reachDucks: direct`), Decline (+reason), answer back via the Member's `noteAnswered`
     path, routes in mount.ts. M. after: 13.2a, 02.5.
   - 13.2c Ask item: Needs-you presentation for the Owner (daemon: `src/native/room.ts`/`src/fleet/needs-you.ts` entry "access request", never in the Room; badge counts). M. after: 13.2a.
4. Hidden deps: **02.2b must land first** (receiveStart/takeStart/declineStart are rewritten by both). 01.5 (daemon notices) for the notification; 03.1 for shapes; 21.6 keys. Overlap: 13.6 (S) edits `service.ts` and `room.ts` as well.
5. Behaviour-neutral: 13.2a yes (additive act, unreachable from UI). 13.2b no (new refusal answers).
6. First test: `src/flotilla/flotilla.e2e.test.ts` (already has the Member start test :511): Member A (policy room) sends `ask start-duck`; Owner's pond view lists one request; a second ask by the
   same person for the same action is a no-op (same key); `Allow once` starts exactly one Duck and `policy` is unchanged.
7. Risks: the `answered`/`asked` caches are capped (200) and expire in 24 h (`PENDING_START_LIFE_MS`): the decline "24 h rule" and withdraw must not depend on them; idempotency (21.6) is not on master.

## 13.3 Relay holds a request while the Owner's Mac is offline

1. Pointers: `handler.js` and `room-cloud.js` as named. But `rposts` documents are already durable in the relay and applied in order by the Owner's Mac on reconnect (`actsSeq`, service.ts:4698-4730).
   `ownerSeen`/`ownerOnline` already exists (service.ts:646, :1521, :3664, :3996) so a Member Mac can already know the Owner is offline.
2. Counts: none.
3. Size: **mostly nothing to build in the relay.** Reduce to S: wording "Sibhi will see this when their Mac is back" from `ownerOnline` (Mac/web) plus one relay test proving an
   `ask` rpost PUT while the Owner Mac has never polled is readable later and a Viewer is refused (existing handler.js:442 path). Fold into 13.2a test + 13.4.
4. Hidden deps: relay rposts size/TTL: confirm no TTL on `rposts` (room-cloud.js has none; PLAN says "relay holds" so verify the feed's retention).
5. Behaviour-neutral: yes.
6. First test: `cloud/catalyst-relay/test/room-cloud.test.ts`: an `rposts` doc carrying an `ask` act stays listed after 25 h with the Owner offline.
7. Risks: duplicate-key delivery when the Owner reconnects twice (needs 21.6/13.2a ledger).

## 13.4 Mac Ask <Owner>

1. Pointers: `Ponds/*` and `Room/*` exist (`SqueakMacCore/Ponds`, `SqueakMac/Ponds`, `SqueakMac/Room`); Owner approve/decline UI exists: `PondDashboardPlan.swift:277-305` (starts list + `.approveStart`),
   `PondsModel.swift:583,842-878` (`approveStart`, `pendingStarts`), `PondsClient.swift:254-259`; Member "Waiting" state exists (`mine: true`). `AppModel.swift` has Needs-you plumbing; notification code
   in `SqueakMacCore/Policy/NotificationContext.swift`. The mock `docs/mocks/2026-11-30/ask-the-owner/index.html` exists.
2. Counts: none.
3. Size: **L, Mac only; split:** 13.4a Member side (Ask button on every askable refusal using `me.askable`, "Asked · waiting" + Withdraw, Core plan + tests; `Ponds/*`, `PondChrome.swift`);
   13.4b Owner side (Needs-you item, notification with Allow once / Decline / Open, Always allow in app only; `AppModel`, `NotificationContext`, `PondDashboardPlan`). M each. after: 13.2b/c and 01.7 (explicit).
4. Hidden deps: 02.6a/b (it removes `PondCan(role:)` in the same views), 22.5 (start control front door: "Ask <Owner>" must hang off the single start control), 01.7 (sweep of view files).
5. Behaviour-neutral: no (new UI).
6. First test: `macos/Tests/SqueakMacCoreTests/PondPolicyTests.swift` (or a new `AskOwnerTests`): a Member `PondCan` with `askable["start-duck"]` yields chrome `.askOwner(label: "Ask Sibhi")`;
   Owner-only action (approve-edit) yields none.
7. Risks: `PondChrome.Start.askOwner(label:)` exists already for the old members-approval label ("A signed request to the owner's Mac"): reuse; test on a debug build per memory (no capture windows).

## 13.5 Web Owner answers requests

1. Pointers: `webapp/src/pond` (data/derive/can), views in `webapp/src/views/Pond.tsx` (Starting row :432 already draws pending starts), `Duck.tsx`. Web writes `rposts` as a Member and the Owner's
   browser is an Owner device; verify the web can sign Owner answers (Owner's signing key lives on the Mac only: relay.md says the signing key stays on one Mac): **the web Owner cannot answer
   directly; it must post an owner-device act the Mac applies (like `rposts` start from the Owner's browser, service.ts:4747).**
2. Counts: none.
3. Size: M ok after 13.2.
4. Hidden deps: 02.7 listed; also 13.2 `answer` as an Owner-device act (new MemberAct variant `answer`): add to 13.2b scope.
5. Behaviour-neutral: no.
6. First test: `webapp/test/policy.test.tsx`: Owner's `needsYouOf` includes a pending access request; a Member's control reads "Asked Sibhi · waiting".
7. Risks: as in 4, signing; depends on what the web already sends for owner starts.

## 13.6 Audit line for Always allow

1. Pointers: `src/native/room.ts` `RoomVoice` is in `src/native/room-voice.ts` (not room.ts); `ripple()` in service.ts writes Room lines (e.g. `declineStart :4895`, `holdStart :4871`). "Sibhi let Asha start Ducks"
   is a ripple on `setPolicy` override path. Files: `src/flotilla/service.ts`, `src/native/room-voice.ts`/`room.ts`.
2. Size: S ok. 3. Hidden deps: 13.2b (Always allow). 4. Neutral: no.
5. First test: `src/native/room-voice.test.ts` (exists): voice of a `granted` ripple renders "Sibhi let Asha start Ducks"; an Allow once emits no ripple (`flotilla.e2e.test.ts`).
6. Risks: names go through `shownName` (left/former marks) for the Member.

## 13.7 Typed asks with urgency

1. Pointers: **`src/shared/pond-wire.ts` does not exist** (03.1 creates it; after: 03.1 holds). **There is no Squeak "ask tool" in `agent-tools.ts`.** A Duck's question is the agent
   runtime's own `AskUserQuestion` (`src/native/claude-runner.ts:188` kind "question"; `rules.ts:7`; `room-turns.ts:304` `askOfRequest`), carried as `RoomAsk` (`src/native/room.ts:227`, `askOf :1334`) with
   "lettered options" from reply text. The nearest Squeak tool is `post_to_room kind: needs` (agent-tools.ts:312-314). Real work: add a new MCP tool (e.g. `ask_person {question, format, choices?, urgency}`)
   or constrain `post_to_room needs` with `format`/`urgency`, and make `AskUserQuestion` carry a default urgency. `src/fleet/needs-you.ts` is 62 lines of `needsYouReason` (no sort order, no urgency): sorting lives in
   Swift `SqueakMacCore/Policy/NeedsYou.swift` and `SidebarSections.swift`.
2. Size: M stated, **realistically L (new tool + RoomAsk shape + fleet needs-you + notify filter + phone/Telegram paths)**. Split: 13.7a shared types + `RoomAsk {format, urgency}` + new tool (daemon, M); 13.7b needs-you ordering
   and "only urgent asks notify" (depends on 01.5 daemon notices; daemon, S-M).
3. Hidden deps: 01.5 (notifications), 03.1, 07.8 (agent-tools.ts limits edit, same file, tool list), 22.4 (agent-tools.ts `start_chat`). Overlap file: agent-tools.ts (1600 lines) with 07.8 and 22.4.
4. Neutral: yes if urgency defaults to "now" and format to free text (current behaviour).
5. First test: `src/native/agent-tools.test.ts`: the new ask tool refuses `format: "choices"` with fewer than two choices, accepts `urgency` `now|whenever`; `RoomAsk` carries both; default `urgency` is `now`.
6. Risks: Telegram/Cliq/phone only push questions and approvals (01.3), so "only urgent notify" must be applied in the one daemon notice rule (01.5), not per surface.

## 13.8 Mac and web draw choices as buttons, sort by urgency

1. Pointers: `Ponds/*`, `Room/*` (`RoomTaskViews.swift`, `RoomMessageViews.swift`), `webapp/src/pond`. The mock exists but "add urgency and choice states" means updating it first (mock: yes).
2. Size: M, but spans Mac + web: **split 13.8a Mac (Core order + SwiftUI) / 13.8b web.** after: 13.7, 01.7, 02.7 (and 13.4: same views). 3. Neutral: no.
4. First test: `NeedsYouTests`-style (Core): items with urgency `whenever` sort after `now`; a `choices` ask yields N one-tap actions.
5. Risks: "popout and phone read the same order" means the order must come from the daemon (needs-you), not each client (hard rule: surfaces decide nothing): put the order in 13.7b.

---

## Cross-cutting

### Counts verified (summary)
- service.ts role comparisons: 67 (42 host gates + 25 target-role), not 59; + 17 `this.allow(`; 6 `capsOf`.
- `PondCan(role:)` in Swift sources: 22 in 14 files (spec 12); `?? .owner`: 8 (ok); role-comparing files: 7 Core + 2 views (spec "7 views").
- `deps.people` in handler.js: 65 uses, 19 real guards; env var read once (`index.js:243`); handler.js 2315 lines, ~14 membership functions (spec "about eight").
- `members-approval`: 12 non-doc files, 3 test dirs (TS, web, Swift).

### File overlap with other phase-2 and phase-1 slices
| File | Slices touching it |
|---|---|
| `src/flotilla/service.ts` (5215 lines) | 02.2a, 02.2b, 02.3, 02.4, 02.5, 13.2a/b, 13.6, 21.6, 22.3 (phase 1) |
| `src/flotilla/mount.ts` | 02.3, 02.4, 13.2b, 22.2, 22.3, 22.4 (phase 1) |
| `src/shared/pond-policy.ts`, `pond-standing.ts` | 02.1, 13.1a, 13.1b |
| `src/flotilla/types.ts` / `pond-wire.ts` | 03.1, 13.2a, 13.7a |
| `cloud/.../handler.js` | 02.8a, 02.8b, 02.9a/b, 21.6, 13.3 (none needed) |
| `src/native/agent-tools.ts` | 13.7a, 07.8, 22.4 |
| `src/native/room.ts` | 13.2c, 13.6, 13.7a, 22.4, 01.2 |
| Mac `PondLogic`, `PondDashboard*`, `PondHome`, `DuckSubheader` | 02.6a/b, 22.5, 22.6, 01.7, 13.4, 23.x |
| `webapp/src/pond/can.ts`, `derive.ts`, `views/Pond.tsx` | 02.7, 13.1a/b, 13.5, 13.8b |

### Proposed order
1. Free to start now (no phase-1 dependency, neutral): 02.1, 02.5, 02.7 (web only), 02.8a, 02.9a, 13.1a (after 02.1).
2. After 02.1: 02.2a, then 02.2b (must precede 13.2); 02.4 after 02.2b; 02.8b after 02.8a; 02.9b after 02.8b (relay first).
3. After phase-1 22.x/22.5 merge: 02.3b (plan), 02.6a then 02.6b, 02.10.
4. Spec 13: 13.2a (needs 03.1, 21.6, 02.2b) -> 13.2b + 13.2c -> 13.3 (S) -> 13.4a/b + 13.5 -> 13.6 -> 13.1b (retire members-approval, last, with 13.4 shipped) -> 13.7a/b -> 13.8a/b.
5. Do not release 13.1b alone; keep release gating: no phase release until 13.2 and 13.4 both on master.

### Changes to propose to PLAN.md
- 02.1/13.1: file is `src/flotilla/pond-standing.ts`; `standing.ts` already exists for (left)/Former marks.
- 02.2 split a/b; 02.3 split a/b; 02.4 drop `hook-ingress.ts`, say `GET /ponds` and `GET /native/ponds/<id>`; 02.6 split a/b; 02.7 correct web paths;
  02.8 split a/b; 02.9 split a/b; 13.1 split a/b and replace "host_migrations" with read-time normalisation; 13.2 split a/b/c and base on `MemberAct`/`pendingStarts`,
  drop `src/remote/pond-room.ts` and 02.8 from `after:`; 13.3 shrink to S (rposts already durable); 13.4 split a/b; 13.5 note Owner web answer must be a Mac-applied act;
  13.7 correct: no ask tool exists, a new tool is needed; split a/b; 13.8 split a/b.
