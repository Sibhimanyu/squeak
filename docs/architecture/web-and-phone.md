# Web app (`webapp/src/`) and the iPhone boundary (`ios/`)

Read-only map of the code as it is on `room/polish` (2026-11-30). Vocabulary from `codebase-design` (deep/shallow module,
seam, leakage). iPhone is deferred (memory: ios-deferred), so `ios/` gets boundaries only.

## 1. Purpose

The web app is a browser that is one more Member device of a Pond: it signs in with the Squeak account, asks the Owner's
Mac for the Pond key, then reads and writes the Pond's sealed documents (Room, Tasks, Ducks, People) end to end encrypted.
It is a static Preact app served by Catalyst Slate (`webapp/slate-config.toml:1-3`, `docs/web-app-v2.md`). Because the
cloud never reads content (ADR 0005), the web is the one surface that must do its own `derive`: it has no daemon `/state`.
The iPhone is the opposite: it draws what the Mac reduces for it over the phone channel.

## 2. Modules (webapp/src, 5 359 lines of TS/TSX plus 2 038 of CSS, 13 test files in `webapp/test/`)

- **Shell and boot.** `main.tsx` (17), `boot.ts` (35), `app.tsx` (254), `router.ts` (101), `config.ts` (32), `platform.ts` (16).
  `prepareAddress` (`boot.ts:15`) turns emailed `/invite?code=` and legacy `/join#code` links into the hash route and takes
  the handoff token; `router.ts` is pure parse/format plus a thin window wrapper (`createRouter`, `router.ts:74`);
  `app.tsx` wires auth, relay, vault, store and picks the screen. Config is inlined at build (`config.ts:18-31`).
  Interface is small (`AppProps`, `app.tsx:44-60`); fine, mostly wiring. Shallow by nature.
- **Auth.** `auth/auth.ts` (80), `auth/session.ts` (83). `createAuth` (`auth.ts:41`) state machine over `Relay.me`;
  `session.ts` stores the token in a `KeyValueStore`, the handoff and return path, builds the hosted-login URL
  (`handoffUrl`, `session.ts:80`). Deep enough: callers see `AuthState` only.
- **Device identity.** `device/vault.ts` (107) keeps the browser's P-256 sign and box keys in IndexedDB
  (`createIdbVault`, `vault.ts:33`; memory twin for tests); `pond/device.ts` (27) memoises `loadIdentity`. Small and deep.
- **Relay client.** `relay/client.ts` (422): `createRelay(base, fetch)` returns the `Relay` interface (`client.ts:117-152`):
  me, overview, respond to invites, `changes`, `requestAccess`, `putDoc`, people (invite/resend/withdraw/role/remove),
  devices. It decodes every reply defensively into tagged results (`"ok" | "unauthorized" | "unreachable"`). It is where
  wire shapes are parsed; shapes shared with the daemon come from `src/shared/shapes.ts`, the rest (`PondPerson`,
  `PondInvite`, `PondPeople`, `AccountDevice`, `client.ts:65-115`) are web-local. Wide interface (about 14 methods) but
  honest: one method per route. Moderately deep (parsing is the bulk).
- **Live notices.** `relay/live.ts` (208): `createLive` (`live.ts:43`) opens `squeak-live` SSE streams with a 35 s handover
  (`HANDOVER_MS`, `live.ts:12`), falls back to a 30 s poll (`POLL_MS`, `live.ts:13`), reports `Connection =
live | reconnecting | polling`; `readPresence` (`live.ts:188`) asks who is online. A notice only wakes a read, never carries
  data (same rule as the phone channel). Deep: callers pass `onChange`.
- **Fake relay.** `webapp/test/fake-relay.ts` (295) is an in-memory relay behind a `FetchLike`, test-only (moved in 03.5a; no import
  from `webapp/src`, guarded by `fake-relay-placement.test.ts`). It reimplements
  relay route semantics (see leak L6).
