# Architecture map: the relay (`cloud/catalyst-relay/`)

Mapped 2026-11-30 from the tree on branch `room/polish`. Paths are relative to `cloud/catalyst-relay/` unless they start
with `src/`, `webapp/`, `docs/`. Tests: 25 files, 7,133 lines in `test/`.

## 1. Purpose

The relay is the cloud half of Squeak: sign-in and account tokens, the people tables (who is in a Pond, invitations,
devices), the sealed per-Pond change feed (`seq`), the Room kept sealed in the cloud, pictures and files as sealed blobs,
live notices to watching devices, and the iPhone/Mac phone-channel documents. It decides only what it can see (membership,
Owner-only people actions, Viewer writes nothing, quota); the Owner's Mac, which holds the keys, decides everything else
(ADR 0004, 0005, 0006). Agents never run here.

Deployment shape (`docs/cloud-cutover.md`): one core, `functions/squeak_relay/handler.js`, run two ways during the dual-run.
As the Catalyst function (`functions/squeak_relay/index.js`) and as the AppSail server (`appsail/server.js`, transport and
CORS only). A second AppSail service, `live/`, holds the devices' open SSE streams.

## 2. Modules

Depth is judged by interface width against implementation.

- **handler.js** (2,315 lines, one `createRelay(deps)` closure). Owns every HTTP route and every rule not owned below:
  route dispatch and auth order (`handle`, `:1895`-`:2315`), the account routes, invitations, People sheet, devices, avatars,
  Zoho photo, quota calls, the `/doc` `/list` store, pond-scoped guest access, notices. Interface: `createRelay(deps)`
  returns `(req, res)`, plus `sameKey`, `VERSION` (`:2315`). `deps` is about 20 ports (`store`, `streams`, `people`,
  `mail`, `blobBucket`, `currentUser`, `zoho`, `limits`, `hosted`, `sharedNotice`, ...). Callers: `index.js`,
  `appsail/server.js`, `test/transport.ts`. **Shallow and a god file.** The interface is small, but one closure holds about
  50 `handle*` functions, 12 `*_PK` constants, 65 `deps.people` guards and 72 raw `deps.store.*` calls. The header comment
  (`:1`-`:103`) is the only route table.
- **routes-<family>.js** (04.9; account, invites, people, devices, avatar, zoho, blobs, pond-store, stream; `routes-` because
  `people.js` and `blobs.js` are taken). Each exports `ROUTES`, a table of `{id, stage, match(c), run(ctx, c)}` where
  `c = {req, res, url, route, method, who, mac}` and `who` is the principal. handler.js `handle` keeps the version gate,
  `authenticate`, the rate limit, the Cliq write-only gate and the guest/401 gates, and runs the stages in order: `open`
  (before authenticate), `account` (after the rate limit), the Cliq gate, `scoped`, the guest and 401 gates, `keyed`, then 404. A family file never reads a raw header; `credentialsOf(req)` in handler.js is the one place that does (and
  `accountUser`, `accountOf` and `handleZohoPhoto` now take their credentials from it). The small bodies (`/me`,
  `/account/handoff`, `/account/names`, the Mac-key admin calls, `/doc`, `/list`, `/changes`, `/pond-token`, `/pond-revoke`,
  `/ping`, `/live/*`, `/token`) moved into the family files; the large `handle*` functions stay in the handler.js closure and
  are reached through `ctx`. There is no quota route: quota is enforced in `handle`. Pinned by `test/route-coverage.test.ts`
  (every route, no credentials and relay key) and `test/route-tables.test.ts` (each route once, no raw header).
