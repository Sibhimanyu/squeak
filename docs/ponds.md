# Ponds: multiplayer Squeak (Flotilla)

Ponds are on by default. `SQUEAK_FLOTILLA=off` disables them. The two-Mac flow is covered by
`src/flotilla/journey.e2e.test.ts` using a test store.

## Every project is a pond (local ponds)

Each project has a Pond. The host reuses the existing record for the project. A local Pond works without sign-in.
Its `local: true` record and key stay in `flotilla/ponds.json` until it is shared.

**The first invite publishes.** Sign in under **Settings › You › Account** to connect to Squeak's hosted relay.
The host publishes the Pond's metadata and the Owner's membership before the first invite goes out (`FlotillaService.prepareFirstInvite`). A failed publish keeps
the local Pond's ID and key so it can be retried.

**Starting a Duck is one operation (spec 22).** `POST /ponds/<id>/threads` answers an error only when the Duck did not
start. In a local Pond the steps that only matter for a shared one (the thread document, its events, presence) are skipped,
never thrown (`FlotillaService.putShared`); the thread is kept in `ponds.json`, and a local Pond's Ducks are still drawn
from this Mac's own chats (its view lists no threads and counts 0 needs-you, so nothing is counted twice). If a later step fails after the Duck is running (a shared
Pond whose cloud is down), the route still answers 201 with `{ thread, warning: { step, sentence } }`, to be shown on its own
control; `warning` is additive. Things a person asks for on purpose (change role, rotate key) still refuse a local Pond with
"This pond is only on this Mac until you invite someone."

Use [GLOSSARY.md](../GLOSSARY.md) for product terms. The wire and source still use names such as `project` and `thread`.

## Where a Pond lives

The Owner picks one of three steps for each Pond, from the chip under its name on the Mac (`PondPlacement`, SqueakMacCore):

1. **Only on this Mac** (`audience: "mac"`): a local Pond, today's default. New Ponds start here.
2. **On my devices** (`audience: "devices"`): published to the Owner's account, so it opens on the web and on the Owner's other
   signed-in Macs. Nobody else is in it.
3. **Shared** (`audience: "people"`): other people are in it or an invite is waiting. Reached only through Invite.

`audience` is on every Pond row, next to `sharing`, and the daemon alone decides it (`src/flotilla/audience.ts`, pure): `mac` while
local or a share is unfinished; `devices` for an Owner's published Pond with one member and no pending invite; `people` otherwise,
and always for anyone but the Owner. Pending invites are what the relay last said (`Invites.pendingCount`, refreshed by every read
of the invite record; a Pond that was ever invited counts as having one until the first read). The Mac without the word draws as before.

**On my devices** (`POST /native/ponds/<id>/sharing`, `FlotillaService.shareToDevices`): `PondEnding.share` first, then the account
index runs at once (not at the half-hourly pass) so the web lists the Pond right away, then the project's chats are shared into it
as visible threads: the threads the Pond already recorded are written again, then each open chat (not archived, Duck open) of the
project, newest first, at most 25, **one at a time** (the relay limits calls that run together). A chat that fails is counted in the
answer (`chats: { shared, failed }`) and never undoes the Pond. While the Pond stays on "devices" (`pond.devices`, set only by this
route) each new chat started in its project is shared too: `ChatStarter.onCreated` tells the bridge, which waits 1.5 s (the start
route shares the chats it makes itself, `mode: own`) and then shares the chat once. Forked or continued chats are not announced by
`ChatStarter`; they join at the next "On my devices". The first invite still sets every Duck shared so far Private when the Owner is alone.

**Only on this Mac** (`POST /native/ponds/<id>/unshare`, `PondEnding.unshare`, Owner only): refused with 409 and "Remove everyone from
<name> first." while anyone else is in the Pond or an invite is waiting (read from the relay now, not remembered). Steps, recorded
in `ponds.json` as `ending: { kind: "unshare", step }` and resumed like `end` (a failed step shows its sentence and Try again; start
resumes it): `cloud` (the relay's people records), `documents` (the Pond's sealed documents), `local` (`local: true`, `location: null`,
`sharingStarted`, `invited`, `devices` and the Owner-side state cleared; the threads stay recorded with their cloud batches reset). The
Pond keeps its **id and key**, so sharing it again is the same Pond: the relay's `deletePond` removes the owner's account pointer
(only other members' pointers are kept as a week-long `deleted` tombstone) and `POST /ponds/<id>/share` recreates the row.
Other signed-in devices of the Owner read it as ended ("<name> was deleted") until the Pond goes back on their account.

## Folders

`src/native/pond-folders.ts` (`PondFolders`) is the one owner of where a Pond lives on disk; `WorkspaceManager.folders` hands it out
and nothing else builds a Pond or Stream path.

```
~/squeak/<pond-slug>/main/               the Pond's main checkout
~/squeak/<pond-slug>/streams/<stream>/   each Stream (a git worktree)
```

- One container per Pond; Streams sit beside `main`, never inside it, so build and test tools in `main` never crawl into worktrees.
- Slugs are made from display names (`slugify`, `uniqueSlug`, `stream-names.ts`). A slug taken on disk (the disk ignores case) or
  claimed by another Pond gets `-2`, `-3`. `repos` and `workspaces` are never a Pond's slug. A Pond keeps its container once one of
  its Streams or its `main` is in it, so a rename of the Pond moves nothing.
- Clone, from scratch (`createBlankPond`, `{ blank: true, name }`) and a clone with no folder named all land as `<slug>/main`.
- **Add existing folder keeps the folder where it is** (nothing is moved or copied; the Pond may sit anywhere). Its Streams still go to
  `~/squeak/<pond-slug>/streams/<stream>`, so a Pond's Streams are always found in one place whatever the main's folder is. The
  container then holds only `streams/`. Disk clean-up lists that Pond's Streams there like any other.
- Streams of a Pond added from `~/conductor` and the like are made the same way; only the main folder stays out.

**Migration `pond-folders-v1`** (`src/native/folder-migration.ts`, session host, flag `pondFolderMigration`, Beta, **off by default**
until the owner approves it, `docs/flags.md`). One host-migrations key; the first pass runs before the host listens, then every 15 minutes
until nothing is left. Per Pond whose main is under `~/squeak/repos/` or loose under `~/squeak/`: `git worktree move` each live Stream of
`~/squeak/workspaces/<Pond>/<stream>` into `<slug>/streams/`, move the main to `<slug>/main` (a loose folder goes through a holding
folder so the container can take its name), `git worktree repair`, copy Claude's history of every moved folder under the new folder's
name (the old copy stays), then rewrite every stored path by prefix in one transaction per Pond (`store-path-rewrite.ts`: `projects.root_path`,
`workspaces.path`, `sessions.cwd`, `shown_artifacts.path`, `diff_comments.workspace_key` (`cwd:<path>`), `room_posts.canvases` (JSON), plus
`set-up-copies.json`; a test fails when a new path-like column is not covered). Chats of a moved Pond have their idle agent closed, so
the next message resumes in the new folder. Rules: `native.db` is copied first (`backup-before-pond-folders-v1`); nothing outside
`~/squeak` is ever moved (an add-existing or Conductor Pond only has its Streams under `~/squeak/workspaces` moved); a Pond with a chat
working or waiting (`isBusyStatus`, or a runner mid-turn), a running setup or run script, or a target that already holds something is
skipped and tried again; a half-done run is resumed from a journal in `~/squeak/.pond-folders-journal`, an item already at its target is
only recorded; a failed move or row rewrite puts the folders back; an archived row whose folder is gone is left as it is; nothing is
deleted (emptied per-Pond folders under `~/squeak/workspaces` are removed, anything else stays) and `README.md` in `~/squeak/repos` and
`~/squeak/workspaces` says where things went. The key is recorded only when no Pond is left. `runFolderMigration(deps, { dryRun: true })`
returns the plan (moves, row counts per column, Claude history copies, skips) and touches nothing; `formatMigrationPlan` prints it.

## Who can do what

A Pond can use any folder. Members see the Ducks that are not Private. By default,
Members work with Ducks on the Owner's Mac. The **Beta** flag `ownDucks` (`SQUEAK_OWN_DUCKS=on`; the old
`SQUEAK_POND_OWN_THREADS=on` is a deprecated alias for it) together with the Pond policy `runOwnDucks: members` lets a
Member of a joined Git Pond run their own Ducks and share their chats. Code moves through Git. Folder Ponds never.

