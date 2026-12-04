# 30. The Board

Owner decision 2026-12-04, ADR 0013 (amends ADR 0001; spec 16 and spec 21 routing).

## Today

Routing (`room-task-routing.ts`, `decider.ts`) compares a new Task's words with each Duck's past Task texts, last four
prompts, role and Memory lines (TF-IDF or on-device embeddings), plus word overlap with the files it touched. What a Duck
is on now lives in three loose places: `working` posts (prose, and agents are told not to post them), the turn's
`set_progress` strip, and the timeline's edits. Nothing says where a Duck _intends_ to work, so two Ducks can take
overlapping work unseen, and the decider guesses from words. A bare "make it a task" routes on the last person message
only, not the discussion it closes.

## Decisions

- **One Board per Pond**, one row per Duck (Closed Ducks keep their last row, marked idle):
  `{ duckId, goal, stream, paths[], status: "working"|"blocked"|"idle", blockedOn?, taskId?, updatedAt }`.
  `goal` is one line (≤ 160 chars). `paths` are repo-relative files or directories (≤ 20, globs not allowed).
- **Two writers, facts win.** Squeak writes `stream` (the Duck's place), `status` (turn state; `blocked` when it asks a
  person), `taskId`, and adds the files the Duck actually edits to `paths`. The Duck writes `goal` and the paths it
  means to touch with one agent tool, `set_scope {goal, paths}`, which it is told to call when it takes a Task or its
  plan changes. A Duck that never calls it still has a correct Board row from the facts.
- **Clearing.** When a Task ends, `goal` and the declared paths clear; edited paths stay 24 h as "recently touched"
  (they are still the best routing signal), then drop.
- **The decider reads the Board.** A Task's likely paths come from the file names and directories its text and
  discussion name, and from the Pond's file list matched to its words. Fit = path overlap with the row's `paths`
  (strongest), then text similarity against `goal` and the existing texts. Context and busy penalties are unchanged. The
  routing line names the reason ("works in macos/Room/").
- **Routing reads the discussion.** The decider compares the Task text _and_ the discussion it carries (spec 16), not
  the last message alone. The title still comes from the Task text.
- **Overlap warning.** When a Task routed to a new Duck, or a `set_scope`, overlaps another working Duck's paths in the
  same Stream, the Room card shows "Overlaps Cleo in macos/Room/" and both Ducks' next briefing says so. It warns; it never
  blocks or reroutes.
- **One-shot split.** When plan-first fires (21.14) on a Task from the Room, one model call may split it into 2–5
  sub-Tasks with their own paths; each routes through the Board like any Task, as children of the first. The person sees
  the split on the Task card and can undo it (one Task again). No planner stays running.
- **Readers.** `read_room` returns the Board beside the posts. The Task briefing lists the other working Ducks' goals and
  paths. The Mac shows it later as a Room side panel (not in this spec; no UI change without the owner).
- **Not in scope.** No locks, no agent that watches the Board, no per-message cost. Private Ducks have no Board row.

## Shape

Store table `pond_board` (migration after `pond_notebook`): one row per `(projectId, duckId)`, JSON `data`. Daemon only;
`/state` gains `board` per Pond for surfaces to draw (surfaces compute nothing). Agent tool `set_scope` in
`agent-tools.ts`. Decider input `DeciderDuck` gains `paths` and `goal`; `ScoredDuck` gains `pathOverlap`.

## Tests

Board row from facts alone (no `set_scope`): stream, status, edited paths. `set_scope` sets goal and paths, is capped,
rejects globs and paths outside the Pond. Clearing at Task end keeps edited paths 24 h. Decider: a Task naming a file a
Duck declared routes to it over a Duck with more similar words; a Task with no path signal routes as before (existing
decider tables stay green). A bare "make it a task" routes on the discussion. Overlap warning on routing and on
`set_scope`, same Stream only, never on a different Stream. Split: plan-first Task becomes 2–5 child Tasks, each routed;
undo restores one Task. Private Duck: no row. Temp dirs and fakes only.