- **Pond feed.** `pond/feed.ts` (287): `createPondFeed` (`feed.ts:84`) reads `GET /changes` from a cursor, keeps the newest
  sealed copy per `kind/id`, and `data(keys)` opens them with the Pond keys, verifies signatures against the pinned keys, and
  returns `PondData` (`feed.ts:28-43`: members, ducks, per-Duck events, posts, tasks, policy, `earlier`). One read at a
  time, a notice during a read asks for exactly one more (`sync`, `feed.ts:119`). The "never vanish" rule is explicit
  (`feed.ts:7-9`: an opened document keeps its value until a newer copy opens). Deep, and the best module in the area.
  Caller: `pond/session.ts` only.
- **Pond session.** `pond/session.ts` (265): `createSession` (`session.ts:73`), interface `PondSession` (`session.ts:36-52`):
  `state/subscribe/refresh/post/makeTask/command/startDuck/newPostId/stop`. Owns the access flow (connecting, ready,
  removed, failed), verifies the Owner-signed key grant (`takeGrant`, `session.ts:101`), re-asks every 60 s
  (`REQUEST_AGAIN_MS`), seals and signs writes (`write`, `session.ts:156`), derives `ownerOffline` from presence. Deep.
- **Document formats.** `pond/room-format.ts` (143), `pond/duck-format.ts` (130), `pond/people-format.ts` (80): hand-written
  validators (`readRoomPost`, `readRoomTask`, `readDuck`, `readDuckEvent`, `readMemberDoc`, `readGrant`) and writers
  (`inboxDoc`, `taskRequestDoc`, `startDuckDoc`, `commandDoc`). Each header calls itself the "twin" of a daemon type
  (`room-format.ts:1-2`, `duck-format.ts:1-3`). Shallow by design (validators), but they are the web's whole contract with
  the Owner's Mac (see L1).
- **Derivation.** `pond/derive.ts` (203): pure functions the screens draw from: `needsYouOf` (`derive.ts:44`), `openQuestion`
  (`derive.ts:34`), `lineOf` (`derive.ts:78`), `roomItems` (`derive.ts:111`), `taskLine`, `conversationOf` (`derive.ts:165`,
  groups tool events, drops resolved approvals, picks working state), `duckGroups`, `firstName`, `oneLine`. This is the
  product's list/row logic done in the browser. Deep for what it is, but it is a second implementation (L2).
- **Permissions.** `pond/can.ts` (55): `canOf(role, memberId, policy, starter)` (`can.ts:30`) calls the shared pure
  `decide` from `src/shared/pond-policy.ts:213` for 12 actions and returns `true | refusal sentence` per action. This is the
  good seam: one decision function, shared byte for byte with the daemon. Deep and correct in spirit.
- **Store.** `state/ponds-store.ts` (269): `createPondsStore` (`ponds-store.ts:67`), interface `PondsStore`
  (`ponds-store.ts:38-51`): overview + one session per Pond + live connection + derived row state (`derive`,
  `ponds-store.ts:111`) + `markSeen`/unread in localStorage (`SEEN`, `ponds-store.ts:32`) + join/decline. Wipes everything
  kept for a deleted Pond (`wipe`, `ponds-store.ts:~100`). Medium depth; mixes cache, derivation and storage.
- **Views.** `views/Pond.tsx` (461), `People.tsx` (389), `InvitePage.tsx` (330), `Ponds.tsx` (262), `Duck.tsx` (236),
  `parts.tsx` (203, Composer and shared bits), `Settings.tsx` (147), `SignIn.tsx` (68), `marks.tsx` (58), `Home.tsx` (49).
  Pure drawing plus handlers. `Pond.tsx` is the largest: Room, Ducks tab, Tasks, starting list, banners, composer wiring.
  `People.tsx` calls the relay directly for people actions instead of going through the store (it takes a `Relay`).
- **Styles.** `styles.css` 900, `ponds.css` 548, `invite.css` 297, `people.css` 293. DESIGN.md owns them; not mapped.

Entry sequence: `boot.prepareAddress` -> `createAuth` -> `createPondsStore` (needs token, device, `liveBase`) ->
`createLive` fires `onChange` -> store `refresh` reads overview then every session's `refresh`, which `sync()`s the feed,
takes the grant, opens the data, then `derive()` recomputes the rows.

## 3. Data and state

- **Persisted in the browser.** Session token and return path (`auth/session.ts`, KeyValueStore, localStorage); per-Pond
  "seen up to" `squeak-seen-<pondId>` (`ponds-store.ts:32`, localStorage); the device's two P-256 key pairs in IndexedDB
  (`vault.ts:33`). Nothing else: opened documents, Pond keys and the Pond token live in memory and die with
  `session.stop()` (`session.ts:253-262`) or a deleted Pond (`wipe`).
