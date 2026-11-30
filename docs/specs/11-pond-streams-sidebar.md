# 11. A Pond expands to its Streams; one record of who is in each

Owner request 2026-11-30.

## Today

Expanding a Pond in the Mac sidebar lists its Ducks, which are already shown in the Room roster and elsewhere; every
row reads "main". The data already allows many Ducks per Stream and many Streams per Duck (`duck_streams`,
`store.ts:1860`; ADR 0003), but a Duck that never joined a Stream falls back to the Stream its chat runs in
(`room.ts:1183` `placeOf`) and an older `ducks.workspace_id` column, so "which Ducks are in this Stream" has two
answers.

## Decisions

- `duck_streams` is the only record of who is in a Stream. The `placeOf` fallback and `ducks.workspace_id` go (one
  migration records any still-implied membership as joined). A Duck is in a Stream when it started there or called
  `open_stream`; it leaves by `leave_stream`, or automatically when the Stream is merged or removed.
- Git decides which Streams exist: the daemon reads the Pond's working copies, including ones made outside Squeak.
- An expanded Pond lists Streams, not Ducks: **Main** first (Ducks in no Stream), then Streams by newest activity. A
  non-Git Pond has no Streams, does not expand, and opens its Room on click.
- A Stream row: name (title, else branch), avatars of its Ducks, the working glyph only while one of them works, the
  Needs-you mark if any needs you, change counts (+/−), last activity.
- A row has one mark slot (DESIGN.md): needs-you wins over working; change counts and last activity sit on the
  second line.
- Clicking a Stream opens a "Which Duck?" popout: its Ducks with status, plus "New Duck in this Stream". One Duck opens
  directly; none shows only "New Duck in this Stream".
- A Duck in several Streams appears under each.
- Live: `/state` carries each Pond's `streams: [{ id, name, branch, main, ducks: [duckId], status (spec 01 rollup),
added, removed, lastActiveAt }]`, and the daemon emits a change when a Duck joins or leaves, a working copy appears
  or goes, a merge lands or a status changes. The Mac draws only; no Mac git reads or polling.

## Design

Daemon **PondStreams** module: `streamsOf(pondId) → StreamView[]` from git working copies plus `duck_streams` plus
spec 01's rollup; `join(duckId, streamId)`, `leave(...)`, `onMergedOrRemoved(streamId)` (removes memberships);
change events through the existing host event stream. `room.ts` `streamsOf`/`placeOf`, and the Mac's own stream
grouping, go.

"New Duck in this Stream" starts a Duck that joins the Stream at start (ADR 0003: it still runs Pond-wide).

## Tests

Membership only from `duck_streams` (a Duck with no row is in Main); merge removes memberships; a worktree added in
Terminal appears; a Duck in two Streams lists under both; the row's glyph follows only its Ducks; click with 0, 1, 2
Ducks; Mac source scan: sidebar reads `pond.streams` only.

## Depends on

Spec 01 (rollup) for the row status.

## Stream setup file (owner, 2026-11-30)

A shared setup file in the Pond's repository (branch naming, files to copy into a new Stream such as `.env.example`,
setup commands) plus an uncommitted per-Mac override, so any Mac (including a Member's, spec 26) sets up a Stream on
its own.