- **people.js** (870) with **people-datastore.js** (120), **people-memory.js** (75), **people-schema.json**. Owns the people
  rules: accounts, devices, push tokens, Ponds, memberships, slots, invitations, the 10-person cap. Interface:
  `createPeople({tables, now})` returns about 35 methods (`upsertAccount`, `addMember`, `removeMember`, `setRole`, `invite`,
  `join`, `decline`, `withdraw`, `again`, `listFor`, `listForPond`, `isMember`, `membershipOf`, `onChange`, `cleanStart`;
  `people.js:821`). Every race rule is a unique column in the schema, not a read-then-write (`people.js:1`-`:8`). The
  `Tables` port has two adapters: Data Store (ZCQL, 300-row pages) and an in-memory double that enforces the same unique
  columns. **Deep**, and the best module here: the rules sit behind a few verbs and a real port seam, so tests run on the
  double. Weakness: the interface is about 35 methods wide, and the invitation state machine shares one file with accounts
  and devices.
- **feed.js** (118). The per-Pond change feed. The seq is a row: inserting `feed/<pond>/<12-digit seq>` wins that number,
  a refused insert means someone else holds it. Interface: `createFeed(store)` returns `append`, `changes`, `newest`,
  `enabled`; exports `FEED_KINDS`. Called by handler.js (`stamp :362`, `sendChanges :376`, overview `:1117`), room-cloud.js,
  clean-start.js. **Deep.** It needs a store with `claim` and `range`; a store without them means no feed and `/changes`
  answers 404.
- **room-cloud.js** (124). Keeps the sealed Room under a 25 MB cap per Pond and pages out the oldest by seq, leaving a
  `roomnote/trim` note. Interface: `createRoomCloud({store, feed, blobs})` returns `wrote()`, `note()`. Mostly deep
  (counter row, exact re-measure when the counter passes the cap).
- **blobs.js** (145) with **blob-stratus.js** (39), **blob-memory.js** (20). Sealed pictures and files: 6 MB a blob, 200 MB
  a Pond, metadata row per blob, bucket port (Stratus or memory). Interface: `createBlobs({store, bucket, now})`. Deep, a
  clean port. Off (503) until `SQUEAK_BLOB_BUCKET` is set. `blob-stratus.js` is marked UNMEASURED in its header.
- **scoped.js** (144). Stateless signed tokens: pond-scoped (`pt.` guest, `pm.` member, `pj.` join) and account app tokens
  (`issueAppToken`, `verifyAppToken`), the write-kind sets per scope, and `noticeTag`. Interface: `SCOPES`, `verify`,
  `issue*`, `POND`, `MEMBER`, `noticeTag`. Called by handler.js, `live/server.js`. Deep for its size; also carries the
  `POND` id regex that two other files copy.
- **tenants.js** (292). Hosted-relay tenancy: per-Mac keys (hash only), channel ownership (first writer wins), Cliq ingest
  tokens, history tokens and caps, per-account daily request and byte limits. Interface: `createTenants(...)` with
  `authenticate`, `channelAllowed`, `chargeRequest`, `chargeBytes`, `authenticateCliq`, history-token methods. Called by
  handler.js, `live/server.js`. Reasonably deep. It owns the phone-channel half of the relay, which is a separate concern
  from the people tables.
- **live-notice.js** (46) and **channels-cache.js** (43). The relay's publisher to the internal `squeak_live` channel
  (`notice`, `invites`, removal wrap `withRemovalNotice`) and a warm cache over the Data Streams channel list. Both small and
  adequate. `publishNotice` in handler.js (`:282`-`:320`) is the older, separate publisher to the shared and pond channels.
- **mail.js** (123). Invite mail: `buildInviteMail`, `maskEmail`, `validEmail`, `normEmail`. Deep enough. The Catalyst Mail
  send lives in `index.js` `mailerFor`.
- **clean-start.js** (56). The dev-only wipe of Ponds from the cloud. Reads like a second place that knows every pk
  (`mac-owners`, `acctponds`, feed, pins, revocations).
- **client-gate.js** (87). Refuses Macs older than `DEFAULT_MIN_MAC_VERSION = "2.35.0"` on Pond routes (426). Also used by
  `live/server.js` (copied into the bundle by `live/build.sh`). Small and deep.