- **Sources of truth.** Pond list, roles, invites, `seqHead`: relay `overview` (metadata only). Everything readable (Room,
  Ducks, Tasks, policy, members): the sealed documents the Owner's Mac writes; the web holds copies (`held`/`opened` maps,
  `feed.ts:71-79`). The Pond policy is the Owner-signed `pond/meta` document (`feed.ts:36`), decoded by shared `readPolicy`.
- **Derived, web only.** Row line, working/needs-you/unread/connecting (`PondDerived`, `derive.ts:67`), the Needs you list,
  conversation grouping. Nothing of these is stored; recomputed on every `onChange`.
- **Writes.** Room: `rposts/<ordered id>` (`session.ts:213-223`): messages, Task asks and Duck-start asks are all `rposts`
  documents the Owner's Mac drains (`room-sync.ts:555`). Duck commands: `tcmds/<random id>` signed, 5 min life, nonce
  (`duck-format.ts:117-130`). Both sealed with the Pond key and signed by this device (`session.ts:156-175`).

## 4. Seams

- **Relay HTTP (account routes).** `createRelay` talks to `cloud/catalyst-relay/functions/squeak_relay/handler.js` routes:
  `/account/*` (me, ponds overview, invites, devices), `/account/pond-devices` (access request), `GET /changes`,
  `PUT` of a doc path, people routes. Wire shapes shared with the daemon: `src/shared/shapes.ts` (`PondSummary`,
  `PondsOverview`, `AccountInfo`, `PondRole`). Relay decides authz and the 10 requests/min limit; the web only retries
  (`session.ts:20-21`).
- **Shared TS imported across the tree.** The web imports exactly four modules from `src/shared/`: `shapes.js`, `box.js`,
  `member-box.js`, `pond-policy.js` (22 import sites in `webapp/src`, all `../../../src/shared/` or `../../src/shared/`).
  `src/shared/` is therefore the contract package for web, daemon and relay, and it must stay Node-free. This is the
  right seam: crypto and `decide` are not duplicated. The web never imports `src/flotilla/*` (the format twins in 2 above
  exist because that module imports Node, `room-format.ts:2-3`).
- **Cloud documents (web side).** Reads kinds `pond, members, threads, tevents, room, rtasks, rposts, roomnote, keys`
  (`feed.ts:48`); writes `rposts` and `tcmds`. Owner's Mac side: `src/flotilla/room-sync.ts` (writes `room`, `rtasks`,
  reads `rposts`) and `src/flotilla/types.ts` (`readThread`, thread events, `CommandDoc`, `waitingFor` at `types.ts:122`).
  The relay's per-kind allow list is `src/cloud/change-feed.ts:17` and `cloud/catalyst-relay/functions/squeak_relay/feed.js`.