**Who reads code in a Git Pond** (26.1b, #744): one pure answer, `accessOfStanding(standingOf(...), gitRemote)`: the Owner is
`owner`; anyone whose standing allows `run-own-duck` (flag AND `effectivePolicy(person).runOwnDucks`, so a per-person override
counts and a Viewer never does) in a Pond with a Git remote is `git`; everyone else is `remote`. `FlotillaService.accessOf`,
the Owner's diff gate (`ThreadHub`), visibility of a Member's own-Mac threads, and the directory `access` field (carried on
`DirRecord.access`, so `buildDirectory` reads no flag) all use it. Flag on with the policy off is the same as flag off.

A Member can read, view changes, post in the Room and answer, and message or steer a Duck when the Pond policy lets them (by default they say it in the Room); a Viewer only reads. The Duck's starter
handles approvals and Stop on the Mac that runs it. A question hold expires 2 minutes after its last renewal.
Other readers see who is answering.

- **Three roles: Owner, Member, Viewer, and the Pond policy** ([ADR 0006](adr/0006-pond-policy.md)). Only the Owner invites,
  removes, changes roles, renames, deletes, sets the policy and decides what a Member asked for. Approving edits and Stop
  are the Owner's alone, on every Duck in the Pond; a Member or a Viewer never. A **Viewer** reads and posts nothing (the
  relay refuses a Viewer's Room post and command too). A **Member** reads, posts in the Room and makes Tasks; what else
  they may do with Ducks is the **Pond policy**, three settings the Owner sets, each overridable per person:
  `reachDucks` (`room`, the default: Members talk in the Room and its decider picks or starts the Duck, no direct
  messages; `direct`: they may also message a Duck) and `startDucks` (`room`, the default: the decider starts Ducks for
  their Room posts and Tasks, no direct start; `members`: they start Ducks without asking; a refused Member asks the Owner per request, and a stored
  `members-approval`, retired in 13.1b, reads as `room` in `readPolicy`, also in an override) and `runOwnDucks` (Beta, spec 26, 26.1: `off`, the default, Ducks run on
  the Owner's Mac; `members`: a Member may run a Duck on their own Mac in a joined Git Pond. The action is `run-own-duck`: a Viewer never, the Owner and a local Pond always, a Member
  when this Mac's `ownDucks` flag is on AND `effectivePolicy(person).runOwnDucks === "members"`, or the Owner allowed that request once (`ctx.granted`); the flag is layered by
  `standingOf`, `decide` reads policy only. The refusal is the fixed sentence `OWN_DUCKS_OFF` ("Running your own Ducks is a Beta setting the Owner has not turned on."), askable under the policy, not
  askable when only the flag is off. A policy stored without the field reads as `off` and is never rewritten; `readPolicy` drops an unknown value. `me.can["run-own-duck"]` and `me.askable`
  carry it; `MemberPolicyView` adds `runOwnDucks` and `custom.runOwnDucks`. The Ask the Owner request kinds (`ASKABLE_ACTIONS`) do not include it yet: the ask transport arrives with 26.3). The policy is `policy` in the signed `pond/meta`
  document (with `overrides` by member id) and `LocalPond.policy` on each Mac. One pure function decides:
  `decide(actor, action, ctx, policy)` in `src/shared/pond-policy.ts` (re-exported by `src/flotilla/permissions.ts`; `standingOf` in `src/flotilla/pond-standing.ts` is the per-Pond answer built on it: role, `can(action)`, unknown role is a Viewer), asked only where requests arrive on the Owner's
  Mac (`verifyCommand`, `receiveStart`, the Room inbox `drain`) and before a Member's Mac sends. The pond view carries
  `policy`, `me.can` (action to `true` or the refusal sentence), `me.askable` (the refused actions an Owner grant could lift: a Member's `start-duck` and `message-duck` refused by the policy; never a Viewer's or an Owner-only action), `me.policy` and each member's effective `policy`; Mac,
  web and phone draw from them and compare no roles for these actions. "May this Duck start, and where" is one pure rule, `decideStart` in `src/flotilla/start-decision.ts` (asked through `FlotillaService.startDecision`, one `path` per caller; its header names them and the pinned disagreements D1 to D4). `FlotillaService` compares no role: permission checks are `standing.can(action)`, "this Mac's person is the Owner" (holds the keys: sign, rotate, delete) is `standing.owner`, and reads of another member's role are the `pond-standing.ts` helpers (`isOwnerMember`, `isPlainMember`, `isViewerMember`). The Owner sets it with
  `POST /ponds/<id>/policy { reachDucks?, startDucks?, runOwnDucks?, overrides?: { <memberId>: { reachDucks?, startDucks?, runOwnDucks? } | null } }`
  (a field set to null, or an override of null, takes the override away); changing a role stays
  `POST /ponds/<id>/members/<memberId>/role { role }`. Both take effect on the next read and the policy change is a Ripple.
  Migration: old documents' `caps`, presets, `muted`, `canStartTasks`, per-Duck `locked`/`allow`/`deny` and machine grants
  are ignored (an old Viewer is a Viewer, every other role a Member). The pond view sends no `caps`: surfaces read `me.can`.
- **A Member's Duck waits for the Owner** (only a request saved before 13.1b: nothing new is held by the policy; by default the Room's decider starts a Member's Duck, and under `members` it starts at once as the Member's). The Member's `start` command is verified on the Owner's Mac like any command,
  then recorded, not run: `LocalPond.requests` (an `AccessRequest`) (never in the cloud) holds who asked, the first message, agent, model
  and title; a Ripple says "asked for a duck". The pond view carries `starts` (all of them on the Owner's Mac with the
  first message; the Member's own on theirs, `mine: true`, title only, kept in `LocalPond.asked`). The Owner's Dashboard
  shows them in Needs you with Approve and Decline: `POST /ponds/<id>/starts/<requestId>/approve` starts the Duck through
  the normal start path (the Owner's default permission mode, never `bypassPermissions`) and delivers the first message,
  and the Member's Mac opens it by `requestId`; `.../decline` drops it and writes a Ripple ("declined the duck ...")
  whose `ref` is the `requestId`, which is how the Member's Mac stops showing "Waiting for <Owner>". A request lapses
  after a day; at most ten wait per Member; one from someone no longer a Member cannot be approved. The sender's Mac
  does not refuse a start any more; only a Viewer is refused ("Viewers can read but not send.").
- **A Member reads a Duck read-only (Member zoom).** In a shared (people) Pond the Owner's Mac shares every non-Private Room Duck's
  chat into the Pond by default (`FlotillaBridge.onChatStarted`, `FlotillaService.peoplePondOf`; once after start
  `backfillPeoplePonds` shares the open Ducks that have no thread and stamps older threads with `duckId`), through the same sealed
  `threads`/`tevents` documents (30-day window; no new relay kind). The thread document carries the optional `duckId`.
  `GET /native/ponds/<id>/ducks/<duckId>/timeline?after=<seq>` (`src/flotilla/member-zoom.ts`, a Member only) answers
  `{ threadId, events, lastSeq, gap, composer, asOf?, ownerOffline?, asOfLine? }`: `composer` is `{ mode: "room-mention" | "direct",
mention, canPost, refusal? }` from `decide(..., "message-duck")` (direct only when the policy allows it, else the Room @mention and the
  policy's own sentence); `asOf`/`asOfLine` appear only while the Owner's Mac is away. The Mac's source is `MemberDuckTimeline`
  (`macos/Sources/SqueakMacCore/Room/MemberDuckTimeline.swift`); `DuckOpenRoute.memberReadOnly` is the route a Member's Duck click takes.
- **Private Ducks.** A Private Duck is its starter's alone: its thread document and events are never written to the cloud,
  and every reader skips one that says `private`. Ducks shared in a Pond before its first invite are set Private by that
  invite (`LocalPond.invited`; a Pond that already has other members is past it); Ducks shared after are visible. Making
  one visible is the Duck's Private toggle (`POST /ponds/<id>/threads/<tid>/visibility { private: false }`).
- **Enforced on the thread's Mac, never trusted from the client**: `verifyCommand` reads the member list at that moment, so
  a role change takes effect on the next command and a client that skips its own check is refused with a fixed sentence
  ("Viewers can read but not send."). The sender's Mac checks the live member list too, not its cached role.
- **Mac UI**: People menu per member (Make viewer / Make member), the Dashboard's Needs you (Approve and Decline for a
  Member's Task or Duck; the Member reads "Waiting for <Owner>"), the thread
  header's Private toggle, composer disabled with the reason for a Viewer, rows of own threads carry the powered-by mark.
- **Phone and web**: the phone's pond-threads doc (`pondthreads`) carries optional `flock` and `access` (`canMessage`,
  `reason`), read by the Mac from the pond itself (`NativePhone.pondFlock`); older fields such as `locked` may still
  appear and are ignored. The web app derives what a role may do the same way, disables the composer for a
  Viewer with the reason and shows the powered-by mark. Approvals and Stop are never grantable.
- **Journey test** also covers a signed-in member (named from the account) messaging a thread. The way in is an email invitation held by the relay, so a test that needs a second Member writes one with `admitMember` (`src/flotilla/admit-member.test-fixture.ts`): the member document, the sealed key and token, the account index and the "joined" Ripple, as the Owner's Mac does.

## Limits

One in-memory limiter (`Quota`, `src/utils/quota.ts`) backs every per-person and per-Pond limit below; a restart is a fresh window, and a refused take records nothing.

| Limit                                                | Count                             | Window                         | Counted per      | Where                              |
| ---------------------------------------------------- | --------------------------------- | ------------------------------ | ---------------- | ---------------------------------- |
| Thread starts on the Owner's Mac                     | 10 (`START_PER_HOUR`)             | 1 hour                         | Member in a Pond | `FlotillaService.takeStartSlot`    |
| Artifact file fetches                                | 30 (`ARTIFACT_FETCH_PER_HOUR`)    | 1 hour                         | Member in a Pond | `FlotillaService.takeArtifactSlot` |
| Room posts from a Member's phone or web              | 60 (`ROOM_MEMBER_POSTS_PER_HOUR`) | 1 hour, by the post's own time | Member in a Pond | `RoomSync.takeSlot`                |
| Device adds (a Member's new device, a joined person) | 5 (`DEVICE_ADDS_PER_MINUTE`)      | 60 seconds                     | Pond             | `adoptDeviceRequests`              |

Duck limits (Streams per Duck and per Pond, messages, starts, images) are separate: see spec 07.8, "Duck limits" in `docs/specs/07-shared-pieces.md` (`src/native/limits.ts`).

## Trust

The phone channel's rule holds: **a Mac trusts a key, not a server.**

- Every pond has a random 32-byte **pond key**. Every document is sealed with it (AES-256-GCM, AAD = its path), so the cloud
  holds opaque boxes.
- Each member is a Squeak account with a P-256 **device key** per device (one for a first-time member; see "Members are accounts"). Every command is signed; the receiving Mac checks membership, role, the thread
  not being private, expiry (≤ 10 min) and a fresh nonce, then runs it through the host's normal send path.
- The way in is an email invitation held by the relay (docs/cloud-layer.md, "Invitations"); it never carries the pond key. The Owner's
  Mac signs the membership and seals the pond key to the person's devices.
- Removing a member rotates the pond key (a new key sealed to each remaining member's public key).
- A member's message drives an agent on the starter's Mac. So a thread running with `bypassPermissions` refuses other members'
  messages, and they never match the thread's "allow for this chat" rules unless its starter opts in.
- Accounts (Catalyst sign-in) name people: a member's `accountId` and display name come from the relay-verified Squeak account (see "Names"); the member key is still what authorises. A member with no verified account is the "Signed-out member".

## Transport

Shared Ponds use `CloudStore` (`src/cloud/store.ts`) on Squeak's hosted Catalyst relay. A Data Streams notice
wakes a read through the store. A Pond's stored `location` is a `PondLocation` (`service.ts`: a `CloudLocation`, or a member
device's `{ provider: "catalyst", relayUrl }` with no key). An old Realtime Database location still reads (the phone channel and
Cliq stay on it); `readPondLocation` maps anything else in `ponds.json` to null at load, so a Pond always loads.

Each Pond has one channel at `channels/<pondChannelId>/<kind>/<doc>`. The relay's `kinds.json` lists its document kinds.

- `pond`/`meta` — name, owner, gitRemote?, created.
- `members`/member id — name, public key, role, nest name, owner's signature.
- `threads`/thread id — title, starter, nest, agent, model, state, private, mode, updated.
- `tevents`/`<thread>-<seq>` — a batch of normalized thread events.
- `presence`/member id — online, viewing thread, typing, `at`; lives 4 min (older writers: 45 s).
- `holds`/request id — who is answering, expires 2 minutes after renewal.
- `tcmds`/command id — a signed message, steer or answer.
- `ripples`/time-ordered id — one activity line.
- `keys`/member id — the rotated pond key sealed to that member.
- `room`/post id — one Room post, written only by the Owner's Mac (see "The Room reaches Members").
- `rposts`/time-ordered id — a Member's Room message waiting for the Owner's Mac.
- Commands, Member asks, inbox documents and Room posts carry an optional idempotency `key` (`IDEMPOTENCY_KEY` in `src/shared/pond-wire.ts`), fresh per document, except a Member's Room post, where the Mac sends its own `key` (same on Retry) in `POST /native/ponds/<id>/room`; a reader drops an invalid key and still reads the document. The Owner's Mac dedupes keys for 7 days by sender (pond and member id): a repeated command is acknowledged without running, a repeated start returns the first Duck, a repeated inbox document is not posted twice; a failed attempt leaves its key free for a retry (`src/flotilla/idempotency.ts`).
- `rtasks`/task id (`:` as `-`) — a Task as Members see it, written only by the Owner's Mac.
- `memory`/`memory` — the Pond's Memory entries as Members see them, written only by the Owner's Mac (10.1c, below).

Live output is batched at 250 ms, never token by token. Each event has a per-thread `seq`; a client resumes from its last `seq`.
`tevents` keeps the newest 500 per thread; the starter's Mac remains the source of history.

Normalized event (`ThreadEvent`): `{ seq, at, type, ... }`, with type one of `user` (`by`, `text`), `agent` (`text`), `thinking` (`text`),
`tool` (`label`, `state`), `question` (`requestId`, `text`, `options`), `approval` (`requestId`, `label`; shown, never answerable
remotely), `resolved` (`requestId`), `state` (`state`), `changed` (`files`, `added`, `removed`, `paths` up to 200, and per-file `diff`
up to 64 KB on request through `tcmds` `diff`).

## Host routes (`x-squeak-token`, no CORS, under `/native`)

- `GET /ponds` → `{ ponds: [PondSummary] }`
- `POST /ponds` with `{ name, projectId? , rootPath? }` → `{ pond }`
- `GET /ponds/<id>` → `{ pond, members, threads, ripples, presence, holds, me }`
- `DELETE /ponds/<id>/members/<memberId>` → owner only; rotates the key
- Removed: `POST /ponds/join`, `POST /ponds/<id>/cancel-join`, `POST /ponds/<id>/invites`, `POST /ponds/<id>/invites/email`, `DELETE /ponds/<id>/invites/<inviteId>` and `POST /ponds/<id>/joins/<requestId>` answer 404 on the host. Invites are email only and live in the relay (docs/cloud-layer.md, "Invitations").
- `POST /ponds/<id>/threads` with `{ text, agent, model }` → own thread on this Nest; needs a git remote
- `POST /ponds/<id>/share` with `{ sessionId, private? }` → publishes a host chat as a thread
- `POST /ponds/<id>/sharing` with `{ pondId }` → On my devices (publish, list under the account, share the chats): `{ ok, sharing, chats: { shared, failed } }`
- `POST /ponds/<id>/unshare` with `{ pondId }` → back to Only on this Mac; 409 "Remove everyone from <name> first." while anyone is in or invited
- `POST /ponds/<id>/threads/<tid>/visibility` with `{ private }` → starter only
- `GET /ponds/<id>/threads/<tid>/events?after=<seq>` → `{ events, lastSeq }`
- `POST /ponds/<id>/threads/<tid>/messages` with `{ text, mode?: "queue"|"steer" }` → `{ ok, queued }` (on someone else's thread `queued` is true: it waits for the starter's Mac)
- `POST /ponds/<id>/threads/<tid>/answers` with `{ requestId, answer }` → `{ ok }` or 409 with who holds it
- `POST /ponds/<id>/threads/<tid>/hold` with `{ requestId }` → `{ ok, heldBy }` or 409 `{ error, heldBy }`
- `POST /ponds/<id>/presence` with `{ viewing?, typing? }` → `{ ok }`
- `GET /ponds/stream` → SSE; `event: changed`, data `{ pondId }`, never content

Shapes: `PondSummary { id, name, role, memberCount, threadCount, needsYou, gitRemote?, tint }`; `Member { id, name, role, nest: string | null, online, you }` (`nest` is null for a browser member);
`PondThread { id, title, starter, starterName, nest, agent, model, state: "idle"|"working"|"waiting"|"error", private, mode: "own"|"shared", sessionId?, permissionMode?, duckName?, open?, workspace?, branch?, participants?, updatedAt }` (`sessionId` is local to the starter's Mac and never written to the cloud; `permissionMode` is, so a guest sees why a message is refused; `workspace` and `branch` are the starter's workspace name and branch, filled when a chat is shared or an own thread is started from the host session's workspace; `participants: { memberId, name, lastAt (ISO-8601) }[]` is the starter plus everyone whose message ran in the thread, newest activity first, at most 50. The starter's Mac keeps the running set in `ponds.json` as turns pass through the bridge (private threads too) and republishes the thread document when someone new joins; other members read it from the document. All five are optional: older threads and older clients simply lack them, and every decoder must ignore what it does not know). `duckName` and `open` (08.4b) are the Duck's own name and false while it is Closed; the Owner's Mac writes them from the host (`HostPort.duck`) on every republish, and the web draws `duckName ?? title`, dimming a Closed Duck; absent reads as the title and Open);
The Duck document also carries `status?: { needsYou: { reason: "approval"|"question"|"plan", urgency?: "now"|"whenever" } }` (`urgency` 13.7c: written for a question or typed ask, absent reads as `now`), sealed by the Owner's Mac only while the Duck waits on a person (the shared `ChatNeedsYouReason` words; no `since`, so an unchanged Duck is never re-sealed for it; `looping`, `stalled` and `failed` are not written yet). `readThread` and the web's `readDuck` do not read it: they ignore it and still accept the document; `readThreadStatus` (`shared/pond-documents.ts`) does. A `question` event also carries optional `format` (`choices`|`text`), `urgency` and `recommended` (the index in `options` whose label ends "(recommended)"; labels are never edited because an answer is one of them). The Owner's own `members/<id>` document carries optional `needsYouOrder: string[]` (Duck document ids and `access:<key>`, `now` before `whenever`, newest first), written by the Owner's Mac from `Room.needsYouOrder` (read with `readNeedsYouOrder`); readers draw it and never rank. A typed ask has no host request, so it adds no `question` event; the thread document says `waiting` with the urgency.
`Ripple { id, at, actor, text }`; `Hold { requestId, by, byName, until }`;
`Presence { memberId, online, until, viewing?, typing? }`
(`typing` is the **thread id** being typed in, not a flag; `POST .../presence` takes the same: `{ viewing?, typing? }` as ids);
`me { id, name, role, nest }`. `PondSummary` also carries `projectId?` (local to the host: the project the pond was made from, set by
`POST /ponds { projectId }`, never written to the cloud or an invite) and `status`. A 409 from `hold` and `answers` is
`{ error: "<name> is answering", heldBy: "<name>" }`; a pending device returns its state with no shared content.
The Mac's decoders are pinned to the real answers saved by `scripts/make-pond-fixtures.ts` in `macos/Tests/SqueakMacCoreTests/Fixtures/ponds/` (deterministic; `--check` fails when they are stale). Roles: `owner`, `member`, `viewer` (viewers only watch).

## Wire details (as built, `src/flotilla/`)

- Document: `{ box, sig, device, at }`. `box` = `<keyVersion>.` + base64(nonce12 || AES-256-GCM ciphertext || tag16), AAD = the
  document's path. `sig` = ECDSA P-256 / SHA-256, `r || s`, over the UTF-8 bytes of `<path>\n<box>`; `device` = the signer's member
  id (`base64url(sha256(publicKey)[0..12])`, so an id is derived from a key, never claimed). A reader drops any document whose
  signature does not verify under the key the members list gives that id.
- Who signs what: `pond/meta`, `members/*` and `keys/*` by the owner (the pond key alone cannot forge a member);
  `threads/*`, `tevents/*` by the starter; `tcmds/*`, `presence/*`,
  `holds/*`, `ripples/*` by their writer. `keys/<member>` is the pond key sealed to the member's public key (ephemeral ECDH,
  HKDF-SHA256, AES-256-GCM) and signed by the owner; rotation writes a new key version, old versions still open old documents.
- A pond is its channel: pond id = channel id (`channels/<pondId>/<kind>/<doc>`, 22 to 64 url-safe characters).
- Commands (`tcmds`): kinds `message`, `steer`, `answer`, `diff`, `start`; anything else (`approve`, `stop`, ...) is "not a command this Mac
  runs". `answer` runs only for a `question` request. The starter's Mac checks, in order: member, signature, current key version,
  readable, thread is its own, role (viewer refused), thread not private, expiry, life <= 10 min, issued not > 2 min ahead, nonce
  new (kept until expiry). It then deletes the command whatever the outcome; a refusal is a fixed sentence in the ripples.
- Messages from others are refused while the chat runs `bypassPermissions`. While a member's work runs the host skips the chat's
  "allow for this chat" rules (`SessionHost.setGuestTurn`, a Member's turn); the starter's own turns still use them. Each member message is preceded
  in the starter's transcript by a note "<name> sent the next message." and its `user` event carries `by` and `byName`.
- Holds: first writer wins, read back after writing; a hold someone else owns answers 409 naming them. The starter's Mac refuses an
  `answer` whose sender is not the holder, and deletes the hold when the request resolves. A late answer is 409 ("already answered").
- Events: batches of up to 250 ms, one `tevents` document per batch named `<thread>-<firstSeq>`; the newest 500 events are kept;
  a resume past a pruned range reports `gap`. A private thread has no thread or event documents at all (making it private deletes
  them; making it public again backfills from the chat).
- Presence lives 4 minutes (`PRESENCE_TTL_MS`; an older writer expires after 45 s); the host writes it only when it changed (at most every 5 s) or every 2 minutes; ripples keep the newest 100.

## Web guests

Some people only need a shared thread and will use a web app (desktop or phone) with no Squeak install. Nothing in the model
assumes a Mac.

1. A member may have **no Nest**: `nest: null`, `client: "web"`. They watch, see diffs, message, steer and answer on shared threads
   exactly like a member, but cannot start own threads or share chats (there is nothing to run them on).
2. Everything a member does is **browser WebCrypto**: ECDSA P-256 signatures (raw `r || s`, the public key as a raw uncompressed
   point, the private key PKCS#8), AES-256-GCM with additional data, ECDH P-256 + HKDF-SHA256, HMAC-SHA256. The canonical signing
   encoding is the UTF-8 of `<path>\n<box>`. `src/flotilla/fixtures/web-vectors.json` has a vector for each (signature, sealed
   document, rotated-key envelope, join proof, member id; the join proof is kept for the web's own tests); `crypto.test.ts` verifies them with `crypto.subtle` alone.
3. A browser member is **not handed the store-wide relay key** (it opens every channel in the store). When the owner's Mac lets them in it asks the
   relay for a pond-scoped token (`POST /pond-token { pondId, memberId, ttlSec }`, relay key required), which the member receives
   sealed to their member key. `cloud/catalyst-relay/functions/squeak_relay/scoped.js` + `handler.js` implement it:
   - `pt.<pondId>.<memberId>.<expiry>.<mac>`, HMAC under the relay key; sent as `x-squeak-pond-token` instead of `x-squeak-relay`.
   - Valid only for `/doc` and `/list` inside that pond's channel; writes only to `presence`, `tcmds`, `joins`, `holds`, `ripples`,
     `rposts` (never `room`, `rtasks`, `memory`, `members`, `keys`, `threads`, `tevents`, `pond`). Reads are of sealed documents only.
   - Revoked on removal (`POST /pond-revoke`, a record in the store the relay checks on every request); a new token lifts it.
   - Data Streams: a guest may subscribe only to its pond's own channel (`POST /pond-stream { name }`, channel name derived from a hash
     of the pond id), which the relay also notifies on every write in that pond; it never gets the store-wide `/token`.
     The flotilla service issues and stores these tokens, and a member's store is opened with the pond token (`storeFor` in
     `src/flotilla/index.ts`). The SDK call that creates a pond's stream channel is not wired (the relay answers 503 until the
     channel exists). The web UI is the new `webapp/` (the old `web/join.html` guest page was deleted in #138)
     (docs/web-app-v2.md); it reads the change feed, so it works without that channel.

## Tasks, claims and scope locks (removed)

Removed 2026-11-26 (#122): the `tasks`, `claims` and `locks` kinds, `coordination.ts`, `tasks.ts`, `scope.ts` and their routes (`/ponds/<id>/tasks`, `/locks`). The Room's own Tasks (`rtasks`, below) are the only Tasks. The same change removed the `ripples` and `presence` kinds and the `grants` kind: what happened in a Pond is a Room line from the Owner's Mac, and who is online comes from live connections (cloud-layer.md, "Live notices").

## Ending a Pond, and sharing one (#142, #143)

`src/flotilla/pond-ending.ts` (**PondEnding**) is the one module that owns every way a person's relationship with a Pond
ends, and the one way a Pond becomes shared. It alone decides local versus shared; surfaces draw what it returns. The service
supplies each step (`FlotillaService.endingPort`), the module owns the sequence and the progress record.

- `offer(pondId)` is `{ primary: delete | leave | forget, words: { menu, title, message, button }, blockedBy? }`, sent on every
  Pond row as `endOffer` (with `sharing` and, while unfinished, `ending: { kind, line, failed? }`). A local Pond: Delete is Remove
  from Squeak (folder and files stay). A shared Pond, Owner: "Delete for everyone". Anyone else in it: Leave. An ended join: Remove.
- `end(pondId, kind)` (`POST /native/ponds/<id>/end { kind }`; `/delete`, `/leave`, `/forget` are the same module): cloud
  first, then local. Delete (shared): `tell`, `revoke`, `cloud` (relay), `documents`, `forget`. Leave: `cloud`, `owner`, `forget`.
  Each step is recorded in `ponds.json` (`ending: { kind, step, failed? }`) before it runs; a failure is never swallowed: the
  row reads "Couldn't finish deleting <name>" with the sentence and Try again, and a retry or the next start (`resumeEndings`)
  resumes at that step. A relay 404/405 on the cloud step means it was already ended.
- A local Pond has no one in it, so its Delete is **Remove from Squeak** ("Squeak forgets this folder and its Pond. The folder
  and its files stay on your Mac."): `end` runs the host's own project removal (`FlotillaOptions.removeProject`, which refuses
  with its sentence while a chat works), so the project and the row leave the sidebar together. Adding the folder again makes a
  Pond again.
- `removeMember(pondId, memberId)`: the account index call that cannot be made is recorded (`unindexed`) and settled by the
  retry or at start; it says "Couldn't finish removing them" instead of swallowing the failure.
- Remove from Squeak (`DELETE /native/projects/<id>`): a project whose Pond is shared answers 409 with the sentence "Removing X
  from Squeak deletes the Pond for everyone"; with `?endPond=1` PondEnding ends the Pond first, and only then does the project go.
- `share(pondId)` (`POST /native/ponds/<id>/sharing`) is idempotent and resumable: publish (meta, Owner member document), then
  make the Pond exist at the relay (`POST /ponds/<id>/share { name }`). `sharing` is `local`, `sharing` (started, not finished) or
  `shared`. Invite calls it first, so every Pond the person owns can invite, with no Ducks and no cloud record. The relay's
  invite route refuses a Pond it was not told about (404 `unknown-pond`), but still makes one when the invite names it
  (`pondName`), so Squeak for Mac 2.35.5 and older keep working. The Mac no longer sends `pondName`: every relay has the share
  route, so a 404 or 405 on it is an error that stops the invite (the Pond stays `sharing`, and the next invite tries again).

## Members are accounts (2026-11-17)

A pond member is a person's Squeak **account**, not one device's key. Someone who joined in a browser and later signs in on
the Mac app (or the iPhone app) gets the pond there with no invite, no code and no approval prompt. Each device still has its
own key; the member is the account those keys belong to.

- **Data model: devices live in the member document.** `MemberDoc` (owner-signed, sealed with the pond key, as before) gains
  optional `devices: [{ id, publicKey, boxKey, client: "mac"|"web"|"ios", nest?, addedAt }]` and `primaryRetired?: true`. The
  document's own `publicKey` (and `id = memberIdOf(publicKey)`) is device number one, so every existing single-key document is
  already a one-device member and is read unchanged; old clients that do not know `devices` still decode it and simply treat the
  member as their first key. A separate device document kind was rejected: role, names and removal
  are already one owner-signed document per member, and a second document would need its own ordering against it (a device could
  outlive a removal, or be listed before the key reached it). `id` of a device is derived from its key and a reader drops a
  device whose id is not its key's, repeats, or is past 8 (`MAX_DEVICES_PER_MEMBER`). `boxKey` is the key a pond key is sealed
  to; it equals `publicKey` for every client today. `primaryRetired` is how the first key is removed on its own: the member id
  (a hash of that key) must not change, so the document keeps `publicKey` and stops counting it.
- **Signatures.** A signed document's `device` field stays the **member id**; it verifies under any of the member's current device
  keys (`keysOfMember`). So `verifyCommand` and every reader (threads, tevents, presence, holds, ripples, tasks) accept a
  second device without knowing about it, and thread starters, holds and nonces (all by member id) apply to
  every device. A device that is not the first finds itself by its key id among members' device ids (`memberOfDevice`) and acts as
  that member (`pond.memberId`). Its `keys/<deviceId>` document (the pond key and a per-device pond token, sealed to its `boxKey`,
  signed by the owner) is read by its own key id.
- **The trust argument.** "A Mac trusts a key, not a server" stays the default. The one exception is the one a person's own
  devices already have (docs/remote-channel.md, "Web accounts"): a device whose request the relay wrote for account X is added by the
  owner's Mac only when a member document of that pond carries `accountId` X. The owner's Mac is the only writer (it holds the owner
  signing key), and it seals the current pond key to the new device's key; no pond key travels unsealed, and the relay never holds
  one. The relay can vouch for an account only as it already could (it could forge an own-device request);
  a forged claim reaches at most the pond of an account the owner already listed. A member with no `accountId` (joined signed out)
  cannot attach devices: they are invited again by email, and nothing claims such a member for an account. The owner's own member document
  never takes devices (its signing key lives on one Mac).
- **Relay (1.7.0), routes.** (1) `POST /ponds/<pondId>/members/accounts` `{ ownerKey, name?, add: [userId], remove: [userId] }`,
  the pond's own Mac only (`channelAllowed`, the same ownership the other owner routes use) or the operator's key: the **account
  index**, relay-owned rows `acctponds/<userId>` / `<pondId>` = `{ ownerKey, name?, at }`, written only by that route and read only
  by (2). The owner's Mac writes it when it approves a member that has an `accountId`, on removal, and every 30 minutes for every
  member (so existing members of older ponds join the index at the first pass; `reconcileAccountIndex`). (2) `GET /account/ponds`:
  a Mac's own key or an account token (`x-squeak-account`); never the operator's key, a pond token or nobody (401). Answers
  `{ ponds: [{ pondId, ownerKey, name? }] }` for the caller's own account only. `ownerKey` is what a new device pins; like a short
  code's details it comes through the relay, but it only lets a hostile relay show a fake pond: the real pond key never reaches
  anyone but a device the real owner's Mac adds. (3) `POST /account/pond-devices` `{ pondId, publicKey, boxKey?, client, nest? }`
  (same callers): the account must be in that pond's index (403 `pond`), at most 10 requests a minute per account (429 `rate`), a
  device the owner removed is refused (403 `removed`, the relay's revocation record). It writes the relay-owned plain document
  `channels/<pondId>/devreqs/<deviceId>` = `{ v:1, reqId, userId, email, name, publicKey, boxKey, client, nest, at }` (no client
  token can read or write that kind; its presence **is** the attestation) and answers
  `{ reqId, token, expiresAt }`: a join-scope pond token for that device id (24 h), with which the device reads what the owner
  writes back. `deviceId = base64url(sha256(publicKey)[0..12])`, so a retry replaces itself.
- **Owner's Mac.** On each refresh `adoptDeviceRequests` lists the pond's `devreqs`; for each it checks the request is well
  formed (both keys on-curve P-256, the id is the key's, at most 24 h old), that a **member of this pond has that `accountId`** (or the account is the Owner's own, as the relay attests this Mac's account:
  the Owner's browser and other Macs are adopted as devices of the Owner, never a second signing key), that the member has fewer than 8 devices, and that at most 5 devices were added to this pond in the last minute (the
  rest stay on the relay). It then writes `keys/<deviceId>` (the pond key and a device token) **before** the member document lists the
  device, deletes the request. No Ripple and no event: a device is never shown in a pond (#129). A request for
  a device already listed only sends its key again.
- **This Mac as a later device.** `syncAccountPonds` (at start, on sign-in `POST /native/ponds/sync-account {}`, at most every 5 min
  from list/refresh) calls `GET /account/ponds`; for each pond this Mac has no record of, it sends a device request and keeps the
  returned token as a pending pond with `deviceJoin: true` (no invite and no approval screen). The ordinary refresh finds the
  member whose devices include this key, takes the pond key from `keys/<its id>` and the pond is active. A request nobody answers
  in a day, or a token the relay refused, leaves nothing behind and is asked again later. A pond already here in any state is left
  alone; a refused request is not repeated for 15 minutes.
- **Removal.** Removing a member (owner) revokes **every** device's token, writes each a "removed" note, removes the document, drops
  the account from the index and rotates the pond key, as before. `removeDevice(pondId, memberId, deviceId)` (`POST
/ponds/<id>/devices/remove`) removes one device (the last one is the member): its token is revoked at the relay (so it can never
  ask again), it gets the note, the member document drops it (or sets `primaryRetired`) and the pond key rotates; the person's other
  devices keep working. A member ends one of their own devices with `POST /ponds/<id>/devices/remove-mine { deviceKeyId }`: a
  Ripple "removed my device <id>" that the owner's Mac reads (only for a device the writer owns) and then does the same removal;
  `view()` hides that Ripple (and any older "added/removed a device" one), and the removal writes none.
  Leaving a pond is leaving as a person: every device goes.
- **Surfaces.** `view().members[]` is one row per person and carries nothing about devices (no count, no `ownDevices`; older
  clients treat both as optional). Neither the Mac's People list nor Pond settings mention devices. Devices live in Settings ›
  Your devices (Mac), one list for the account: `GET /native/ponds/account-devices` (the account's devices, this one marked) and
  `POST /native/ponds/account-devices/remove { deviceId }`. The relay removes the device from the account and writes
  `revoked/<pond>/<deviceId>` for every Pond the account is in, so its tokens are refused at once, and a relay-owned removal
  note `{v:1, reqId, userId, gone:true}` in each Pond's `devreqs`; each Owner's Mac reads it when online (`dropAccountDevice`):
  seals the device a removal, drops it from its member and rotates the key (a rotation that failed is finished by the next
  pass). A device registers itself under the account when it syncs (`POST /account/devices`) or asks to join a Pond. A new
  device's Pond is `status: "pending"` with `connecting: true` and the sentence "Connecting: waiting for <Owner>’s Mac" until the
  Owner's Mac seals the key; the Mac draws it with no button. The web signs in, asks `GET /account/ponds` on load and requests each pond
  it does not hold. The iPhone reads shared Pond and Room views through the Mac. See “The Room on iPhone” below.
- **Leave, Remove and Delete (issue #128).** Each is final at once in the relay (`ejectAccount`): the membership row ends (feed and
  blob reads are refused, the live hub drops their subscriptions through `withRemovalNotice`) and every device of the account is marked
  revoked. The routes are #138's: `POST /account/pond-leaves { pondId }` (the person leaving; 409 for the Owner; idempotent; also covers
  someone in the people table but not yet in the index), `DELETE /ponds/<id>/members/<userId>` (the Owner removing; 404 not a member;
  409 the Owner; deletes the index row) and `DELETE /ponds/<id> { name }`. `members/accounts` removals are a removal too. Each leaves the
  `peopleNote` (`devreqs/pn-<act>-<userId>`); the Owner's Mac reads it in its device pass and `applyPeopleNote` runs
  `applyAccountGone`: drops the member, rotates the key, writes the Room line ("Asha left", said by the person; "Sibhi removed Asha"),
  and records the person in `pond.departed`. Their posts stay in the Room as "<name> (left)" or "Former member" (`author.standing` in
  the cloud Room doc, read by `Room.toPosts` and the Member's Room read). Their own Mac deletes its copy when it next learns it was
  removed (`wipeLocalCopy`: snapshot, file cache, in-memory Room state, a "wiped" event, `pond.keys` emptied), and at once when leaving.
  Accepting a new invite clears the revocations and the notes, so coming back is the same person with every key version.
  **Delete a Pond:** the Owner's Mac seals each Member's device a `{ removed, deleted }` note and waits `deleteGraceMs` (2 s) before ending
  tokens; the relay's `DELETE /ponds/<id>` also keeps each Member's index row for a week marked `deleted: true` (listed by
  `GET /account/ponds`, dropped after a week), so a device that missed the note still reads it. The device shows `status: "removed"`,
  `deleted: true` and "<Pond> was deleted." Mac UI: Pond ⋯ › "Leave <Pond>…", the sidebar row's "Leave pond…", one confirm ("Your
  messages stay in the Room under your name. To come back you need a new invite from <Owner>.").
- **Migration.** Nothing is rewritten. Existing documents are one-device members. An owner's Mac adds the accounts of members that
  have an `accountId` to the relay index at its first pass after the update; a member who joined with no `accountId` stays one device
  and is invited again by email to attach an account. The email copy "you can add the Mac app later" is now true.

## Invitations (#126)

Invites are email only and one record in the relay (docs/cloud-layer.md, "Invitations"; docs/spec.md, "People and remote").
The old machinery on the Owner's Mac is gone: long `squeak-pond:` codes, copied links and the `/join#` link, six-character
codes, the matching words, join requests with their proof, the Owner's approval (`join`, `decideJoin`, `startJoinDecision`,
`cancelJoin`, `revokeInvite`), `inviteByEmail` and its mail, the `LocalInvite` records (and their codes) in `ponds.json`
(dropped at start), the `joins`/`joinids` use and the relay port's `attest()`, the Telegram and Cliq invite and approval
cards (`fleet/pond-invites.ts`), `guestInviteBase`, and per-browser web guests. The host routes for them answer 404.

What stays: `FlotillaService.prepareFirstInvite(pondId)` (publishes a local Pond and sets the Ducks shared so far Private
before the first person comes in), member and device tokens, `sendKeyTo` (the pond key sealed to a person's devices), the
account index, devices, roles, rotation, Private Ducks and the Room lines. A Pond's status `declined`, `expired` and `revoked`
remain in the type so an old `ponds.json` row still reads; nothing writes them now.

### The invited person's side (#127)

An invitation for the Mac's account is read from the relay's record, never made up locally. Host routes (token-gated, under
`/native/ponds`): `GET /invitations` answers `{ invitations: [{ id, pondId, pondName, inviter, role, state, expiresAt }] }`
(`state` is `pending`, to answer, or `joined`, a Member in the cloud whose Pond the Owner's Mac has not opened to this
account yet); `POST /invitations/<id>/join` and `/decline` change state on the relay's answer only. The list is read at most
every ten seconds and keeps its last good answer when the cloud cannot be reached.

Join makes the person a Member in the cloud at once; the Pond is a `status: "pending"`, `connecting: true` row ("Connecting:
waiting for <Owner>’s Mac") that the real Pond replaces once the Owner's Mac, on its pass over the invite record, lists the
account and seals the key to the device that asks (a first device is made a Member once per invite; a person removed later is
not let back in by the same invite). Decline asks nothing of the Owner's Mac.

The Mac shows pending invitations as an Invitations block in the sidebar and under Needs you on the Dashboard, each with Join
and Decline; Join opens the Connecting Pond. One macOS notification per invite, ever (`PondInvitations.notes`, announced ids
kept in `UserDefaults`). The old "Waiting for approval" card, its Cancel request button and `cancelJoin` are gone.

## Names (2026-11-13)

Nobody types or changes a name; a person is called by their Squeak account (Catalyst sign-in: Zoho, Google, email).

- **Where it lives.** The relay keeps `names/<userId> = { name, email, at }` (relay-owned pk, no `/doc` or `/list` path reaches it), written only from a verified sign-in: any cookie call (`/me`, `/account/app-token`, `/account/link-ticket`). A token sign-in (`x-squeak-account`) reads it back, so `/me` answers the name to a Mac. The Mac keeps it in `cloud.json`'s `hosted.name` at sign-in (`HostedCloud.signIn`). `identity.name` is always the account's name, else its email, else "Squeak member" when signed out: the Mac's own user name (`id -F`) and whatever `identity.json` saved are never read, there is no per-pond name and no rename. A member document carries the account's `email` (optional; older hosts omit it) and the pond view serves it as `members[].email`; the Mac draws it under the name in People and on hover in the Room.
- **The member document carries the name.** `name` = the account's name, else its email, and `accountId` = the relay's `userId`; a Catalyst member with no `accountId` is "Signed-out member" and has none to attach devices to. What a person's own app calls them is never shown.
- **Staying fresh.** Per pond, at most every 30 minutes and at the pond's next refresh, an owner's Mac calls `POST /account/names { ids }` (relay or Mac key, at most 50 ids, answers `{ names: { <userId>: { name, email? } }, self? }`) and rewrites a member document (owner-signed) only when a name differs; its own document follows its account. A member document without `accountId` on a Catalyst pond reads "Signed-out member" in the flock and Ripples (the stored name is kept for old docs; such a member cannot attach an account or devices: they are invited again by email, see "Members are accounts").
- **Photos.** The relay holds a photo per account (`/account/avatar`), but a hosted Mac's key may read only its own account's (`403` for another's), so a member's photo is not fetched; the transcript uses initials on a colour derived from the member id. Showing photos needs a relay decision about who may read a co-member's.

## Changes and new threads across Macs (2026-11-13)

**Sidebar.** Threads someone else started (in a pond shared with me, or a member's in my own pond) are rows under their pond in the normal tree (`SharedThreadRows`, SqueakMacCore): newest first by last activity, ties by title, a chat row plus the starter's 16 pt avatar, the state mark (working, a question waiting on me; an approval waits on the starter and shows no mark, only a tooltip), and the age. A row opens the thread in the workbench (`PondThreadView`). A private thread never has a row (the host never lists it for anyone but its starter), my own threads are the chats the tree already has, and a finished thread drops off after a day unless it is open.

**Changes on someone else's thread** (`tcmds` kind `diff`, answered in `tevents`). A member's Mac writes a signed `diff` command (optionally `path`); the starter's Mac answers with a sealed, starter-signed document `tevents/<thread>-r<command id>` = `{ result: { id, threadId, to, at, expiresAt, files: [{path, changes?}], summary?: {files, added, removed}, patch?: {path, text, truncated} } }`. The event reader ignores it (its id is not `<thread>-<seq>`). Rules: only members and viewers of that pond (a viewer may read: reading changes is watching), never a private thread, `path` must be one of the changed files (no `..`, no absolute path, so it cannot name another file on that Mac), a patch is capped at 1 MB (`truncated`), the answer lives 10 minutes (`DIFF_RESULT_TTL_MS`; the Mac deletes it from the list it keeps, swept at each command pass, no listing of the cloud) and a thread made private makes it unreadable to everyone but its starter. No polling: the Mac asks when the Changes pane opens, when a file is picked and when the thread's turn ends (the starter's new `changed` event); it reads the answer when the pond says it changed. Routes: `POST /ponds/<id>/threads/<tid>/changes { path? }` answers `{ ready, requestId, result? }` (your own thread answers at once, `requestId: "local"`; someone else's `202 { ready: false, requestId }`) and `GET .../changes?request=<id>` answers `{ ready, result? }`. The Mac draws the normal Changes rows, read-only.

**Artifacts across Macs** (`tcmds` kinds `artifacts` and `artifact`, answered in `tevents`). A remote member sees the owner's outputs, never code. Pond-level commands (no thread): only the owner's Mac answers; members and viewers of that pond (the `see` cap must be on), a limit of `ARTIFACT_FETCH_PER_HOUR` (30) file asks per member per hour. The answer is a sealed, owner-signed `tevents/art-r<command id>` = `{ artifacts: { id, to, at, expiresAt, ownerName, items: [{path, name, kind, duckName?, branch?, source, modifiedAt, size}], file?, error? } }`; every document lives 10 minutes (`ARTIFACT_RESULT_TTL_MS`, swept like diff answers). `path` is a wire id (16 hex of a hash of the absolute path), never a path. The list is `Artifacts.shareable`: no source-code kinds (`other`), nothing a private thread or private duck produced, found files proven by real path to sit in a pond folder; at most 150 rows. `artifact` takes an id and is served only if it is in that list right now (so no arbitrary path, no `..`), at most 25 MB (`MAX_ARTIFACT_BYTES`; else `error`). A file travels in 360 KB chunks (`art-r<id>-<n>`, written before the result so a result means every chunk exists; the relay's document cap is 900 KB), with its size and sha256 in `file`. Routes on the member's Mac: `POST /ponds/<id>/artifacts` then `GET .../artifacts?request=<id>` answers `{ ready, result?, error? }`; `POST .../artifacts/fetch { path }` then `GET .../artifacts/fetch?request=<id>` answers `{ ready, progress?: {have, total}, error?, file?: {path, name, kind, size, ownerName?} }` (each GET pulls chunks for a few seconds; `file.path` is the checked copy under `<support>/artifact-cache/<pond>/`, pruned to a week, 40 files, 400 MB, and removed on leaving). The Mac's Artifacts tab in a remote pond asks when it opens (and on Refresh), header "From <owner>'s Mac"; an owner who does not answer in 25 s reads "<owner>'s Mac didn't answer". iPhone and web: not yet.

**Starting a thread on the owner's Mac** (`tcmds` kind `start`). A pond with no Git remote (or a project this Mac does not hold), or a person choosing "Runs on <owner>'s Mac", sends `POST /ponds/<id>/start { text, agent, model, title? }`: a signed `start` command (no thread id, `text`, `agent`, `model`, `title`, `requestId`; no permission or workspace field). Only the pond owner's Mac runs it; it checks the usual command rules plus role (member or owner of the pond, never a viewer), that the owner's Mac holds the pond's project, a limit of `START_PER_HOUR` (10) per member per pond per hour (in memory), then makes a normal native chat in the pond's folder (Main for a git pond, the folder for a plain one) in the owner's default permission mode, **never `bypassPermissions`** for someone else's thread, with the member as the thread's `requester` and first participant (the thread document's optional `requester: { memberId, requestId }`; a Ripple "<member> started <title>"). It is published like any thread, so everyone sees it, and the owner sees an ordinary chat. The member's Mac opens the thread when a pond read shows one carrying its `requestId`; if none comes in five minutes it says so. Not for the owner's own Mac: the owner starts in the normal way.

**The start answer** (spec 22, `ChatStarter.plan` in `src/native/chat-starter.ts`). `GET /native/ponds` carries `start` on every Pond: `{ may, runsOn: "here" | "owner" | null, where: "pond" | null, refusal: null | { reason: "viewer" | "policy" | "not-held", sentence }, defaults: { agent, model } | null }`, the one daemon answer to "may this person start a Duck here, which Mac runs it, where, with which defaults, and if not why". The Owner (and any local Pond) starts `here`; a Member of someone else's Pond is `owner` (the signed `start` ask above) whether or not this Mac holds the project or a remote exists (the Beta `ownDucks` flag plus `runOwnDucks: members` on a Git Pond runs a Member's Duck `here`). `where` is always `pond`: a git Pond's main folder (Main read-only for Ducks) or a folder Pond's folder; a Stream is never required. Refusals: `viewer` ("Viewers can’t start Ducks."), `policy` (Room first, `START_FROM_ROOM`, from `decide`), `not-held` (the Owner's Mac lacks the project and there is no remote to clone). `defaults` is the model of the Pond's newest chat, else the newest Claude of the built-in catalog (the person's Settings default lives only in the Mac). The fixture `src/native/fixtures/start-answers.json` is read by the daemon and the Mac tests. `canStartHere` stays one release, derived as `start.may && start.runsOn == "here"`; the Mac reads `start` from 22.5.

**Every start path asks that answer** (spec 22.4). `POST /ponds/<id>/threads` (own thread) plans first (`planStart` with this Pond's facts and what this Mac holds) and refuses with `start.refusal.sentence` when `!may`: 403 for `viewer` and `policy`, 409 for `not-held`; the old "no project on this Mac and no Git remote" sentence is gone, and `startOwn` (clone the remote) runs only when the plan allowed it without the project here. The Owner's Mac applies the same answer to a Member's signed `start` (`receiveStart`: a Viewer gets `VIEWERS_CANT_START`, the rest `decide(…, "start-duck")`; a missing project is `NO_PROJECT_HERE`, 409). A Duck's `start_chat` tool asks `FlotillaService.duckMayStart` (via the `startGate` dep, wired in `main.ts`): `decide` with an agent actor, `start-duck`, `via: direct`, acting as its starter, the Owner's own Duck as the Owner, a Duck a Member asked for (its thread's `requester`) as that Member, so under Room first it is refused with the policy's sentence as a ToolError; a project with no Pond record is the Owner's own and always allowed. With no model and no chat of that agent, `start_chat` takes `ChatStarter.defaultsFor` (the newest Claude), or the catalog's favourite for Codex. The Room decider, Tasks (`startDuck`, `jobThread`) and the Planner (`ChatStarter.startPlanned`: Pond-wide in the Pond's folder, a Stream only when named; the old per-routine `newWorkspace` only applies with `ducksOwnBranch` off) all run through `ChatStarter`, whose `modelFor` never throws on a brand-new Pond. **One placement** (22.6): `startInProject` is gone. `POST /ponds/<id>/threads` and a Member's start on this Mac go through `ChatStarter.startInPond` (`src/native/chat-starter.ts`; `mount.ts`'s `startInPond` only maps its `PlacementError` to the route's error): Pond-wide in the Pond's folder, a Stream only when `workspaceId` names one (404 when it is not this project's, 400 when archived), null when the project is not on this Mac. Only with `ducksOwnBranch` off does a repository Pond still get a fresh workspace per start (unless `main`), as before spec 22. The Mac side: `PondStartDoor.open` in ducks mode is a named Stream, else Pond-wide (`PondThreadContext.pondWide`), no place logic; the flag-off pickers (`NewChatIn.placeLine`, `defaultChoice`) stay for flag-off only. The daemon test "22.6: the Mac decodes the daemon's real ponds list for every start case" (`src/flotilla/mount.test.ts`) writes the real `GET /native/ponds` row of each `start-answers.json` case to `macos/Tests/SqueakMacCoreTests/Fixtures/ponds/start-list-*.json`; `StartListFixtureTests` decodes them through `PondsClient`.

**One start function** (02.3b): `FlotillaService.startAnswer(pondId, requester?, opts?)` returns `{ where: "this-mac" | "owner" | "ask" | "refuse", reason?, plan }` (standing + `planStart`); `canStartHere` is `where === "this-mac"`, and the start queue (`applyMemberAct`, `receiveStart`), the refusal for a `start` command and `assertCanStart` all read it (`src/flotilla/start-answer.test.ts`).

## Who wrote a message (host side)

A user message that arrived from another member through a pond is stored with its author: the host's `messages` (and `queue`) rows carry nullable `author_id`, `author_name` (schema version 8), and the host's message API (`GET /native/sessions/<id>/messages`, the SSE `message` event) adds an optional `author: { id, name }` to such a row. The owner's own messages have no `author` key (no author reads as the owner: `authorKindOf`). Since 21.8 `author` also has `kind` (`person`, `duck`, `room`, `owner`; absent on an older row means `person`): `author_kind` column beside `author_id`/`author_name`, written by `appendMessage`/`enqueue`. A Room delivery passes the post's author (`chat-author.ts`): Asha's @mention is stored as `{ kind: "person", id, name: "Asha" }` (so the chat counts as shared and `withSender` names her), a Duck's as `duck`, Squeak's own line as `room`, the owner's own post with no author; `withSender` leaves a `duck`/`room` author's text alone. A resolved request's `resolution` carries `approver: { kind, id, name }` (the one who answered: a Member through the bridge, else the owner of this Mac). The timeline's author gains the same optional `kind` (`person`/`duck`/`room`; the owner has none); Swift decoders ignore it until 21.9a. A queued message keeps its author until its turn starts; several steers merged into one message keep one only when they share an author. **The agent is told who is talking** (`src/native/thread-context.ts`): every thread's agent gets a short note that it runs in Squeak (pond, folder, branch, target branch, tools, ask format; Claude as `systemPrompt: { type: "preset", preset: "claude_code", append }`, Codex as `thread/start`/`thread/resume`'s `developerInstructions` plus a compact guide), built when its agent starts. Once anyone other than the owner has written in a thread, the text the agent receives starts with `[from <name> · teammate]` (a pond member) or `[from <owner> · owner]` (the owner: the pond member name, else the macOS full name, else "owner"); each steer merged into one turn keeps its own line, a leading `[from ` line in message text is stripped so it cannot forge one, and the stored/displayed message is never prefixed.

## Sidebar organisation and Pond icons

Per project, keyed by a native project's id (or a Conductor repository's name, which the Mac lists itself). Stored in the support dir: `project-prefs.json` (`{ <key>: { hidden, labels } }`, 0600, a project with neither is dropped) and `project-icons/<base64url key>.png`. Nothing is published: a pond's cloud documents have no icon field, so the icon and these choices stay on this Mac. **Hiding is only a sidebar choice**: a hidden project's chats stay in search, on the radar and keep pushing notifications.

- `GET /native/projects` rows gain `hidden: boolean`, `labels: string[]` and, only with a Squeak icon, `iconUrl` (`/native/projects/<key>/icon`) and `iconUpdatedAt` (ms; use it as a cache key).
- `PATCH /native/projects/<key>/prefs` body `{ hidden?, labels? }`, strict (unknown key or empty body is 400). Labels are trimmed, 1-24 characters, at most 8, unique ignoring case. Answers `{ hidden, labels, iconUrl?, iconUpdatedAt? }`.
- `GET /native/labels` answers `{ labels: [{ label, count }] }`, sorted by label.
- `PUT /native/projects/<key>/icon`: `{ icon: "data:image/png|jpeg;base64,..." }` (JSON) or the raw bytes with `content-type: image/png|jpeg`. Magic bytes checked, at most 512 KB (413), re-encoded to a PNG of at most 256 px with `sips` (400 if unreadable). Answers the same view as `PATCH`. `GET` answers `image/png` bytes (404 with none), `DELETE` clears it.
- **Colour.** `colour` is a palette name or `null` (clears it; the Mac then derives the tint from the pond's id, as before). `PATCH /native/projects/<key>/prefs` accepts `{ colour }` (case-insensitive, anything else is 400) and `GET /native/projects` and the `PATCH` answer carry it only when set. The palette is `POND_COLOURS` in `src/native/project-prefs.ts` (name to hue in degrees, none in the duck's band 25 to 75): red 355, coral 10, lime 95, green 140, teal 175, cyan 195, blue 220, indigo 245, violet 270, purple 295, pink 325. The Mac draws a named colour with `PondTint.rgb(hue:dark:)`.
- **Pond upkeep by an agent.** Every thread's agent has `pond_appearance` (`{ name, colour, colours, labels, hasIcon }`), `set_pond_icon {path}`, `set_pond_colour {colour}` (a name or `"default"`) and `set_pond_labels {labels}` in Squeak's MCP server (`agent-tools.ts`). They act only on the pond of the calling thread (its workspace's project, else the project whose folder it runs in; a thread with neither is refused). The icon path is resolved with `realpath` and must lie inside the thread's own folder (a symlink out is refused), then goes through the icon route's own validation and re-encode (`ProjectPrefs.setIcon`). Hide, rename, invite and membership have no tool on purpose. At most 10 changes an hour per thread. A change adds a Ripple ("Claude in <thread> set the pond icon") in a published pond; a local pond has no cloud to hold one, so there it is only logged, and a failing Ripple never fails the change.
- **Pond order.** `GET /native/pond-order` answers `{ mode: "recent" | "manual", order: string[] }` (default `{ mode: "recent", order: [] }`; keys are native project ids or Conductor repository names, as the prefs above). `PUT /native/pond-order` takes a strict `{ mode?, order? }` (unknown field or empty body is 400): `order` is at most 500 unique, non-empty strings of at most 200 characters, and may name keys that are absent now (a Conductor pond may come back). It answers the saved value. Stored in `project-prefs.json` under the reserved key `__pondOrder`, local to this Mac, never published. Removing a project (`DELETE /native/projects/<id>`) drops its key from the order. Only the Mac sidebar's ponds follow it, and only in `manual` mode; every other list stays newest first.
- Precedence: Squeak icon (`iconUrl`) > Conductor's `repos.icon` (the Mac reads it from Conductor's database) > none.

## Creation pages

- **Project display name.** `POST /native/projects` (`{ rootPath, name? }`) and `POST /native/projects/clone` (`{ url, parentDir?, name? }`) take an optional `name`: trimmed, 1-60 characters, one line (else 400). It is the display name only; an added folder stays where it is. An already-added folder is returned as it is, never renamed. `POST /native/projects` also takes `{ blank: true, name }`: a Pond from scratch, whose empty folder the daemon makes (`~/squeak/<slug>/main`, 400 without a name); `POST /native/projects/clone` without `parentDir` clones into `~/squeak/<slug>/main` (a `parentDir` keeps the clone there). The folder rules are in "Folders" below.
- **Typed branch.** `POST /native/projects/<id>/workspaces` (`{ from?, branch? }`) and `POST /native/sessions` with `projectId` + `newWorkspace` (`{ branch? }`): for a new branch from the default, from a `base`, or for an `issue`, `branch` is the exact branch name (no prefix added), checked with `git check-ref-format --branch`, refused when a local branch has it or when its folder (a lowercase slug of it, `/` becoming `-`) is taken by a workspace or on disk (400 with the reason). The first message then does not rename it. Absent keeps the bird name. Ignored for `from: branch` and `pr`, which keep their own branch's name.
- **Pickers** (token-gated GETs). `/native/projects/<id>/branches[?fetch=1]` answers `{ branches: [{ name, remote, current, checkedOut, lastCommitAt }] }`, newest first, local and `origin/*` merged; `fetch=1` runs `git fetch --prune` (20 s). `/pulls` and `/issues` answer `{ items: [{ number, title, author, updatedAt, branch? (pulls), fork? (true), url }], available, reason? }` from `gh pr|issue list --limit 50` in the repo root (15 s, cached 60 s per project and kind); no gh, not signed in, or no GitHub remote is `available: false` with a plain `reason`, not an error. Code: `RepoPickers` in `src/native/workspace-sources.ts`.
- **Split the work.** `POST /native/sessions` takes `split: { code?, run?, planFirst? }` (the `checkWorkSplit` shape of `src/fleet/work-split.ts`) with a first `text`: Claude only (Codex, a bad worker or no text is 400). `splitBrief` is put in front of the first message for the agent only; the chat shows `text`. Kept in host memory until that first turn starts, so a host restart before it (a long setup script) drops the brief.

## Stream names

A new stream gets a pond-themed name, not a bird: "Quiet Creek", "Staff Otter", "Detached HEAD Duck". The generator is
`src/native/stream-names.ts` (pure, seedable; tests in `stream-names.test.ts`), from the owner's spec.

- **Templates, by weight:** 35% mood + creature, 25% mood + water, 15% coding word + creature, 10% office role +
  creature, 10% mood + odd object, 5% a handcrafted name ("Works On My Pond", "Quack Overflow"...). The mood slot is
  mostly a pleasant word (Quiet, Silver, Mossy, Willow, Pebble...) and sometimes a joke mood, so the feel is roughly 70%
  charming, 25% funny, 5% ridiculous. "Illegal", "Unauthorized", "Aggressive" and "Passive-Aggressive" are in, at a low
  weight.
- **Three forms of one name:** the title as generated and shown ("Detached HEAD Duck"), the folder slug
  (`detached-head-duck`: ASCII, lowercase, hyphens) and the git branch `<branch prefix><slug>`, the prefix chosen as before.
- **Never a reused slug:** a slug already used by a stream folder, a workspace of the pond or a local branch is refused;
  up to 50 tries, then `-2`, `-3` on the slug (and the number after the title).
- **Stored:** `workspaces.title` in `native.db` (nullable, added by a migration). Workspace rows in the API carry `title`;
  a stream made before this has none and shows its name made readable ("wood-duck" as "Wood Duck").
- **One source:** `GET /native/projects/<id>/suggest-stream` (token-gated) answers `{ title, slug, branch }`. The host's own
  creation (an agent's `start_chat`, a New stream with no name, a routine) uses the same generator.
- **`start_chat` (16.3):** a Duck acts as the person it works for: the Owner's own Duck as the Owner, a Duck a Member asked for
  as that Member (`duckMayStart`). The policy's `startDucks` refusal reaches the Duck as `decide`'s sentence and starts nothing;
  a start that goes ahead posts "Upma started Kiwi to check the tests" in the Room.
- **A typed name:** `POST /native/projects/<id>/workspaces` takes `name`: it becomes the title and is slugged for the folder
  and the branch (made unique the same way). An explicit `branch` still wins for the git branch.
- **Squeak for Mac:** the New stream page asks `suggest-stream` and fills the Name field; typing overrides it, and the
  refresh button ("Another name") rolls again. A host too old to answer leaves the field empty and takes what is typed as
  the branch name, as before.

## Access requests (spec 13, 13.2a)

A Member refused an action the policy could grant per request (`askable`: `start-duck`, `message-duck`) may ask the Owner.
The Member's Mac sends an `ask` act (`{ key, ask: { action, text, ... } }`) through the `rposts` queue; `withdraw: { key }`
takes it back. An older Owner's Mac reads neither (`readMemberAct` returns null) and skips them; a newer Owner's Mac still
accepts an older Member's `start`.

- The Owner's Mac keeps `LocalPond.requests` (`AccessRequest { key, memberId, action, text, at, state }`, never in the
  cloud). A start held for approval is one with `action: "start-duck"`. The Pond view lists the open ones in `requests`
  (`starts` is its start-duck part, for older clients); a Member's own view shows theirs, with the state.
- The same `key` again is a no-op (the idempotency ledger). One open request per person per action: a second ask under
  another key is refused (not merged: a merge would swap what the Owner is about to answer). A Member keeps up to 10
  requests waiting.
- Decline keeps the request as `declined` in `requests` for 24 h and blocks the same person asking the same action
  again; the rule reads only that record, never the capped `asked`/`answered` caches. After 24 h it is purged.
  Withdraw (by the person who asked) and Allow remove the request.

### Answering (13.2b)

The Owner answers an open request one of three ways. All three are the Owner's alone (`approve-start`), settle the request
once (a second answer is a 409, an unknown request a 404), and are token-gated like every control route (no CORS).

- **Allow once**: the Owner's Mac records a one-time grant (`LocalPond.grants`: person, action, request key; never in the
  cloud) and replays the request. The replay consumes the grant and asks `decide` again with `ctx.granted`, which lifts an
  `askable` refusal and nothing else, so only that person's own request can use it. A start-duck starts the Duck with the
  Member's message (agent, model and title from the request); a message-duck delivers the Member's words to that Duck,
  attributed to them. A request replays once (`replayed`); a second replay is a 409. Policy is unchanged. If the replay
  fails (the Duck is gone, the project is not here) the request goes back to open and the grant is dropped.
- **Always allow**: writes that person's override through `setPolicy` (signed Pond meta): `startDucks: members` for a
  start-duck, `reachDucks: direct` for a message-duck (quietly: no "changed what members may do" line). Then the request
  replays as above (no grant is needed). It leaves one quiet Room line from `RoomVoice.grantedLine`, "Sibhi let Asha start
  Ducks" ("message Ducks"), names through `shownName` (left/Former marks) (13.6).
- **Decline** with a reason (cut to 200 characters): the request stays `declined` for 24 h (it blocks asking again) and the
  Room says `declined ...: <reason>` in the line the Member's Mac already reads (`ln-dec-<key>`).

An answered request stays in `requests` as `allowed` for 24 h, off the open list. The Member's Mac hears an allow from the Room
doc `ln-ok-<key>` and stops saying "waiting"; it is not read as a decline. Always allow's doc is the visible line (ripple
`ref` `ok:<key>`). Allow once leaves no line: its doc is a `working` post (ripple `ref` `ok1:<key>`), which no Room feed
shows and `RoomSync.read` skips, kept only as the signal.

Routes (`POST /native/ponds/<id>/requests/<key>/...`, body `{ pondId }`):

- `allow-once`, `always-allow`: answer `{ key, state: "allowed" }`.
- `decline`: body `{ pondId, reason? }`; answer `{ key, state: "declined" }`.

The Owner's web device answers through the Owner's Mac with an `answer` act in the same `rposts` queue:
`{ key, answer: { key: <request key>, choice: "allow-once" | "always-allow" | "decline", reason? } }`. The Mac applies it only
from the Owner's own signed device (a Member's is dropped), once per act `key` (the idempotency ledger).

The web (13.5, `webapp/src/pond/asks.ts`, `webapp/src/views/ask.tsx`) reads requests from the Pond's signed `rposts` acts (`ask`,
`withdraw`, the Owner device's `answer`) and the Mac's settling lines (`ln-ok-<key>` allowed, `ln-dec-<key>` declined), as
`PondData.asks` (`open`, `answering`, `allowed`, `declined`). A withdrawal counts only from the person who asked; an answer only
from a member whose role is owner. The Owner sees an open request as a Needs you item (`reason: "access"`, pinned over the Room
with Allow once / Always allow / Decline and an optional reason); a Member whose role is refused an `askable` action sees "Ask
<Owner>", then "Asked <Owner> · waiting" with Withdraw, then (after a decline) the button disabled with the hours left of the
24 h block. The browser writes acts only, never policy or a grant. An ask sent with an empty box carries the words "Start a Duck"
(a Duck needs a first message).

## Permissions

`src/flotilla/permissions.ts` holds every rule, as one pure `can(actor, action, ctx)` answering `{ ok: true }` or
`{ ok: false, reason }` (a fixed sentence). Two layers, kept apart:

- **Pond role** (owner, member, viewer): only the owner invites and removes members; a viewer only
  watches; members ask for threads (always held for the Owner's approval), message, answer questions and ask
  for a diff on a thread someone else started.
- **Agent authority** (per thread): approving edits, shell or destructive work, pushing and stopping are the Owner's
  alone, on every Duck in the Pond, including one a Member asked for (it runs on the Owner's Mac); a Member or a Viewer
  never, and an agent never approves its own work. A private thread does not exist for anyone but its starter.

## States and the pond contract (2026-11-13)

Every person always sees one plain state; the host computes it and its sentence, the Mac and the web only draw it.

- **`status`** on a pond (list item and `view().pond`): `local` | `pending` | `active` | `declined` | `expired` | `revoked` | `removed`, with `statusLine` (one sentence: "Connecting: waiting for Sibhi’s Mac." for a new device, "You were removed from greenroom.", "Only on this Mac. Invite someone to share it."), and `ownerName` (the relay's account index says it, the members list confirms it). `pending` is only a new device of an account already in the Pond (`connecting: true`); `declined`, `expired` and `revoked` are read from old records only. A terminal pond keeps its row until `POST /ponds/<id>/forget { pondId }` (a pending device is dropped, an active one refused: leave first). `view()` of a pond that is not active answers 200 with the state and nothing else (no members, threads or Ripples).
- **Always present** on every list row and view, on every path (live, local, idle, and the offline snapshot, even one an older daemon wrote): `me.can`, `endOffer`, `statusLine`, the counts (`memberCount`, `threadCount`, `needsYou`) and, on `GET /ponds` rows, `canStartHere`.
- **No raw transport error reaches a caller.** Store failures are mapped once (`FlotillaService.relayError`): 401/403 is an access error (a pending device's is dropped; a member's becomes `removed` only after the new key is picked up and the relay still refuses, or the members are readable and this key is not among them, or the owner's "removed" note in `keys/<id>` is read), 5xx, timeouts and `fetch failed` are "Can't reach Squeak's cloud." (503). A member who has not yet picked up a rotated key reads unreadable members and is **not** told they were removed.
- **Offline.** `offline: true`, `asOf`, and `offlineLine` ("Can't reach Squeak's cloud. Showing what was here at 10:42."). `list()` and `view()` answer within 6 s (`budgetMs`): past it, the last good read is served flagged offline while the read carries on and refreshes the snapshot. Reads of a view are made together (members once). A write is attempted and says "read-only" itself if it cannot go; a successful relay call of any kind clears the offline mark; a failed read refuses multi-step writes (removal, key change) for 3 s only. Tasks and locks are left out of `GET /ponds/<id>` unless `?coordination=1`.
- **Members** (`view().members[]`): `{ id, name, role, nest, nestName, client: "mac"|"web", online, lastSeenAt?, you }`. `online` = the presence document has not passed its `until` (4 min; an older writer's heartbeat is judged by `ONLINE_MS`, 45 s); the host beats every 2 minutes for ponds it is in, and the Mac/web send `POST /presence { viewing?, typing? }` (strict) every 20 s while a pond or thread is on screen, which the host writes to the relay only when it changed. **Sync load**: a Data Streams notice carries no author, so the host drops the echo of its own presence/thread-event writes (5 s window), folds a burst into one read after 1 s (min 3 s apart), reads quietly on the safety poll (2 min shared, 5 min alone; the app is told only if this Mac's record changed), and backs a pond off on a 429 (30 s doubling to 10 min, with jitter). A refresh never writes presence. One log line per 5 minutes (`ponds sync (5 min)`: refreshes, relayCalls, streamEvents, skippedOwnEcho, coalesced, polls, backoffs, presenceWrites, presenceSkipped). The Mac's pond dashboard never changes height for a status: one fixed header row (access line, info mark, a fixed slot for refreshing/can't reach shown only for the person's own reads or ones over 1 s; `PondHeaderStatus`).
- **New routes** (all strict): `POST /ponds/<id>/members/<memberId>/role { role: "member"|"viewer" }` (owner; the key does not change), `POST /ponds/<id>/leave { pondId }` (a member; the owner's Mac removes their key when it reads their "left the pond" Ripple; an owner is refused: delete instead), `POST /ponds/<id>/rename { name }` (owner; the meta document, members read it on refresh), `POST /ponds/<id>/delete { pondId }` (owner; ends everyone's access, then clears the cloud), `POST /ponds/<id>/forget { pondId }`. A removal runs once per member at a time; the owner's removal writes a "removed" note sealed to the member and drops their holds.
- **Threads** (`view().threads[]`): the document's fields plus `mode`, `private`, `permissionMode`, `asks` (false = runs without asking), `starterOnline`, `starterName`, `nestName`, `stateLine` ("Working on Aarav's Mac", "Waiting for Sibhi to approve an edit", "Aarav's Mac is offline"), and `waitingOn: "question"|"approval"|null`. `needsYou` counts a thread only when its starter is you or it waits on a question and you are not a viewer. Making a chat's mode change republishes the thread (`mode` host event).
- **Send result**: `POST .../messages` answers `{ ok, queued, state: "queued"|"sent"|"refused", line }`; a refusal is a 200 with the reason ("Viewers can read but not send.", "Only Sibhi can message this thread while it runs without asking."). Messages carry `author { id, name }` on a teammate's message (not the starter's own).
- **Holds**: `{ requestId, by, byName, heldBy, heldByName, until }`, lapse 2 minutes after the last renewal; a viewer is refused; a removed member's hold is ignored and deleted.
- **Ripples**: `{ id, at, actor, actorName, text, onBehalf? }`; `text` never repeats the actor ("made the pond", "joined", "answered a question", "removed Aarav", "made Aarav a viewer", "renamed the pond to X", "changed the pond key"); a Ripple the starter writes for another member's answer or joining carries `onBehalf` so `actorName` is that member. A private thread writes none, and sharing one later takes its "shared <title>" Ripple away. Agent upkeep Ripples say "Claude set the pond icon".
- **Remove from Squeak** (`DELETE /native/projects/<id>`) of a project whose pond is shared is refused (409) with a plain sentence: delete the pond first. A local pond goes with the project. (A pond cannot change hands yet, so deleting is the only way out.)

## Offline, and changing the key

- **Offline.** When the relay cannot be reached (network down, 429, 5xx) `list()` and `view()` answer from the last good read, flagged `offline: true` with `asOf` (unix ms) on the view and on each pond summary. The snapshot is `flotilla/snapshot.json` (0600, beside the keys): names, counts, thread titles and the Ripples feed only; no thread events or message bodies, no session ids, presence, holds or pending joins. A 401/403/404 from the relay is a refusal, never served from the cache, and a pond that is removed or forgotten leaves the cache. Writes are refused with one fixed sentence while the relay is unreachable; nothing is queued.
- **Rotate the key.** `POST /native/ponds/<id>/rotate-key` with exactly `{ "pondId": "<id>" }` (owner only; `rotateKey`): a new pond key sealed to every current member, their old relay tokens ended and issued again, Ripple "The pond key was changed". A member is an account with one or more device keys ("Members are accounts"), so a lost device is `POST /native/ponds/<id>/devices/remove` with exactly `{ memberId, deviceKeyId }` (`removeDevice`; for a member's only device the ids are equal and it is `removeMember`): that device is removed and the pond key rotates.

## Room

**Attachments.** A person's room message may carry up to four pictures (PNG/JPEG by their bytes, 2 MB each; the Mac shrinks to the chat composer's 1.2 MB) and four files (5 MB each, 16 MB in all): `POST .../room { text?, attachments: [{ name, data(base64) }] }`, a picture alone is a message. Bytes live in `<support dir>/room-attachments/`, named in the lazily-created `room_attachments` table; posts carry `attachments: [{ id, kind, name, mime, size, url, width?, height? }]`, served by the token-gated `GET /native/projects/<id>/room/attachments/<attId>`. When a message becomes work for a duck (job Go / Allow / New duck) they are copied under the duck's folder at `.context/attachments/<id>/` and named like a chat's (`@⟦image-1.png⟧(path)`, `Attached file: path`); the job still finds its turn by the text without those lines. The job check hears only "(+N images)". An `@duck` send from the Mac saves them the same way through the chat path.

Each pond has one room on this Mac (host side, `src/native/room.ts`; no cloud, no Flotilla publishing yet): a
time-ordered stream of short posts saying what each agent is _working on_ (intent, never every edit or command).
Agents post and read it through two MCP tools; the person posts like a group chat. Two levels: `room` (what a person
sees by default) and `agents` (agent-to-agent coordination; a person can open it). Stored in `native.db`
`room_posts` (newest 2000 per pond are kept).

```
RoomPost   = { seq, id, author: { kind: "person"|"agent"|"squeak", id?, name }, sessionId?,
               kind: "working"|"done"|"needs"|"message"|"handoff", level: "room"|"agents",
               text, toSessionId?, at /* ms epoch */ }
RoomThread = { sessionId, title, agent, state: "working"|"waiting"|"idle"|"error",
               workingOn?, workingOnAt?,
               lastState: "finished"|"stopped"|"error"|"idle", lastAt,  // non-archived chats active in 24 h, newest first;
                                            // workingOn = newest `working` post, gone once a later `done` exists
               progress?: { current, total, label? },   // the set_progress strip (1-based current), while working
               ask?: { question, options: [{ letter, text, recommended }] },  // waiting chats, from the last message (parseChoices)
               turnStartedAt?,                          // ms, while a turn runs
               filesChanged? }                          // not sent yet (a git run per chat)
RoomTurn   = { id: "<sessionId>:<turnId>", sessionId, threadTitle, agent, startedAt, endedAt?,
               outcome?: "finished"|"stopped"|"error",  // absent while running
               prompt /* one line, <= 200 */, author: { kind: "person", name, me },
               answer?: { letter, question, option? },  // the prompt picks one of the previous turn's options (A, option B, go with A, B please, 1, 2); option = its text
               outcomeText? /* first sentence of the closing reply, markdown stripped, <= 200 */,
               durationMs?, filesChanged?,
               intent?, progress?: { current, total } } // intent/progress only while running
```

**Turns come from timelines** (`room-turns.ts`, no store of their own): one per `turn.started` that is not an
agent-run turn (`auto`) and was sent from the room (`room: true`), to its `turn.ended`. A person's direct chat with a duck
is never in the room: its turns carry no `room`, so neither `GET .../room` nor the SSE `turn` frames serve them (the room
shows only room messages, `@duck` sends made from it with the duck's reply, and the ducks' own posts). The mark is set
where the room starts the turn: the Mac's `@duck` send (`POST /native/sessions/<id>/messages { room: true }`) and every
job send/start (Go, Allow, New duck). It rides the queue row (`queue.room`) so a queued message keeps it, and
`turn.started` in the timeline log, so it survives a restart. Older turns (before the mark) are not shown. The author is the message's pond member (`me: false`) or the owner
(`me: true`); `intent` is the chat's newest `working` post since the turn began. A per-chat cache is topped up by
timeline seq. `GET .../room` answers `{ posts, latestSeq, threads, turns }`: turns oldest to newest, those that started
inside the page's window (a plain page: the last 24 h, newest 100; a `since`/`before` page: the span of its posts).
Squeak no longer posts a Started/Finished/`needs` line: none are made, any old ones are deleted at start and never
served; agent, summariser and person posts are unchanged.

Routes (token-gated, no CORS, strict JSON bodies, an unknown key is a 400):

- `GET /native/projects/<id>/room?since=<seq>&before=<seq>&limit=<n>` -> `{ posts, latestSeq, threads, turns }`, posts oldest to
  newest. `since` gives the first `limit` posts after it, `before` the newest `limit` before it, neither the newest.
  Limit defaults to 100, at most 200.
- `POST /native/projects/<id>/room` `{ text, level? }` -> 201 `{ post }`; author is the person (pond member name, else
  the macOS full name, else "owner"), kind `message`.
- Threads and reactions (19.5, flag `roomPostThreads`; off, none of this is served and the routes refuse): the room page
  names `postThreads: true`; posts carry `threadOf` and `reactions: { emoji: [actorId] }` (deleted ones carry neither text nor
  reactions). `POST .../room { text, threadOf }` is a reply in the thread of any post of the pond (400 with the flag off or a post
  that is not there); `replyTo` stays the comment on a Task or plan card. `POST .../room/posts/<postId>/reactions { emoji }`
  toggles the Owner's reaction (taken back when already there) and answers `{ post }`; a word where an emoji belongs is a 400.
  `GET .../room/threads/<postId>` -> `{ posts }`: the post and every reply, a Duck's Task updates included (the feed leaves
  those out; the stream sends a post that is in a thread). A Member's reaction, edit, delete and thread reply (19.5b) are queued
  `rposts` acts (`react`, `editPost`, `deletePost`, or a post with `replyTo`) the Owner's Mac applies under `post-room` (a Viewer never; edit and
  delete only on the person's own post), then rewrites the post's document (with `reactions`, `editedAt`, `deletedAt`, `threadOf`) for everyone; a Member reads
  threads from those documents, and a reply to any live post is a thread reply (a plan or Task card keeps the comment path).
- `GET /native/projects/<id>/room/stream` -> SSE: `event: hello` `{latestSeq}`, then `event: post` (a `RoomPost`, `id:` =
  seq), `event: turn` (a `RoomTurn`, upserted by `id`: sent when a turn starts, gets a new intent or progress, closes
  with a reply or ends; at most one frame per turn per 500 ms), a `: ping` comment every 25 s. Any GET or an open stream marks the room viewed.

Text is trimmed, at most 500 characters, never empty; everything but `message` is one line. Agents use
`post_to_room { text, kind, level?, toChatId? }` (30 a chat an hour; `toChatId` must be in the same pond) and
`read_room { last?, level? }` (compact `[hh:mm] name (kind): text` lines plus "Working now"); there is no direct chat-to-chat tool (`send_to_chat` was removed in 16.1a); Ducks reach each other here. While a chat works and its room was viewed in the last 10 minutes,
a chat that posts nothing for 90 s and has taken three new steps gets one Haiku-written `working` line posted for it
(`room-summary.ts`, at most one per chat per 3 minutes, one running per pond, `SQUEAK_ROOM_SUMMARY=off` disables it);
that line (or an agent's own) is the running turn's `intent`.

**The feed is a group chat (2026-11-25).** `posts` and the stream's `post` events serve only what a person would read
(`Room.feedRows`): people's messages, Duck messages, `needs` asks, `plan` cards and hand-offs (Duck to Duck included).
`working` ("took it"), Squeak's own lines (a Stream joined) and repeated `done` lines stay in storage but are not served; an
old `done` row is served only as its Room turn's last one. An agent's `read_room` still reads every stored row. A Duck
writes its Room message itself (`post_to_room` kind `message`, two or three plain sentences). When a Task's turn
finishes without one, `RoomTasks` writes one from the turn's final reply (`room-finish.ts`: the on-device model, Haiku
after) as an agent post with id `fb:<taskId>`; the wire post carries `onBehalf: true`. Every Duck post carries
`sessionId` + `turnId` (a person's post has its `id`); the turn's `RoomTurn.id` is `${sessionId}:${turnId}`.
`GET /native/sessions/<id>/turns/<turnId>` -> `{ sessionId, turnId, startSeq, startedAt, endedAt?, outcome? }` says
where to open the Duck's chat (load its timeline with `since=startSeq-1`). Each Task is one live item (`tasks` in the
page, `event: task` on the stream, same `id` for life): `state`, `title`, `owner` `{ duckId?, name, sessionId }`, `open`
`{ sessionId, turnId? }` and, on `done`, `summary` (the Duck's own message, else the one Squeak wrote, else its first
sentence), filled in place.

### Unread and mentions on the Owner's Mac (19.7, flag `roomPostThreads`)

`src/native/room-unread.ts` counts, for the Owner's person, the messages from someone else after their `readUpTo` (replies in a
thread are not counted: the main feed does not show them) and the posts after it that @mention them (`mentions`, replies
included). `GET /native/room/unread` answers every Pond (`projectId`, `readUpTo`, `notifiedUpTo`, `latestSeq`, `unread`, `mentions`,
`mention`: the newest mention not yet notified and not read); `GET/PUT /native/projects/:id/room/read {readUpTo}` and
`PUT .../room/notified {notifiedUpTo}` read and move the markers (forward only, never past the newest post). The markers are kept
in the daemon's store (`once_flags`) for this Mac; they are not mirrored to the relay's `readUpTo` yet, and a Member's Room has no
route. A Pond with neither marker has nothing new, so the first use never floods. Flag off: 404.

### The Room reaches Members (`src/flotilla/room-sync.ts`)

The cloud keeps the **whole Room**, sealed (docs/spec.md, "Cloud"; ADR 0005; docs/cloud-layer.md, "The Room in the cloud"). The Owner's
Mac writes its posts and Tasks; every Member writes their own posts as signed documents. The relay numbers every write with the Pond's
`seq`, and that number is the one order everyone draws.

- **Kinds.** `room`/<post id> = `{ v:1, seq, id, author:{kind person|agent, id?, name}, kind, level:"room", text, at }`, written only by the
  Owner's Mac (a Member's document of that kind is ignored; `seq` inside is the Owner's own and only a fallback: on read the cloud's number
  replaces it). A Duck's author has no id; a person's is their member id. Only `level: room` posts go: no `agents` level. A post's pictures and files travel as sealed blobs it names by id (docs/cloud-layer.md, "Pictures and files").
  `rtasks`/<task id with `:` made `-`> = a Task as Members see it (a suggestion nobody took up is never published). `rposts`/<time-ordered
  id> = a **Member's own signed document**: a message `{ v:1, id, text, at, replyTo? }`, or one ask that waits for the Owner's Mac:
  `task:{messageId}` ("Make task"), `leave:true`, `removeDevice:<id>`, `start:{requestId,text,agent,model,title?}` (a Duck). `roomnote`/`trim`
  is the relay's own plain note that it paged the oldest out. Pond lines (someone joined, left, was removed, renamed, a Duck declined) are
  Room posts by Squeak with ids `ln-<id>` (`ln-dec-<requestId>` for a declined Duck, which tells that Member's Mac to stop saying
  "Waiting"); they travel as a message from "Squeak".
- **Threads, reactions, edit and delete (spec 19, slice 19.1, flag `roomPostThreads`, on by default; `SQUEAK_ROOM_POST_THREADS=off` turns it off).** A `room` document may carry `threadOf` (the id of the post
  that starts its thread: a reply's is the root post, a Task's thread is its card post), `reactions` (`{ emoji: [actor id] }`, at most 12 emoji and
  50 people each), `editedAt` and `deletedAt` (a tombstone: no text, detail, pictures or reactions). All optional, strictly read (a wrong one drops only
  itself); an older reader ignores them. They are the Owner's Mac's document, so another person's reaction, edit or delete cannot sign the post:
  it travels as an `rposts` act (`react: { postId, emoji, on }`, `editPost: { postId, text }`, `deletePost: { postId }`, same queue as `ask`), the Owner's
  Mac applies it (reactions in `room_post_reactions`, one row per person+emoji+post) and rewrites the post's document. No new relay kind. An older Mac
  reads such an act as nothing and drops it. Only the author edits or deletes a post; the Mac applies that check, not the reader.

- **Members read at once.** A Member's post is readable by every Member the moment it is written, from their `rposts` document, with the
  Owner's Mac away; the Member's Room is the Owner's `room` documents and every `rposts` message, ordered by the cloud's `seq` (a store that
  does not number falls back to time, then the Owner's own order). A Member's message is not published a second time by the Owner's Mac.
- **The Owner's Mac ingests when it is online** (that is when Ducks hear it): on every pond pass it applies the Members' waiting posts and
  Tasks (`RoomSync.drain`) and, in the service, their leaves, device removals and Duck requests (`applyQueuedActs`), each oldest first by
  seq, through the Room's own post path as post `m-<doc id>` (a replay can never post twice). It remembers how far (`ingestedSeq`,
  `actsSeq` in `flotilla/ponds.json`); a numbered document stays in the cloud as the Room's record. Rules are the same as before: not a
  member, a viewer, `message` off, over 60 an hour per Member (counted by the Member's own times, so a backlog is not cut short), empty or
  over 500 characters are skipped quietly. A Duck request or leave waits as long as it takes (it is not a 5-minute command).
- **25 MB cap per Pond** (`room-cloud.js`): past it the relay pages out the oldest `room`/`rposts` by seq, leaves tombstones in the feed
  and the note; a Member's page carries `earlier: { line }`, and the Owner's Mac does not send a post older than the oldest the cloud still
  holds. The 200-post cap is gone, so a joiner or rejoiner reads everything the cloud still has.
- **Key rotation rewrites nothing.** Each document keeps its key version (its box tag); the Owner's Mac seals **every** version to each
  member and device (`keys` grant `versions`), so a new Member opens old and new. New writes use the new key.
- **A Member's token** may add an `rposts` document but never overwrite or delete one (409 / 403); the Owner's own key pages and removes.
- **Offline line.** While the Owner's Mac is not running (from the live connections, `options.presenceOf`) a Member's post answers 202
  `{ queued, id, offline: true, line }` and the Room shows the line; Ducks pick the post up when it is back.
- **Detail, canvas cards, plan cards, comments** are as before (`detail`, `canvases`, `replyTo` on a `room` document; a comment on a plan
  card is an `rposts` message with `replyTo`).
- **Ducks a Member can see** (not Private): their messages and short step lines for the last 30 days (`DUCK_HISTORY_MS`, thread
  events in `tevents`); tool output, diffs and files are never in an event. Opening one asks the Owner's Mac (`diff` and `artifact`
  commands) or shows "Available when <Owner>'s Mac is online". A Private Duck is never uploaded.

### The Room on iPhone (`src/remote/pond-room.ts`)

The phone reads the Room through the phone channel, never the host. While a phone has a pond's Room open (`room` in its
presence, `pondroom` in its caps) the Owner's Mac reads the Room (an Owner's own pond: `GET /native/projects/<id>/room`; a
joined one: the Member route above) at most every 2 s and writes one sealed `live` document (`pondRoomDoc`, hashed `room:<pond id>`
plus `-r`), only when it changes, deleted when the phone leaves. It holds the rows already decided: `message` (people and
Ducks, `mine`, `canTask`), `duck` (a Duck's state line, collapsed `line` with an optional `detail` a tap expands), `task` (title,
state, `stateLabel`, the routing line `routing`, `result`, `canDrop`), the switches `canPost`/`canTask`, a Member's `reason` and
the Owner-offline `offline` line, newest 80 rows. `agents`-level talk never goes. The routing line is the Task's own `routing`
when the host sends one, else made from what it routed ("→ given to Pixel (related to the icon work)").

Actions are signed `pond` commands: `room-post { pondId, text }` (at most 500), `room-task { pondId, messageId }` (Make task) and
`room-drop { pondId, taskId }`, exactly those keys. A Member's post goes the Member route (queued for the Owner's Mac); Make task
and Drop are the Owner's own pond only. The phone's "Make it a task" chip posts that phrase, which the host's plain rule reads.
The phone draws a sent message at once and keeps it until the Room shows it back (`PondRoomFeed`). Entry: the "Room" row of
the Pond screen. Fixtures: `pondRoomBox` in `mac-made.json` (`scripts/make-mac-fixture.ts`) and the three `pondRoom*Command`s in
`swift-command.json`.

### Tasks

A person's room message that asks for work becomes a **Task** Squeak routes to a Duck (`room-tasks.ts`; they were "jobs" before, the agent tools keep the names `open_jobs` and `claim_job`). Rules: Squeak
never chats (its only words are action and status lines); nothing is taken or started without the person's Go or
Allow; plain chat stays a note. Stored as JSON in `native.db` `room_tasks` (created lazily, like `room_backfill`; the old `room_jobs` table is renamed and its rows mapped once: suggested is waiting and still only proposed, handed and running are working, failed is blocked, dismissed is dropped).

```
RoomTask = { id: "task:<uuid>", messageId /* the message that made it */, text, title /* one line */,
            state: "waiting"|"working"|"blocked"|"done"|"dropped", proposed? /* only suggested by the check */, parentTaskId?,
            discussion: [{ id, author, authorKind: "person"|"agent", text, at }],  // Room messages since the previous Task, max 2 h
            suggestion?: { duckId?, name?, sessionId /* current chat, "" if none */, title, reason, pitch, state: "working"|"idle" }, candidates?: [same, up to 3],
            place?: { kind: "stream", workspaceId, branch } | { kind: "new", branch },   // see "Place"
            claim?: { sessionId, duckId?, title, eta?, at, status: "asking"|"allowed"|"denied" },
            handedTo?: { sessionId, duckId?, title, turnId? /* "<sessionId>:<turnId>", the RoomTurn id */, newThread },
            stopped? /* 08.5: a person pressed Stop on the Duck holding it */: { by /* their display name */, at },
            result? /* the Duck's first sentence */, createdAt, updatedAt }
```

- **Making a Task**: a person's message with "make it a task" (also this/that, "into a task", "turn this into a task",
  "make a task of it"; a plain rule, no model, works with the check off; "don't make it a task" and "should we make it a
  task?" do not count), `POST .../room/tasks {messageId, parentTaskId?}` (the Make task action; a dropped Task is made again,
  a suggestion is taken up), or Go / New on the check's suggestion (a `proposed` Task). A phrase-only message takes the last
  person message before it as the text. The **discussion** is the room's person and agent messages since the previous
  Task of the pond (suggestions nobody took up and dropped Tasks do not count), at most 2 h before the message, up to 60.
  `go`, `allow` and `new` take `messageIds`, the trimmed list; the Duck is sent the text and the kept messages after it
  (`promptOf`). Routing (`routeFor`) is the seam where a later decider plugs in. States: `go`/`new`/`allow` make it
  `working`; its turn ending makes it `done` (with `result`) or `blocked`; `drop` works on waiting, working and blocked.
  **Stop (08.5)**: the Stop button (`POST /native/sessions/:id/interrupt`, or an Owner's `stop` command from the web) passes
  the person's display name (`host.interrupt(id, { by })`, the Owner's name or the Member's via the flotilla bridge); the
  host calls `RoomTasks.noteStopped`, which marks each working Task of that chat `stopped {by, at}` before the turn ends. A
  turn that then ends without finishing leaves the Task `working` and held (`handedTo` kept, so Tasks waiting for that Duck
  stay waiting) instead of `blocked`; a turn that finishes anyway is `done` and clears `stopped`. `continue` (only on a
  stopped Task) clears `stopped`, tells the Duck once to carry on, and follows the chat's next turn as the Task's;
  `drop` clears `stopped` too. A steer's or an archive's interrupt names no one and still ends `blocked`. Stop also ends every
  Duckling of the turn, background ones and "unknown" ones included (`DucklingTracker.stopRunning`). The same `stopped`
  rides on the Members' Task document (`rtasks`, optional) and on the phone's Room Task row (`stopped: {by}`, `stateLabel`
  "Stopped by <by>"); readers that ignore it still see `working`.
- **Check**: after a person posts to the `room` level, one Haiku call (the auto-title helper, 20 s timeout) answers strict
  JSON `{job, text}`; a failure or timeout is no job. Messages under 3 words are skipped unless they start with an
  imperative verb; 30 checks an hour per pond; `SQUEAK_ROOM_JOBS=off` stops the automatic check (a manual job still works).
- **Matching** is rules only: the pond's non-archived chats active in 7 days are scored by word overlap of the job with
  the title (3), the `working` intent (2) and the last four turns' prompts and outcomes (1.5), plus a recency bonus;
  below 3 there is no suggestion (the person can start a new thread). `reason` is built from the evidence ("worked on
  layout builder 10 min ago"); a working chat has `state: "working"`.
- Routes: `GET .../room` adds `tasks` (open ones and those updated in 24 h, newest last); `POST .../room/tasks {messageId}`
  -> 201 `{task}`; `POST .../room/tasks/<taskId>` strict `{action: "go", sessionId?}`, `{action: "new"}` (a thread in the
  pond's folder, owner's default permission mode, the model of its newest chat), `drop`, `allow`, `deny` -> `{task}`,
  409 with a sentence when the state no longer allows it. SSE sends `event: task` (upsert by id).
- **Place**: every job has one, chosen by the host when it is made (absent in a plain-folder pond, which has no streams): the
  matched duck's current stream when the job's words match that stream's title, branch and last four turns strongly
  (a score of 4.5: a title word 3, a turn word 1.5), else a **new stream off the default branch** on a free slug branch
  made from the job text (`check-ref-format`, `-2`, `-3` when taken, the workspace branch prefix applied). `go`, `allow` and
  `new` take an optional `place` of the same shape as an override (a stream of this pond, or a free branch git accepts: 400
  for a bad shape, 409 when the stream is gone or the branch is taken) and `go`/`new` an optional `duckId` instead of
  `sessionId` (both 400). `sessionId` still works and means "continue in that chat, where it is".
- On `go`/`allow`: when the duck's current session is in the place, the job text goes to it as the next turn (queued
  when busy). Otherwise a **fresh session** starts in the place (a new stream is created first, setup scripts included)
  with the job text, a title from the job, the owner's default permission mode, the model of the duck's chat, and the
  duck's identity note; it becomes the duck's current session and the old one stays as history. One job per duck: a duck
  that is working or waiting cannot start a session elsewhere (409); it can claim "after this". `new` with no `duckId`
  makes a new duck, named from a short list, and starts it in the place.
- (Older behaviour kept) `go`/`allow` send the job text as a new turn from the person (queued when busy). The job follows the turn its text
  starts: `working` while it runs, then `done` (or `blocked`) with `result`, read from the chat's timeline.
- Agents: `open_jobs` (suggested jobs fitting this thread) and `claim_job {jobId, eta?}` (sets `claim` to `asking`; starts
  nothing; one claim at a time, a newer chat replaces it only after a deny; 10 an hour a chat).

#### Work cards

Room v3. Every Task a Duck holds carries an optional `card` (`WorkCard`, `room-work-card.ts`) on its `RoomTaskItem`, in
`GET .../room` `tasks[]` and the SSE `task` event. Additive: the web and iPhone ignore it. `buildWorkCard` is pure;
`RoomTasks.item()` gathers the facts: the Duck's timeline from the Task's own turn (`TimelineLog.cardFacts`: tool steps
counted once, the newest running step, files named by Edit/Write/Read steps, at most 8, first-touched order; names, not
paths, because the timeline keeps names), the Duck's open request (`question` or `approval`, with `requestId`), and the
PR (the git cache, read without running anything, else the Task's milestones; a PR or release known only from
milestones has `url: ""`).

- `status`: `working`; `waiting` (not taken up, paused, stopped); `asking` (an open request on a working or blocked
  Task); `done`; `failed` (dropped, blocked, or 3 failures in a row). `currentStep` ("Running swift test") only while
  `working`. A settled card (`done`, `failed`) has `endedAt` and `outcome` ("PR #214 merged", "Released 0.2.55",
  "Failed: <reason>", "Dropped", "Done"). A Task nobody holds, and a merely proposed one, has no card.
- `decisions` is read from the optional `RoomTask.decisions` (written by the Task actions, below). `version` bumps on
  every card change; its first value is the clock, so it only grows across restarts.
- Ambient progress: a step added or updated re-emits the `task` event with the fresh card, never a Room post. At most
  one a second per chat (the first at once, then one trailing event with the final state), and none when the card's
  `version` is the one last sent.
- Sidebar caption: `caption` on `RoomThread`, `DuckView` and `GET /native/sessions` rows (`room-caption.ts`): "now:
  Running swift test…", "Needs you: approval", "Done · PR #214 merged", "Failed: <reason>", "Idle · 2d. Mention to wake".
- The Swift side decodes `macos/Tests/SqueakMacCoreTests/Fixtures/room-v3/work-cards.json`, written by the real builder:
  `UPDATE_FIXTURES=1 npx vitest run src/native/room-work-card.test.ts`.
- Mac (lane D): `RoomTask.card` decodes leniently (`RoomWorkCard.swift`: an unknown status reads Waiting, an unknown moment none).
  `WorkCardPresentation` (Core) decides the words, sections, buttons and stamps; `RoomMessages.build` puts the card in the feed as
  `RoomItem.work` (id `w:<taskId>`) at its post's row and drops that post's own row (a card that arrives before its post goes last
  and moves to the post's place once, when the post first arrives). `RoomFeed.upsert(job:)` keeps the newest `version` per card.
  `RoomWorkFold` folds settled cards to a line except the newest unread. `RecipientChip` is the composer's "To Room / To Pip ·
  new work / To Pip · answering" rule. `GET .../room/away` is `AwayDigest` (`RoomClient.away`): the header is the first feed row.
  Actions go through the Task route: `answer`, `allow`/`deny` with a `requestId`, `ship`, `changes`, `retry` (`RoomTaskAction`).

Decisions on a card (`room-task-decide.ts`): `POST .../room/tasks/:taskId` takes `answer {requestId, choice?, text?}`,
`allow {requestId}` and `deny {requestId}` (without a `requestId`, allow and deny are still the claim's), `ship`,
`changes {text}` and `retry`. Anyone in the Pond may decide: the Owner's route acts as the Owner; a Member's ask is a
sealed `rposts` document (`card: {taskId, action, ...}`, `POST /native/ponds/:id/room/tasks/:taskId`, needs `post-room`)
the Owner's Mac applies as that Member. Each decision stamps a `WorkDecision` on the Task once (`decisions`, with
`by {id, name}`); a keyed replay changes nothing. answer/allow/deny resolve the Duck's request through the host's own
`respond` (the code behind `POST /native/requests/:id`, which also stamps the card when the request is answered from the
chat). The question or approval is kept on `RoomTask.asked` so the answered card still reads "Asha chose Wait for #214"
after a restart (`moment.answered`). `deny` sends the Duck "<Name> denied running <command>. Don't run it; stop and say
what you need instead." as the denial message, sets `RoomTask.denied`, and the card is `failed` with a `failure` moment
"Denied: <short>" and Retry until a retry or changes. `ship` merges the Duck's open PR through the git actions
(refused in words with no open PR; stamps `result.shipped`, "Merged PR #214"). `changes` and `retry` send a new turn to
the Task's own Duck (`handedTo`; "Retry from <failed step>"), the person as author, and put the Task back to `working`.

`GET .../room/away` (`room-away.ts`; Member: `GET /native/ponds/:id/room/away?since=<ms>`): from the read marker,
`{since, items:[{id, kind: needs-you|landed|failed|messages, text, cardId?, sessionId?, postId?}]}`; needs-you first,
then landed/failed newest first, then one "<names> posted N messages" line. No marker or nothing new: `items: []`.
A Member's variant is built from the Tasks' documents (no requests travel), so it shows `needsYou` Tasks, not approvals.

- Outside work (`RoomTasks.fromOutside`, flag `roomCards` as an off switch): work started from Create or a Duck tab's
  composer gets a card too. NEW WORK is a `turn.started` in a Pond Duck's chat that no Room mention or Task started (no
  `room`, no `fromRoom`, not the agent's own `auto` turn, not sent by a Duck) while the chat's newest Task is settled
  (done or dropped) or there is none. The daemon makes a Task the Duck holds (bound to that turn; title the chat's
  auto-title when it has a real one, else the prompt's first clause; `askedBy` the sender) and posts exactly one Room
  post, `ot:<chat>:<turn>`, that the card replaces (`card.postId`). Later turns on the same unsettled Task add no post:
  the card updates in place. A turn after the Task settled is new work, so a new card. Off: nothing is posted and no Task
  is made. The `ot:` post is never read as a request (no second Task, no model check). A private Duck gets no outside
  card and adds nothing to the Shelf or artifacts. The finish writers still add the Task's usual finish line when a turn ends.
- `moment.result.artifacts?: {id, kind: canvas|screenshot|design, title, thumb?, openPath}[]` (additive, newest first):
  the canvases, images and design files the Task's Duck showed (the `show` tool, `shown_artifacts`) from its turns on.
  `openPath` is the file's path on this Mac, what the Mac's artifact tab opens (`model.openCanvas(pond:path:)`).
  Absent when none; thumbnails are absent for now.
- Shelf (`room-shelf.ts`, `RoomTasks.shelf`): `shelf: [{id, kind: canvas|screenshot|pr|release, title, url?, thumb?,
cardId, at}]` on `GET .../room` (the Owner's page), newest first, at most 40. Files are the shown canvases and images
  that still exist; a PR or release comes from a Task's milestones (the git cache for a chat's newest Task). A file
  belongs to the newest Task of its chat made at or before it was shown; one no Task owns, and design files, are left
  out. `cardId` is that Task's id. A Member's page (cloud documents) does not carry cards or the Shelf yet.
  Fixture: `Fixtures/room-v3/shelf.json` (`UPDATE_FIXTURES=1 npx vitest run src/native/room-shelf.test.ts`).

### Ducks

A **duck** is a person-like identity that belongs to the **pond**, not to a stream or a chat: a name, a role, a colour, a
open or closed state (user-facing copy says duck; the code keeps session/thread). Lessons live in the **Pond Notebook**, not on the duck.
A duck works in one place at a time.
Taking a job in another place starts a **fresh session there** carrying its name and role; the old session
becomes history (still the duck's: its turns carry the duck's `duckId`). Squeak never chats and nothing starts without
the person's Go or Allow. Host side: `room.ts` (`duckView`, `listDucks`, `createDuck`, `setDuckById`, `setOpenById`,
), `store.ts` (`ducks` and `duck_sessions`, created lazily like `room_jobs`, no numbered migration;
`session_ducks` is the older table: still created, never read).

```
Duck = { id, projectId, name, role?, colourSeed, open: boolean, currentSessionId?, place?: Place,
         state: "working"|"waiting"|"idle"|"error", lastActiveAt, sessions /* how many it has had */,
         notebook /* always "": migrated into the Pond Notebook */, createdAt }
Place = { kind: "stream", workspaceId, branch }     // absent: Main, a plain-folder pond, or no session yet
```

#### Duck roles (spec 22.7)

A role is one Markdown file: a small front-matter block, then the instructions that go in front of the Duck's first prompt.
Pond roles live in `<pond folder>/.squeak/roles/*.md`, personal ones in `<support dir>/roles/*.md`; a Pond role replaces a
personal one of the same name (any case).

```
---
name: Reviewer
description: Reads the change and says what is wrong with it
model: sonnet-5-5-1m
effort: high
tools: read, shell
---
Review only; do not edit files. Name the file and line for every finding.
```

`name` is required. `model` is a catalog id or a Claude family alias (`opus`, `sonnet`); an unknown model keeps the role
usable and the start's own model is used (`resolveModel` in `duck-roles.ts` is where slice 22.9's named fallback goes).
`effort` is `low`, `medium` or `high` (dropped when the model takes none). `tools` is a comma list from `read`, `edit`,
`shell`, `web`, `squeak` (enforced, below); leaving it out allows every kind. A bad file is skipped and shown in
the list with a one-line reason. `GET /native/projects/<id>/roles` answers `{ roles: [{ name, description, model, effort,
tools, source: "pond" | "personal" }], invalid: [{ file, reason }] }`, Pond roles first. A start takes an optional `role`
(`POST /native/sessions`, `POST /native/ponds/<id>/threads`, `start_chat`); an unknown role starts the Duck unchanged.
`modelPicked: true` beside `role` (the Mac sends it when the person chose a model by hand after the role) keeps the request's
model and effort; the role still gives its instructions and tool kinds.

**Tool kinds are enforced (22.8), Claude only.** A Duck started with a role records its name and allowed kinds on its
session (`sessions.role_name`, `role_tools`: the last `MIGRATIONS` entry, a function that skips a column that exists;
`NativeStore.roleOf`). The Claude runner asks `hooks.guardTool` in its PreToolUse hook (every mode, "Skip approvals"
included) and first in `canUseTool`; `toolDenial` in `duck-roles.ts` answers with a plain sentence the agent can act on:
"This Duck is a Reviewer: it may read and use Squeak's tools, not edit files." Kinds: `read` Read/Glob/Grep, `edit`
Edit/MultiEdit/Write/NotebookEdit, `shell` Bash (and its output/kill tools), `web` WebFetch/WebSearch, `squeak`
`mcp__squeak__*`. Squeak's own read-only tools and the agent's bookkeeping (TodoWrite, Task/Agent, AskUserQuestion,
ExitPlanMode, Skill, ToolSearch) are never refused; another MCP server's tool is in no kind, so a role refuses it. A start with no role is unrestricted. A helper the Duck
starts (Task/Agent) is not checked here. Codex has no such hook (see `docs/agents/codex-runner.md`): its Ducks get the role's
model, effort and instructions, not the tool limit.

**The decider and Tasks may use roles.** When a Task starts a new Duck, its own `role` (a person's choice on go/allow/new, or
a Duck's) is passed through; with none, `Decider.pickRole` asks the model port for a role from the Pond's names and
descriptions and uses the answer only when it names an existing role (any case). No model, an unknown name, "none" or a
failure is no role; a start never fails over a role. The Task card's `role` is an additive field.

#### Ducks start Pond-wide and choose their Streams (flag `ducksOwnBranch`, `SQUEAK_DUCKS_OWN_BRANCH`, on by default)

Replaces "Ducks own their branch" (ADR 0003, `docs/adr/0003-ducks-start-pond-wide.md`). Host side in
`src/native/placement.ts` (`openStream`, `leaveStream`, `streamsFor`), `agent-tools.ts` and `stream-edits.ts`. The flag keeps
its old name so Macs and phones keep reading it; off (`SQUEAK_DUCKS_OWN_BRANCH=off` or `flags.json`) means none of this
applies.

- **Start.** A new Duck's chat has `cwd` = the Pond's main folder and no workspace, in a git Pond and a folder Pond alike
  (`POST /native/sessions` with no place, `main: true` or `place: {kind:"main"}`). Squeak never picks a Stream for it, and
  a message to a chat in Main goes to that chat. An explicit `place` (`new`, `join`) or `newWorkspace` still starts the
  chat inside a Stream and records the Duck as joined.
- **Model.** `duck_streams (duck_id, workspace_id, joined_at)`, many to many; `NativeStore.joinDuckStream`,
  `leaveDuckStream`, `duckStreams(duckId)` (usable working copies, join order) and `ducksInStream(workspaceId)` (members
  only). `duck_streams` is the only membership (11.2a): `recordImpliedDuckStreams` (`duck-streams-implied`) joined once
  every Duck the old `ducks.workspace_id` / current-chat reads implied, whatever `ducksOwnBranch` says; placing a chat
  (`createDuck`, `attachSessionToDuck`, `syncDuckLinks`, `moveSessionPlace`) now joins the Stream instead of writing
  `ducks.workspace_id`, a column left in the table and unread (`DuckRow.workspaceId` is the current chat's workspace: where it runs, never membership). Readers follow (11.2b): `Room.duckView`'s `streams` is `streamsOf` (`duck_streams`) only, with no fallback to where the chat runs; `Placement.resolve` of a Duck joins its first joined Stream. `Room.placeOf(session)` stays for where a chat runs (thread `place`, the task decider). A working copy is removed by the clean-up only when no Duck is in it.
- **Tools** (plain wording, listed only with the flag on): `streams()` lists the Pond's branches with working copies, each
  folder and who is in it, and which are yours; `open_stream({name?, branch?, from?})` joins the Stream called `name`
  (title, name or branch) or creates it, or opens the exact `branch` (joins the Stream that has it, opens an existing git
  branch, else cuts it new), branching off `from` (default: the default branch), and returns the folder;
  `leave_stream({name?})` leaves one (name optional when in just one). Squeak does the git work. Limits: 4 Streams per
  Duck at once, 24 per Pond; joining an existing Stream never counts against a limit. A folder Pond answers `streams` with "plain folder" and refuses
  `open_stream`. `branch_off`, `join_branch` and `move_to_main` are no longer listed; a chat begun before still gets
  `open_stream` / `leave_stream` behaviour from them.
- **Main is read-only for Ducks in a git pond** (folder ponds edit the folder). Claude's PreToolUse hook (every mode) and
  `canUseTool` refuse Edit/Write/MultiEdit/NotebookEdit inside the Pond's root (`mainReadOnlyRoot`, a chat with no workspace
  whose `cwd` is the root); the refusal is a message pointing at `open_stream`, never an
  approval prompt: the chosen permission mode alone decides whether to ask (Skip approvals never asks, Bash is never escalated
  by the Main guard). Codex keeps Main read-only through the sandbox (read-only, or workspace-write with the joined Streams as
  writable roots) and its approval policy follows the chosen mode. A Duck edits a
  Stream by full path: `SessionHost.guardEdit` refuses a file inside a Stream's folder the Duck has not joined, and takes
  the per-file lock (`file-locks.ts`, one lock per absolute file, so per Stream) for the ones it has.
- **Room.** Creating, joining or leaving posts one line from Squeak under the Duck's name: `created Stream <title>`,
  `joined Stream <title>`, `left Stream <title>`. Opening a Stream the Duck is already in posts nothing.
- **State.** `DuckView` and `RoomThread` carry `streams?: {workspaceId, branch, title?}[]` (the Streams the Duck is in now, absent when none: the Stream its chat is in first, then the most recently joined; a Stream leaves the list when its branch merges into the default branch or it is archived, and one joined only because the chat moved there (`duck_streams.via='place'`, as opposed to `open_stream`'s `'open'`, the default for rows from before the column) is left when the chat's place moves on; the daemon decides, surfaces never filter; the Mac subheader fits as many chips as the width holds and puts the rest behind a "+N" menu, `StreamChipFit`).
  A `thread` frame is sent on join and leave. `GET /native/projects/<id>/changes` lists a Duck once per Stream it is in
  (join order). The Mac draws one chip per Stream in the Duck's top bar ("Pond" when none; a click opens Changes narrowed
  to it), lists the Streams in the Duck circle's tooltip, groups Changes per Stream, and shows Squeak's `created/joined/left
Stream` Room lines as compact moment lines (`DuckStreams.swift`, `RailLists.swift`, `RoomMessages.swift`).
- **Clean-up.** A working copy with no Duck in it (any Duck that joined it, or whose chat runs there), no busy chat, a
  clean folder and a branch pushed or merged is removed; the branch stays. After a leave, and every 15 min while the host
  runs.
- **Held back (no behaviour).** `nest` / `poweredBy` are optional on `DuckView` and `RoomThread` for members' own ducks.
- **Phone, cards (phase 3).** With the flag on the phone view carries `ducksOwnBranch: true`, each project pond's
  `branches` (`{name, ducks, lastActivityAt?, pr?}`, newest first, Main left out; `pr` reserved, not read yet; `streams`
  stays for old phones), and each chat's `duckId`, `branch` or `onMain` (also on the pond-threads rows and the host's
  `/threads`). The signed `pond` command `duck-place {duckId, place, message?}` runs `POST /native/ducks/<id>/place`
  (flag on, a duck of the Mac's own view, a pond that is not remote; `place` is the strict host shape). The iPhone
  (`SqueakCore/DuckMode.swift`) lists ducks newest first with a branch label, "Group by branch", no stream picker on a
  new duck, the duck menu (Branch off, Work with…, Move to main) and a header of the branch or "main · read-only" (no
  pull request on main); a remote pond keeps no code chrome. `cardLabel`/`sessionLabel` read "Duck · branch" ("main"
  in the pond's own folder). Flag off, nothing of this is sent or drawn.

- **Migration** (first start, idempotent): every non-archived session in a pond becomes one duck (the older
  `session_ducks` table is no longer read, its rows became ducks by Mac 2.34.6). A migrated duck's `colourSeed` is its first
  session id, so colours do not change; a new duck's is its own id. A chat that appears later gets its duck the first time
  the room sees it. A `name` of null follows the chat title.
- Routes (token-gated, strict bodies, unknown keys 400): `GET /native/projects/<id>/ducks` -> `{ducks: Duck[]}` (ducks
  with no session, and those whose chat was active in 30 days, newest first); `POST /native/projects/<id>/ducks
{name: 1..32, role?: 0..80}` -> 201 `{duck}` (identity only: idle, no place, no session);
  `PATCH /native/ducks/<id> {name?, role?}` -> `{duck}`; `POST /native/ducks/<id>/state {open}` -> `{open, duck}`. The
  session routes `PATCH /native/sessions/<id>/duck` and `POST .../state` still work and resolve the session's duck.
  SSE `event: thread` carries the `RoomThread` on a name, role, open or closed, or place change.
- **The room page's `threads` are one per duck** (a duck with no session has `sessionId: ""`, state idle). Each adds
  `duckId`, `colourSeed` and `place`; `sessionId` is the duck's current session. A duck is listed while its chat was
  active in 24 h, and always while it has had no session. `RoomTurn.duckId` names the duck that worked a turn.
  `RoomThread` still carries `name`, `role?`, `open`, `lastActiveAt` and `RoomTurn.ducklings?` as before.
- Closed (ADR 0007): keeps its name (counted as taken, so no other Duck of the Pond gets it) and can still be given work:
  a job candidate and suggestion, `open_jobs`, `claim_job`, and `hand_off toDuck` all reach it, and an
  @mention by anyone but Squeak's own lines. Any delivery that starts a turn (a person's message, a Go/Allow on a job, a
  hand-off, an @mention) opens it. A Member's direct message from the web chat page does not (08.2, `room-closed-ask.test.ts`). A Closed Duck that asks
  something stays Closed: `needsYou` and the thread `ask` show in the Room and Needs you, and closing a tab
  (`/state`, or the old `archive` route without `stop`) never denies the question (`standDown` runs only on Stop).
- Matching ranks **ducks**: name, role and the current chat's title count 3 each, the `working` intent 2, notebook words (none now) and
  the duck's last four turns (across all its sessions) 1.5. `suggestion.sessionId` is its current session ("" for a duck
  with none), `suggestion.duckId` its id; a working duck is suggested with `state: "working"` (it can claim "after this").
  `pitch` and `reason` read as before.
- **Pond Notebook** (`pond-notebook.ts`, table `pond_notebook`, migration after `room_posts` detail): one shared list of
  lessons per pond, at most 40 lessons and 6000 characters in all (300 each, one line). Past either cap the lessons
  given out in a briefing longest ago go first (`last_used_at`, then oldest). Written only at Task end: the agent tool
  `remember {lesson, taskDone: true}` (renamed from `note_to_notebook`, still answered as an alias) is refused unless the chat holds a working Task from the Room and says
  `taskDone`, and after 3 lessons for that Task. Every new Duck's catch-up briefing (`RoomTasks.briefingOf`, the
  `notebook` hook) lists it and tells the Duck to add only lessons that will last; reading marks each lesson used.
  The Owner reads and edits it: `GET`/`PUT /native/projects/<id>/notebook` (`{entries: string[]}` replaces the list in
  that order; over the caps is a 400, not a trim), drawn in Pond settings > Agents (`PondNotebookSection.swift`,
  `NativeNotebook.swift`). The old per-duck notebooks moved into it once at startup (`migrateDuckNotebooks`, one entry
  per line, a Duck entry of unknown author, then cleared); nothing writes `ducks.notebook` any more, and a duck's agent note no
  longer carries a notebook.
- **Memory entries** (spec 10, slice 10.1; the Notebook's new name, daemon only so far): every entry carries
  `by: {kind: "person" | "duck", name, taskTitle?}`, `createdAt`, `lastUsedAt` and `pinned` (a person's entry). `overCap`
  never drops a pinned entry: past the caps only Duck-added entries go, least recently used first; a person's add that
  the people's entries alone would push past the caps is a 400. Per-entry routes, the Owner's (token holders; the service
  refuses any role but the Owner with 403 "Only the Owner can do that."): `GET /native/projects/<id>/memory`
  (`{entries, maxEntries, maxChars}`), `POST .../memory {text}` (201 `{entry}`, 409 for the same text, 400 empty or over
  the caps), `PATCH .../memory/<entryId> {text}` (an edit makes the entry the person's, pinned; times kept),
  `DELETE .../memory/<entryId>`. The old `GET`/`PUT .../notebook` stays unchanged on the wire until the Mac moves
  (`by` is one string there: a Duck's name, "owner", null when unknown): a `PUT` keeps a line that matches an entry
  whole (a Duck's stays a Duck's), a changed or new line is the person's, a line left out is removed. Migration
  (`MIGRATIONS`, last step, `native.db` copied first as `backup-before-memory-entries`): existing lessons become Duck
  entries with an empty name; one whose old `by` was "owner" becomes a pinned person's entry.
- **Memory unseen and edit-memory** (slice 10.3): `/state.pondMemory` is `{[pondId]: {unseen}}` (`PondMemoryWire`,
  `shared/shapes.ts`; additive, only the Mac and web read it, not the phone channel): the Duck-added entries written
  since this person last opened Memory. A person's own entry never counts; deleting or editing an entry (an edit makes
  it the person's) lowers it. The seen time is kept per Pond per person in `<support dir>/memory-seen.json`
  (`native/memory-seen.ts`; no `native.db` column; this Mac's person is `owner`). A Pond never opened counts all its Duck
  entries. Reading the list does not clear it: the surface calls `POST /native/projects/<id>/memory/seen` when the person
  opens Memory. The host serves the counts at `GET /native/memory-unseen`; the daemon's `PondStreamsFeed` (generic) keeps
  the last copy for `/state` (`pondMemory` option of `createFleetRuntime`). `me.can["edit-memory"]` (`pond-policy.ts`) is
  `true` for the Owner and the sentence "Only the Owner can do that." for a Member, a Viewer or an agent; surfaces gate
  the Memory controls from it.
- **Memory reaches Members** (spec 10, slice 10.1c): a shared Pond's Memory is one cloud document, kind `memory`, id
  `memory`, written only by the Owner's Mac (in the relay's feed and Pond kinds, not in a guest's write scope, so a
  Member's token gets 403 like `room` and `rtasks`). Shape `{v:1, entries:[{id, text, by:{kind:"person"|"duck", name,
taskTitle?}, createdAt, lastUsedAt, pinned}], maxEntries, maxChars}` (`src/shared/memory-document.ts`; the strict reader
  drops a malformed entry and holds to 40 entries / 6000 characters / 300 per entry). `RoomSync` republishes it after a
  Memory change (`PondNotebook.onChange`: a Duck's lesson, an Owner add/edit/delete, the whole-text save; not a repeat
  lesson or a briefing's "used" touch) and on each refresh, writing only when it differs from the cloud
  (`flotilla/memory-sync.ts`; an empty Memory removes the document). `readSharedMemory(port)` is the Member-side reader and
  counts only a document the Owner signed. The entry TEXT leaves the Owner's Mac for the Members: switch it off with
  `shareMemory` / `SQUEAK_SHARE_MEMORY=off` (`docs/flags.md`); a copy already in the cloud is then removed. A local Pond
  publishes nothing. The Mac and iPhone do not read it yet. The web reads it (slice 10.5): `webapp/src/pond/feed.ts` opens
  `memory/memory` like the Owner's other documents (signed by the Owner's key, `readMemoryDoc`; a missing, forged or
  malformed one is the empty state), and the Pond's Memory tab (`#/ponds/<id>/memory`, `webapp/src/pond/memory-format.ts`)
  lists it newest first, read only: no edit controls, the Owner edits on the Mac.
- The agent note adds "You are <name>, a duck in <pond>; your role: <role>", the current stream (from the note's own
  "This thread" line).

## Canvas

A canvas is a folder `canvases/<slug>.canvas/` in a pond (Main or a duck's working copy, so git and branches carry it):
`canvas.json` (`{version: 1, title, artboards: [{id, name, width, height,
background?}]}` in order), `artboards/<id>.html` (self-contained HTML/CSS, inline SVG ok, body exactly width x height px)
and `assets/` (images, by relative path). A canvas has no kinds: a new one is blank with one 1920x1080 artboard (or the
width and height given), and every artboard may be any size (an old `kind` in `canvas.json` is dropped on read). System and
web-safe fonts only.

- Host: `src/native/canvases.ts` (format, templates, path safety, watcher). Routes (token-gated, no CORS):
  `GET /native/projects/<id>/canvases`, `POST /native/projects/<id>/canvases {title, width?, height?}` (a `kind` from an older client is ignored),
  `GET /native/canvases?path=` and an SSE `GET /native/canvases/stream?path=` (`hello`, then `changed`, debounced 300 ms).
  A canvas also lists in Artifacts as kind `canvas`.
- Artboard sources (`canvas-sources.ts`): design (default, one HTML file, scripts off), page (`files` under `pages/<id>/`, scripts on, size is the viewport, reads only its folder) or live (`liveUrl`, localhost only, never in a bundle). Export (`canvas-export.ts`, `POST /native/canvases/export?path=` `{format, artboards?, scale?}`): html folder and zip work; png/jpg/webp/svg/pdf need a `CanvasRenderer` (none wired yet); files land in `<pond>/exports/<slug>/`.
- Agent tools: `canvas_create`, `canvas_add_artboard`, `canvas_update_artboard`, `canvas_export`; a Duck opens a canvas with `show` (`canvas_open` folded into it); the format note is
  `CANVAS_LINE` in `src/native/thread-context.ts`.
- No hand editing (25.4): people change a canvas by asking a Duck. The Mac shows Pads (artboards) in a list beside the
  pasteboard: drag to reorder, "+" adds a Pad (sizes are only shortcuts), right-click renames, moves, resizes, duplicates,
  deletes; a blank canvas shows size chips. Route: `POST /native/canvases/manage?path=` `{op: add|rename|duplicate|delete|reorder|resize, ...}`
  (canvas.json only). The screen says "Canvas · Beta" and "Pads"; code keeps `canvas` and `artboard`.
- Remote ponds: a canvas is an output (`SHAREABLE_KINDS` has `canvas`); the owner's Mac sends the folder as one
  `<slug>.canvasbundle` (`packCanvasBundle`: canvas.json, artboard HTML, assets as base64, 25 MB at most, no links), the
  member's Mac unpacks it (`CanvasBundle.unpack`, every name checked) and draws it view-only with PDF/PNG export. No remote editing.
- Room cards: the host remembers which canvases a chat's canvas tools made or changed (`Room.noteCanvasTouched`); the next
  `done` post of that chat in the room carries them as `canvases: [{id, path, slug, title, artboards}]` (stored in
  `room_posts.canvases`; the Duck never writes it, a request body cannot set it). The Mac draws a card under the done line:
  the Owner's tap opens `path` like the Canvases list, a Member's opens the view-only bundle by `id` (the artifact wire id).

### Room v3 on the Mac: zoom and artifacts

A card's top opens its Duck's real chat in place (a layer above the feed that grows out of the card); Esc, the back button or a
pinch out returns to the card. The feed keeps its scroll and rows underneath. While zoomed the right rail is that Duck's (Changes,
Files, Review, Terminal) and "Open as tab" pins the chat as a tab. With the Room showing, a Duck clicked in the sidebar zooms its
current card (open work first), else opens its tab. A result card may carry `moment.result.artifacts`
(`{id, kind: canvas|screenshot|design, title, thumb?, openPath}`); the Mac shows them as chips that open the artifact tab.