- **rules.js** (45) and **kinds.json**. Path grammar `channels/<id>/<kind>/<doc>`, the 28 known kinds, document shape.
  Interface: `parseDocPath`, `parseKindPath`, `validDoc`, `CHANNEL`, `KINDS`. Deep. It says it mirrors
  `firebase/database.rules.json`.
- **index.js** (328). The only place the Catalyst SDK is wired: `storeFor` (NoSQL port with `get/put/del/claim/range/list`),
  `streamsFor`, `peopleFor`, `blobBucketFor`, `mailerFor`, `currentUserOf` (SDK call, then a raw REST fallback), env to
  `createRelay`. Interface: the function entry and three exports reused by `live/`. Shallow glue by intent. Note
  `currentUserOf` hard-codes a project id fallback (`:177`).
- **appsail/server.js** (217). HTTP host: `/health`, CORS for an allow-list of account routes, `SQUEAK_NO_CATALYST_USER`
  guard, and a TEMPORARY forward of `/token` and `/pond-stream` to the function (`:10`-`:55`). No relay rules. Shallow by
  design.
- **live/** (hub.js 216, fanout.js 167, server.js 217). `squeak-live`, the SSE hub: devices say which Ponds they watch, the
  hub checks membership through `people.isMember` and sends `{pond, seq, kind}` only to those connections. Heartbeats every
  15 s, streams ended at 40 s (the platform cuts at about 45 s), presence by renewal, fan-out between instances over one
  Data Streams channel (`fanout.js`) or an in-memory bus. `hub.js` is deep (ports: `people`, `fanout`, `lastSeen`);
  `server.js` is HTTP only plus its own auth (`createAuth`).
- **scripts/create-people-tables.mjs** builds the Data Store tables from `people-schema.json`. **deploy-hosted.sh**,
  **appsail/deploy-appsail.sh**, **appsail/build.sh**, **live/build.sh** stage and deploy.
- **client/** has three tracked files (`client-package.json`, `index.html`, `redirect.js`): the `/app` and `/join` redirect
  to `squeak.onslate.in` (`docs/web-app.md:8`). `client/redirect.js` is tested in `test/redirects.test.ts`.

## 3. Data and state

All data is in three Catalyst services plus Data Streams. Nothing is on disk.

- **People tables (Data Store, source of truth for who is in a Pond).** Eight tables (`people-schema.json`, names in
  `people.js:34`): `people_accounts`, `people_devices`, `people_push_tokens`, `people_ponds`, `people_memberships`,
  `people_slots`, `people_invites`, `people_invite_locks`. Written only through `createPeople`. Read by handler.js, `live/hub.js`.
  Always present (02.9a dropped the `SQUEAK_PEOPLE_TABLES` switch); `createRelay` throws without it.
- **Sealed store (NoSQL table `squeak_docs`, keyed `pk` + `doc`, JSON in `data`).** Two families.
  - Pond content under `channels/<pond>/<kind>`: `members`, `keys`, `threads`, `tevents`, `room`, `rposts`, `rtasks`, `memory`, `pond`,
    `joins`, `holds`, `tcmds`, plus relay-written `devreqs` (account-device requests and removal notes) and `roomnote`.
    Written by Macs and devices with their tokens; content sealed by devices, the relay stores and orders only. Feed rows
    under `feed/<pond>/<seq>` with a hint at `feedhead/<pond>`.
  - Relay-owned pks that no `/doc` path can name: `acctponds/<userId>` (the per-account Pond index), `revoked/<pond>`
    (refused device ids), `names`, `avatars`, `avatar-writes`, `zoho-photo`, `macseen`, `macask`, `devreq-rate`,
    `ponddev-rate`, `invite-preview`, `invite-mail`, `invite-mail-state`, `roombytes/<pond>`, `blobs/<pond>`, and in
    tenants.js `mac-keys`, `mac-owners`, `mac-user/<id>`, `channel-owners`, `cliq-tokens`, `hist-tokens`, `hist-usage`, `usage`.
    Twenty-odd partition keys, defined as constants in three files (handler.js, tenants.js, room-cloud.js and blobs.js).
  - Phone-channel kinds (`state`, `pairing`, `commands`, `results`, `live`, `media`, `voice*`, `cliq`, `hist`) share the same
    table under `channels/<macChannel>/...` and are governed by Mac keys.
- **Stratus bucket.** Sealed blob bytes, key per blob. Accounted for in `blobs/<pond>` metadata rows.
- **Data Streams.** Shared `squeak_notice` channel (opaque tags when hosted), per-Pond channels (made by hand in the
  console), and the internal `squeak_live` channel. Carry notices only, never content.
- **In-memory caches (warm instance only).** `usageCache`, `ownerCache` (`index.js:26`), `seenStamped` (`handler.js:129`),
  the channel list (`channels-cache.js`), hub memberships for 120 s (`live/hub.js`). All safe to lose.
- **Copies of membership.** A person's membership in a Pond is stored in five places:
  `people_memberships` (truth for access), `acctponds/<userId>` (role, `left`, `deleted`, `ownerKey`, names, drawn by the web
  overview), the sealed `members` documents (the key holders, owned by the Owner's Mac), `revoked/<pond>` rows (token
  refusal), and relay-owned `devreqs` notes. See Leaks, 5.1.

## 4. Seams

- **Daemon and Mac to relay (HTTP, `src/cloud/`).** Mac key in `x-squeak-mac-key` (the canonical header; a grant key in `x-squeak-relay` is a deprecated shim,
  accepted until the next relay release, resolved in `authenticate()` in `handler.js`), `x-squeak-client: mac/<v>` for the version gate. Files: `src/cloud/catalyst-store.ts`, `hosted.ts`,
  `live-notices.ts`, `client-version.ts`, `src/flotilla/invites-port.ts`, `src/remote/remote-bridge.ts`,
  `src/remote/history-cloud.ts`, `src/cliq/handlers.ts`. The Mac decides who may do what with Ducks (`decide()` in
  `src/flotilla/permissions.ts`, ADR 0006); the relay decides membership, Owner-only people actions, Viewer-writes-nothing,
  quota and the old-Mac gate.
- **Web to relay.** `webapp/src/relay/client.ts` and `live.ts` with an account token (`x-squeak-account`), minted by the
  hosted login handoff `GET /account/handoff` (`handler.js:1916`) and `POST /account/app-token`. CORS only on the allow-listed
  account routes (`appsail/server.js:68`).
- **iPhone to relay.** `ios/SqueakCore/.../Account.swift` and the phone-channel kinds, with a grant key.
- **Relay to Mac (relay-owned notes).** The only way the cloud tells an Owner's Mac something: `devreqs/pn-<act>-<userId>` notes
  (`remove`, `leave`, `role`, `delete`; `handler.js:1348`), `devreqs/<deviceId>` account-device requests, and the `roomnote`
  trim note. The Mac applies them: key rotation, member documents, the Room line.
- **Relay to devices (notices).** `publishNotice` (opaque `{t:tag}` hosted, `{p: path}` self-hosted) and `live.notice`
  `{t:"n", pond, seq, kind}`; devices then read `GET /changes`. A notice never carries content.
- **Live service.** `GET /live`, `POST /typing`, `GET /presence` in `live/server.js`, consuming `people.isMember` and the
  `squeak_live` channel; its auth reimplements the account-token and Mac-key checks with the relay's `scoped` and `tenants`.
- **Zoho, Mail, Stratus, Data Store, Data Streams.** Wired only in `index.js` (and `blob-stratus.js`, `people-datastore.js`).
  Zoho photo and handoff use `fetch` directly inside handler.js (`handleZohoPhoto :772`).
- **Test double.** `src/flotilla/relay-world.test-fixture.ts` runs the real `handler.js` over HTTP with in-memory ports; the
  people journey (`docs/agents/people-journey.md`) is the contract test for this seam.
- **Cross-area dependency on file contents.** `kinds.json` and the sealed `pond/meta`, `members`, `keys` shapes are known to
  Swift (`ios/SqueakCore`), `src/remote`, `src/flotilla` and `webapp` as well. The relay copies none of it but does name the
  kinds (see 5.3).

## 5. Leaks

### 5.1 One person's membership lives in five stores and handler.js reconciles them

- Evidence: `handlePondAccounts` (`handler.js:1028`) writes `acctponds/<user>/<pond>` with `role` and calls `people.setRole` only
  when a row exists (`:1050`-`:1053`). `handleOverview` (`:1088`) merges both with a fallback chain (`:1104`-`:1105`):
  `mine` is `inPeople.role === "owner" || v.ownerUserId === user.userId`, and `role` is `mine ? "owner" : inPeople ? inPeople.role :
v.role === "viewer" ? "viewer" : "member"`. Two sources answer "who owns it" and "what role".
- `indexRole` (`:1360`) and `handlePondPeople` (`:1374`) must update `acctponds` after `people.setRole`; `ejectAccount`
  (`:1265`), `handlePondLeave` (`:1310`), `restoreAccount` (`:1293`), `revokeAccountIn` (`:1336`), `removeAccountDevice`
  (`:1525`) and `/pond-revoke` (`:2156`) each touch some subset of: people tables, `acctponds`, `revoked/<pond>`, `devreqs` notes.
- `revoked/<pond>` is written in six places (`:1276`, `:1340`, `:1534`, `:2156`, plus `:1294` delete and `:2169` delete) and
  read in three (`:407`, `:502`, `:1479`). There is no function named for "this device is refused in this Pond".
- Overview counts members from `people.membersOf` when the Pond is in the tables and else lists the sealed `members` kind
  (`:1106`-`:1108`), and ducks from the `threads` kind (`:1109`), a count the relay can only know from sealed documents' ids.
- Consequence: the rule "removal is final at once on every device" (ADR 0004) is spread over about eight functions; a ninth
  caller can forget a store. The journey test catches the common paths, not each combination.

### 5.2 Role and permission checks are scattered and partly duplicated with the Mac

- 16 role literals in handler.js (`grep '"viewer"\|"owner"\|"member"' handler.js`), plus `people.js:327`, `:342`, `:365`.
  `isViewer` (`:391`) is the only Viewer-writes-nothing rule, called from the guest and device write paths; Owner-only checks
  are repeated as `pond.ownerUserId !== user.userId` in `handlePondInvites` (`:1785`, `:1762`) and in `handlePondPeople`.
- The same notion is also decided in `src/flotilla/permissions.ts` (`decide`) and in webapp and Swift; the relay's version is a
  subset by design (ADR 0006), but no document states which actions each side owns, and `/state` `me.can` does not cover what
  the relay refuses before the Mac sees it (Viewer posts, Owner-only invites).
- `role` validation (`member` or `viewer`) is open-coded at `:1438`, `:1783`, `:1846` and `:1049`; `INVITE_ROLES` exists in
  people.js (`:26`) but is not used by handler.js.

### 5.3 The same list or constant defined in several files

- The Pond-content kinds are listed twice, identical, in `feed.js:28` (`FEED_KINDS`) and `client-gate.js:13` (`POND_KINDS`), and
  again as partial lists: `scoped.js:16`-`:18` (guest and member write sets), `blobs.js:23`, `room-cloud.js:17`,
  `handler.js:106`, `:111`, `:262`, and the master list in `kinds.json`. Adding a kind means touching up to eight places; nothing
  derives "pond kind" from `kinds.json`.
- The Pond id regex is in `scoped.js:13` (`POND`), `rules.js:5` (`CHANNEL`) and `live/hub.js:23` (a copy, the hub cannot share
  code because it is bundled separately). `USER_ID` is `handler.js:130` (no dots or colons) while people.js `ID` (`:30`) and
  clean-start `USER` (`:13`) allow `.` and `:`; the same id is accepted in one place and refused in another.
- `INVITE_TTL_MS` is defined in `handler.js:194` and exported by `people.js:867` (and `FINISHED_KEEP_MS` is people.js only), and
  handler.js uses its own copy for `expiresAt`. `normEmail` is in `mail.js:7`, `handler.js:197` and `people.js:90`. `EMAIL`
  has three regexes: `mail.js` `EMAIL_STRICT`, `handler.js:198` (255 local part) and `people.js:29` (190).
- Relay-owned pk names are constants in handler.js (12 `*_PK`), tenants.js, room-cloud.js, blobs.js and clean-start.js
  (`MAC_OWNERS`, `ACCT_PONDS_PK` redeclared at `:11`-`:12`). A rename or a new pk needs `clean-start.js` to learn it by hand.

### 5.4 handler.js is the god file

- 2,315 lines, one closure, about 50 functions, every route family mixed: accounts and tokens, Mac provisioning and quota, avatars,
  Zoho OAuth, invitations and mail, People sheet, devices, overview, guests, blobs, store routes, notices. Header comment `:1`-`:103`
  duplicates the route list and is already stale in places (for example it describes `/account/devices` and the legacy
  `/invites/*` list at length but not `/ponds/<id>/share`).
- Dispatch order is the auth model: `handle` checks the gate, then public routes, then cookie/app-token routes, then
  calls `authenticate(req, route)` once. It returns one principal (`mac`, `refused`, `operator`, `relay`, `relayGiven`,
  `pondToken`, `accountToken`, `cliq`, `hist`) and the routes read that, not the credential headers. The canonical Mac-key
  header is `x-squeak-mac-key`; a non-operator `x-squeak-relay` is still looked up as a Mac key (deprecation shim,
  remove after the next relay release; iPhone `CatalystClient` still sends grants that way). Still reading headers
  directly: `accountUser` and `accountOf` (account tokens, shared with the pre-auth cookie routes) and `handleZohoPhoto`.
  `/changes` has its own early branch for account tokens before the general one. Pinned by `test/authenticate.test.ts`.
- `deps.people` is optional on 65 lines. Most invitation and People routes assume it and a few silently fall back (overview,
  `/changes`, leave); a relay without the people tables is no longer supported (02.9a).
- `invitesChanged` is passed to `people.onChange` and fans out a notice in handler.js, while `withRemovalNotice` wraps people in
  index.js. The relay publishes through two layers for one concern (`live-notice.js` and `publishNotice`).

### 5.5 Dead, legacy and temporary code kept alive

- The old Mac's `/invites/<id>/accept|decline` aliases (`handleInvitation(... legacy)`, `refusalOf(e, legacy)`) are gone (02.10); the
  version gate refuses Macs below 2.35.0 on Pond routes (`client-gate.js:14`). `GET /invites` (the list) stays for older apps.
- `TOKEN_ROUTES` forward in `appsail/server.js:10`-`:55` is labelled TEMPORARY until `squeak-live` replaces `/token`; `/token`,
  `/pond-stream`, `/live/token`, `/live/publish` and `publishNotice` to the shared channel remain. The `sharedNotice` flag is
  commented as an off-switch "once every client sends `channel`" (`:311`).
- Cliq: shared `CLIQ_KEY` fallback with `TODO(2027-03-01)` (`:2071`).
- Pairing-era surface in a people-first product: `/account/link`, `/account/unlink`, `/account/link-ticket`,
  `/account/device-request`, `/account/macs/*`, `GET /doc` and `/list` for the phone channel. Used by iPhone and the Mac (the
  owner parked iPhone, `ios-deferred`), so alive but not described as one family anywhere.
- `client/js`, `client/css`, `client/join.html` and `client/assets`: about 25,000 lines present in this worktree but
  git-ignored (`.gitignore:17`, only 3 files tracked, `docs/web-app.md:8`). Stale local residue; safe to delete from disk, never
  tracked. Not part of the build.
- UNMEASURED markers still in code: `index.js:85` (feed claim/range ordering), `blob-stratus.js:1`, `index.js:261` and the unverified `currentUser` shape
  (blob bucket). These are assumptions about the platform that tests with fakes cannot check.

### 5.6 Smaller leaks

- `handler.js` reads the project id fallback `53069000000381140` for the REST user lookup (`index.js:193`): config in code.
- `live/server.js` `createAuth` duplicates "who is calling" (account token or Mac key) that handler.js does in `accountUser`
  and `peopleUser`/`accountOf` (`:569`, `:1220`, `:1653`): three account-resolution helpers with slightly different rules
  (`allowToken`, Mac key stands for its account).
- The invite mail and preview limits (`INVITE_MAIL_*`, `INVITE_PREVIEW_*`, `DEVREQ_PER_MINUTE`, `PONDDEV_PER_MINUTE`,
  `AVATAR_WRITES_PER_HOUR`) are all hand-rolled counters via `spend` (`:1012`) while `tenants.js` has its own quota counters.
- add-on leakage: none found; `grep -rn addons cloud/catalyst-relay` outside node_modules returns nothing.

## 6. Deepening candidates

Ranked by leverage per risk. 1 helps 2 and 3.

1. **A membership module over the people tables: `pond-access`.** Owns the one answer to "may this account or device read or
   write this Pond, as what" and every transition (add, role change, leave, remove, delete, device removal, restore).
   - Interface sketch: `access.of({pondId, userId|deviceId}) -> {role, active, refusedDevice}`, `access.apply(change)` where
     `change` is `{kind:"add"|"role"|"leave"|"remove"|"delete"|"device-removed"|"invite-accepted", ...}`. Inside: people
     tables, `acctponds` row, `revoked/<pond>`, the `devreqs` note, the live removal notice, in one order.
   - Deletes: the open-coded sequences in `handlePondAccounts`, `ejectAccount`, `handlePondLeave`, `restoreAccount`,
     `revokeAccountIn`, `removeAccountDevice`, `indexRole`, `peopleNote`, the `/pond-revoke` branch, and the overview's
     fallback chain. About 300 lines leave handler.js.
   - Tests that become possible: a table-driven spec "after change X, every store says Y" over the memory ports; today it is
     the end-to-end journey only.
   - Risk: medium. `acctponds` is also written by the Owner's Mac (`/members/accounts`), so the Mac-driven add and the
     relay-driven transitions must go through the same `apply`. Ordering is the contract (ADR 0004: refusal first).
2. **Split handler.js by route family behind a small router.** `routes/{account,invites,people,devices,pond-store,blobs,avatar,zoho,quota}.js`,
   each `register(router, ctx)` where `ctx` is `{deps, people, access, tenants, send, readJson}`, and one explicit `authenticate(req)`
   returning `{kind:"relay"|"mac"|"account"|"pond-token"|"cliq"|null, ...}`. The auth order becomes a table in one file instead of
   an `if` ladder. Deletes the 1,000 lines of closure state sharing; keeps `createRelay(deps)` as the public interface.
   - Tests: auth matrix (each credential against each route family) as one test, today scattered over 25 files.
   - Risk: medium and mechanical; the route tests and people journey guard it. Depends on 1 for the people routes.
   - Status: the ladder moved in 04.9 (see `routes-<family>.js` above); the `handle*` bodies are still in handler.js.
3. **One `kinds` module.** Derive `FEED_KINDS`, `POND_KINDS`, write scopes, relay-owned and no-key-put sets from one table in
   `kinds.json` (`{kind, family: "pond"|"phone"|"relay-owned", feed, scopes:[...], keyPut}`), plus the shared id regexes
   (`POND`, `USER_ID`, `normEmail`, `EMAIL`, `INVITE_TTL_MS`). Deletes about 8 duplicate lists and 3 email regexes. Tests: adding a
   kind changes one line and a test asserts the old and new sets are equal (it would have caught a drift). Risk: low.
   Swift and Node must stay in step on the phone channel, so the generated fixtures need a re-run (`docs/agents/phone-channel.md`).
4. **A `relay-keys` module for relay-owned partition keys.** One file that names every non-channel pk and offers typed accessors
   (`acctPonds(user).list()`, `revoked(pond).has(device)`, `names`, `avatars`, `rateLimit(name, id, perMinute)`). `clean-start.js`
   uses it to know what to wipe. Deletes the 12 `*_PK` constants, the `spend` helper and the raw `deps.store` calls. Pairs with 1.
   Risk: low to medium.
5. **A people-first `Accounts` seam for the live service.** Make `live/server.js` `createAuth` and the handler's account
   resolution one `identify(req)` in a shared module (account token, Mac key, cookie). Deletes two of the three resolvers.
   Needs the live bundle's build script to copy one more file. Risk: low.
6. **Delete the legacy and temporary surface once the version gate has settled.** `legacy` invitation aliases, the shared
   `CLIQ_KEY`, `TOKEN_ROUTES` forward and `/token`, the shared notice channel, and (owner call) the pairing-era `/account/link*`
   routes. Deletes about 250 lines and about a dozen tests. Independent; do after the owner's answers in 7.
7. **Resolve the UNMEASURED assumptions with a live contract test.** The daily smoke (`docs/agents/people-journey.md`) already
   runs against a development relay; add the three UNMEASURED behaviours (insert refused on existing key, ordered range, stream
   shape) as named checks. Does not change code structure; closes the trust gap behind `feed.js` and `blobs.js`.

## 7. Open questions for the owner

- **Which is the truth for a Pond's name, owner and a person's role: the people tables or `acctponds`?** Today both, with a
  fallback. Recommend: the tables, and `acctponds` shrinks to a per-account pointer (`pondId`, `ownerKey`, `left`, `deleted`),
  because the tables are readable by the server and enforce uniqueness.
- **Do we still support a relay without the people tables (`SQUEAK_PEOPLE_TABLES` off)?** It costs 65 guards. Recommend: no, make
  the tables required and delete the fallback branches.
- **Can the old Mac `/invites/<id>/accept|decline` aliases and the shared `CLIQ_KEY` go?** Aliases: done in 02.10 (the gate
  refuses Macs below 2.35.0); `CLIQ_KEY` recommend: on its 2027-03-01 date.
- **Is the pairing-era account surface (`/account/link`, `/link-ticket`, `/device-request`) still a product feature?** The owner's
  rule is "no pairing codes anywhere" and iPhone is deferred. Recommend: confirm and mark it iPhone-only, then retire with iPhone.
- **Who enforces a Viewer?** The relay refuses a Viewer's Room post and command by account; the Mac also enforces `decide`.
  Recommend: keep both, but state in ADR 0006 that the relay is the floor and `me.can` the full answer.
- **May the relay answer `ducks` and `members` counts by document ids in `/account/overview`?** It reads the sealed `threads` and
  `members` id lists (`:1106`-`:1109`). That leaks the count of ducks but no content. Recommend: keep, and record it in the
  privacy statement, or move the counts into relay-owned rows written by the Owner's Mac.
- **Should the stale 25,000-line `client/` residue be deleted from disk?** Recommend: yes, it is git-ignored and unused.