- **Live service.** `squeak-live` SSE and presence (`live.ts`), same service the phone and Mac use.
- **Who decides what.** Daemon (Owner's Mac) decides Room ordering, Task state, Duck state, approvals, the policy; relay decides
  membership and role enforcement (ADR 0004); web decides only presentation and the `canOf` answer for its own role, and
  is allowed to compute rows because the cloud cannot (ADR 0005). The `canOf` answer is advisory: the Owner's Mac re-checks.

### The iPhone boundary (ios/, 35 443 lines of Swift in `ios/SqueakCore/Sources`)

- **It does not speak the web's cloud-document protocol.** `grep tevents|rposts|rtasks|pond-policy|reachDucks` over
  `ios/SqueakCore/Sources` returns nothing. The iPhone never reads Pond documents directly; it reads the Mac's reduced phone
  view over the phone channel (`docs/agents/phone-channel.md`): `PhoneSnapshot` (`Models.swift`, 2 605 lines), sealed `live`
  documents, and signed commands (`Channel.swift`, 1 288; `ChannelCrypto.swift`, 85). Remote Ponds reach it only because
  the Mac mirrors them.
- **Shapes it consumes.** `PhoneSnapshot` and its `Session`/pond view (`Models.swift`), `PondCounts` (`PondCounts.swift:1-20`,
  "same definitions as `src/fleet/pond-counts.ts`", with an older-key fallback `onDuty/offDuty`), the Room as
  `PondRoomDoc` (`PondRoom.swift:5`, built by `src/remote/pond-room.ts:139` `buildPondRoom`: items, `canPost`, `reason`,
  `canTask`, `offline`), `PondThreads` and `FlockThreadDoc` (`PondThreads.swift`, `FlockThread.swift`), duck placement
  (`DuckMode.swift`, driven by `PhoneSnapshot.ducksOwnBranch`), capabilities list
  `["z","split","films","native","generic-sessions","ducklings","ponds2","pondthreads","flockthread","pondroom",...]`
  (`ChannelCrypto.swift:33`).
- **Relay calls it makes itself.** `Account.swift` (`/account/macs`, `/account/device-request`, `/account/avatar`,
  lines 187-419), `CatalystClient.swift` (554), `RealtimeDatabase.swift` (417, the RTDB SSE stream, one stream per path via
  `StreamHub` per phone-channel.md), `Firestore.swift` (79, legacy). So the iPhone has an account/relay client of its own
  separate from the web's `relay/client.ts` (two decoders for `AccountInfo`, device lists, avatar).
- **Approvals are not on the phone** (memory: approvals-parked; `NeedsYou.Kind.approval` doc: "only Conductor on the Mac
  can", `NeedsYou.swift:11-16`).
- **Decides nothing, by rule.** `PondRoom.swift:3-5` ("the phone draws them and decides nothing"), `NeedsYou.swift:6-8`,
  `PondCounts.swift:3-4`. This is the opposite stance from the web (see L1/L2).

## 5. Leaks

- **L1. The web carries its own copy of the Owner's Mac cloud formats, by hand.** `room-format.ts` and `duck-format.ts` say
  "twin of `readThread`, `readThreadEvent`, `CommandDoc` in src/flotilla/types.ts" and `room-sync.ts`. Nothing ties them
  together except a comment: event type list (`duck-format.ts:48-57`) vs `types.ts:218`; `TaskState` includes `dropped`
  (`room-format.ts:14`) while the iPhone's `PondRoomDoc.TaskState` has no `dropped` (`PondRoom.swift:9`); `readDuck` drops
  `requester.requestId` into a flat field. A format change must be edited in at least three places (daemon type, web
  validator, relay allow list). Tests: `webapp/test/` use `webapp/test/owner-mac.ts` (a hand-built Owner's Mac), which would
  stay green if both drift together. Root cause: the format modules in `src/flotilla` import Node, so they cannot be shared;
  the portable part (shape + reader) is not split out the way `src/shared/pond-policy.ts` was.
- **L2. Three implementations of "what needs you" and "what a row says".** Web `needsYouOf` (`derive.ts:44`), Mac
  `macos/Sources/SqueakMacCore/Policy/NeedsYou.swift` (95) and `PondForYou.swift`, iPhone `SqueakUI/NeedsYou.swift` (283) over
  the daemon's `needsYou` (`src/fleet/pond-counts.ts` for counts). The web variant is justified (no daemon), but its
  rule ("a Duck is waiting and not for approval and has an open `question` event") is different from the daemon's
  definition the Mac and phone receive. Same for row words: `lineOf` "Nothing running" / "N working" / "Not shared ·"
  (`derive.ts:85-91`) has no counterpart in the daemon; "Changed N files" is `changedLine` on web (`derive.ts:158`) and
  `PondSentence.changed(files:added:removed:)` on the Mac (`PondPanel.swift:46`) with different wording ("+120 −30").
  `grep -rn "Nothing running|Used .* tools" src macos ios` hits only the web.
- **L3. `canOf` is asked with the wrong member id in one place.** `needsYouOf` calls `canOf(pond.role, "", data.policy)`
  (`derive.ts:41`): the empty member id means per-person policy overrides (ADR 0006) are ignored, so a Member who was
  overridden to no-answer still gets Needs you cards. The `Duck.tsx` path passes the real id. Same pure function, two
  inputs.
- **L4. Role checks outside `canOf`.** ADR 0006 and `PondPolicy.swift:1-6` say surfaces compare no roles. In the web:
  `parts.tsx:99` (`props.role === "viewer"` picks the read-only footer), `Pond.tsx:432` (`pond.role === "owner"` picks
  "Starting…" vs "Waiting for <owner>"), `relay/client.ts:220` (role parse), `session.ts:173` (find the owner member).
  Four places; the first two are decisions that should read a `can` field or a Room-level `canPost`, as the iPhone does
  (`PondRoom.swift:128` `canPost` from the Mac).
- **L5. Same sentence, two names.** `connectingLine` (`ponds-store.ts:33`, builds the string with inline
  `owner.trim().split(/\s+/)[0]`) and `connectingText` (`Pond.tsx:22`, uses `firstName`) both produce "Connecting: waiting
  for X's Mac". `firstName` is defined twice (`derive.ts:10`, `session.ts:68`) and re-implemented inline once more
  (`ponds-store.ts:33`). `oneLine` (`derive.ts:11`) has no twin on web but similar clippers exist in the daemon
  (`src/remote/pond-room.ts:104-109`, `clip`/`firstLine`), so the Mac-side Room and the web Room truncate differently
  (web 160/300 chars, `derive.ts:121-124`).
- **L6. The fake relay is a second relay.** `webapp/test/fake-relay.ts` (295 lines) reimplements overview, changes, access request,
  putDoc, people routes (e.g. `fake.ts:249` owner removal rule). Relay behaviour is in
  `cloud/catalyst-relay/functions/squeak_relay/*.js`; there is no contract test running the same cases against both.
  It now lives in `webapp/test/` (03.5a); the contract suite is 03.5b.
- **L7. People actions bypass the store.** `People.tsx` takes a `Relay` and calls `invite/resend/withdraw/remove/role`
  itself, and manages its own loading/error/busy state, while Ponds and the Room go through `PondsStore` and `PondSession`.
  Two data-flow styles in one app; a notice does not refresh people (it re-reads on its own).
- **L8. Views mix logic with drawing.** `Pond.tsx` (461) holds banners, starting-list status, Room item rendering, Task
  assembly (`taskOf` map, `Pond.tsx:234`), and the "waiting/working" icon choice repeated at `Pond.tsx:230` and `:361`
  (`duck.state === "waiting" && duck.waitingFor !== "approval"`; same pair in `derive.ts:48`). Duck status wording
  (`Duck.tsx:88`, "Working"/"Waiting"/"Idle") is a third spelling of `DuckState`.
- **L9. Dead or doubtful code.** `commandDoc` supports `stop`, which the file header says only the Owner sends; `can.stop`
  is checked in `Duck.tsx:90`. Not dead, but `ROOM_READ_KINDS` (`room-format.ts:18`) and the feed's own `KINDS` set
  (`feed.ts:48`) both list the readable kinds; only `KINDS` is used for reading (grep `ROOM_READ_KINDS` outside the
  definition: no use anywhere in `webapp/src` or `webapp/test`: dead).
- **L10. Core never imports add-ons.** `grep -rn addons webapp/src` returns nothing; the web only reaches `src/shared/`.
  No add-on leakage here.
- **L11. iPhone duplicates, but cheaply.** The iPhone decodes the Mac's `PondCounts` with a fallback for older keys
  (`PondCounts.swift:~18`, `onDuty/offDuty`) and `fallback` counting of its own chats: a surface computing when the daemon
  sends none. `DuckMode.swift` pure grouping/wording of Mac-computed fields. The phone also has its own relay/account client
  (`Account.swift`, `CatalystClient.swift`) beside the web's, 2 decoders for the same `/account/*` shapes, and its own
  Swift fixtures (`squeak-fixtures`) for the phone channel only; the account routes have no shared fixture.

## 6. Deepening candidates (ranked)

1. **Shared cloud-document formats in `src/shared/` (kills L1, partly L2).** Move `readThread`, thread-event reader,
   `CommandDoc` reader/writer, `RoomPost`/`RoomTask` readers and the `inboxDoc`/`taskRequestDoc`/`startDuckDoc` writers out of
   `src/flotilla` into Node-free `src/shared/pond-documents.ts` (same pattern as `pond-policy.ts`). Interface sketch:
   `readRoomPost(v, seq): RoomPost | null`, `readDuckEvents(v): DuckEvent[]`, `commandDoc(input, ids, now): CommandDoc`,
   `KINDS` once. Delete `webapp/src/pond/*-format.ts` bodies (keep re-exports), delete the "twin" comments; daemon and
   web call the same function. Tests: one table-driven round-trip (write with daemon builder, read with web reader);
   a drift now fails a test instead of a user. Risk: medium; `src/flotilla/types.ts` is big and imports Node, split carefully
   (`docs/agents/cleanup.md` lists it). Do first; candidates 2 and 3 depend on it.
2. **A single `PondView` (derive) module with the daemon's definitions (L2, L3, L5, L8).** One pure
   `pondView(data, me)` returning `{row, needsYou[], roomItems, canPost, canMakeTask, duckGroups, statusWord}` where every role
   check goes through `canOf` with the real member id. Move `derive.ts` plus the repeated icon/status conditions and the
   three sentence helpers (`firstName`, `connectingLine`/`connectingText`, "Changed N files") into it. Place the pure part in
   `src/shared/` only if the Mac/daemon will use it; otherwise keep it in the web and write a golden-file test that the
   daemon's `needsYou` and the web's agree on the same fixture documents. Deletes `connectingText`, one `firstName`,
   `parts.tsx:99` and `Pond.tsx:432` role checks. Risk: low.
3. **`PondRoomDoc` fields from the shared view (iPhone and web agree, L4).** Let `buildPondRoom`
   (`src/remote/pond-room.ts:139`) and the web `roomItems` share one reducer (they both turn the same documents into message /
   Duck line / Task card with `canPost`, `reason`, `canTask`). Sketch: `reduceRoom(posts, tasks, me, policy): RoomView`
   in `src/shared/`. Depends on 1. Payoff: web and phone literally cannot disagree on Task states (`dropped`) or truncation.
   Risk: medium (phone fixtures must be regenerated, `docs/agents/phone-channel.md`).
4. **Relay contract tests instead of a hand-written fake (L6).** Run one scenario suite against `createFakeRelay` and the
   real `squeak_relay` handler with an in-memory store (the relay tests already have one, `cloud/catalyst-relay/test`),
   or generate `fake.ts` from the handler. Deletes drift risk; no product change. Risk: low.
5. **People through the store (L7).** Add a `PondPeopleStore` (or fold into the session) with
   `people(): PeopleState`, `invite(email, role)`, `act(inviteId, action)`, refreshed on the Pond's notice. `People.tsx`
   becomes drawing only. Risk: low.
6. **Split `views/Pond.tsx` (L8).** Extract `RoomView`, `DucksTab`, `StartingList`, `Banners` files following
   `docs/agents/cleanup.md`; pure choices go to candidate 2. Do after 2.
7. **Account client shared by web and phone (L11).** Spec the `/account/*` response shapes once (JSON fixtures from
   `src/shared/shapes.ts` that both `relay/client.ts` and `Account.swift` tests load, as the phone channel already does).
   Low priority while iPhone is deferred; keep shapes compatible.

## 7. Open questions for the owner

- **Should the web's Needs you count Duck questions the same way the Mac does** (state `waiting` plus the daemon's
  `needsYou`)? Recommend: yes; make the daemon's rule the definition and have the web reproduce it with a golden test.
- **Should the empty member id in `needsYouOf` (L3) be fixed now?** Recommend: yes, a one-line change with a regression test
  (member overridden to `reachDucks: directly` and not allowed to answer).
- **Wording parity.** "Changed 4 files" (web) vs "Changed 4 files, +120 −30" (Mac): which is the product copy? Recommend: the
  Mac's, with counts, since the web already receives `added`/`removed` (`duck-format.ts:54`) and drops them.
- **Is the fake relay to stay in `src/`?** Recommend: keep it, but move to `webapp/test/` and add the contract suite.
- **Is `stop` meant to be web-visible to Members?** `commandDoc` allows it and `can.stop` gates it; the header says only the
  Owner sends it. Recommend: leave policy (ADR 0006 says Stop stays the Owner's) and delete the Member-facing code path.
- **iPhone account client.** While iPhone is deferred, do nothing beyond keeping shapes compatible. Recommend: confirm
  deferral and take candidate 7 only when iPhone resumes.
