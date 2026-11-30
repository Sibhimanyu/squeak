# 02. Pond standing and membership: one answer per Pond, one record per person

Theme 2 of `docs/architecture/README.md`. Decided with the owner 2026-11-30. Builds on ADR 0006 (Pond policy).

## Problem

Who may do what is still decided outside `decide`: 59 role comparisons in `src/flotilla/service.ts`, the old `caps`
read by `native-phone.ts:589-598`, 7 Mac files comparing `role == .owner`, 12 `PondCan(role:)` constructions, web
`parts.tsx:99` and `Pond.tsx:432`. The Mac defaults an unknown role to Owner in 8 places. The web's `needsYouOf` passes an
empty member id to `canOf`, so per-person overrides are ignored. "May this person start a Duck here" is answered in four
places (`mount.ts`, `startsOnThisMac`, the start queue, `commandRefusal`). On the relay a person's membership lives in five
stores (`people_memberships`, `acctponds/<user>`, sealed `members`, `revoked/<pond>`, `devreqs`), reconciled by hand in
about eight `handler.js` functions, behind 65 `SQUEAK_PEOPLE_TABLES` guards.

## Decisions

- An unknown role means Viewer (read only) until the daemon says otherwise.
- **Host Mac** is the code and glossary term for the Mac that holds the Pond's folder and runs its Ducks; questions
  about "this Mac" stop being role checks. Not a user-facing word.
- The relay's people tables are the only membership record; `acctponds` shrinks to a per-account pointer
  (`pondId`, `ownerKey`, `left`, `deleted`). The tables are always on (the switch goes).
- The relay is the floor (membership, Owner-only people actions, no Viewer writes); `me.can` from the Host Mac is the
  full answer. ADR 0006 says so.
- Removed now: the `caps` flags, the old Mac `/invites/<id>/accept|decline` aliases, the git-ignored `client/` residue.
  The pairing-era routes (`/account/link`, `/link-ticket`, `/device-request`) are iPhone-only; they go when iPhone resumes.
- Per-person hourly limits stay product constants (starts 10, artifact fetches 30, Room posts 60), in one table in
  `docs/ponds.md`, enforced by one `Quota`.
- The web uses the Mac's wording ("Changed 4 files, +120 −30") and the real member id in Needs you.

## Design

Daemon: **PondStanding** (`src/flotilla/pond-standing.ts`): `standingOf(pondId, actor) → { hostMac: boolean, role,
policy, can(action, ctx) → true | sentence }`, built on `decide`. Every check in `service.ts`, `mount.ts`, start queue,
`commandRefusal`, `native-phone.ts` goes through it; `ThreadStart.plan(pond, requester, spec) → { where: this-mac |
owner | ask | refuse, reason }` is its one start decision. `/state` sends `me.can`, `endOffer`, `statusLine`, `counts`,
`canStartHere` as required fields.

Relay: **pond-access** module owning every membership transition (invite, join, leave, remove, delete-pond, revoke) and
the stores it touches, in one order, idempotent. `handler.js` calls it only.

Quota: `Quota(limit, windowMs, now).take(key)` replacing `takeStartSlot`, `takeArtifactSlot`, `RoomSync.takeSlot`,
`deviceAdds`.

Mac: views take a `PondChrome` built once from the daemon's fields; delete `PondCan.roleDefault`, the 12
`PondCan(role:)` sites and the stray role branches. Web: `canOf` only, with the member id.

## Tests

- `standingOf` matrix (Host Mac or not x role x policy x override x action).
- Relay: each transition from each starting state leaves the tables and the pointer consistent; a retried transition is
  a no-op; Viewer write refused.
- Swift source scan: no view reads a role or builds `PondCan`; unknown role draws as Viewer.
- Web: member overridden to `reachDucks: direct` is counted correctly in Needs you.
- `Quota` table test.

## Depends on / unlocks

Independent of 01. Unlocks the `FlotillaService` split (theme 5) and relay route split (theme 4).
