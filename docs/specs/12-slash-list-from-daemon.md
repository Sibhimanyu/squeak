# 12. The `/` list comes from the daemon, with Squeak's own `/compact`

Owner report 2026-11-30: `/compact` does not show in the composer's `/` list.

## Cause

The Mac builds the list (`SessionDetailView.swift:927`) from the daemon's disk scan of skills and plugins plus the
chat's init message `slash_commands`, assuming the init carries built-ins "such as `compact`"
(`ComposerPicker.swift:164`). The current Agent SDK's init lists only skills and plugin commands (291 entries in the
owner's latest init, no `compact`), so no built-in appears. Squeak's own Compact (`POST /native/sessions/<id>/compact`)
is not reachable from `/`.

## Decisions

- The daemon serves the whole `/` list for a chat (`GET /native/sessions/<id>/commands`): Squeak built-ins first, then
  skills and plugin commands; the Mac draws it and stops scanning disk or reading init messages.
- One built-in for now: `/compact [instructions]`, running Squeak's Compact with the instructions. Others need a named
  flow first.
- `/compact` is Claude Code's own built-in command; Squeak's Compact sends it to Claude chats (`host.ts:985`, which
  already queues it on a busy chat) and calls the runner's compaction for Codex. A Codex chat that is busy queues it
  too instead of refusing with 409.

## Tests

The list contains `compact` before any turn and after; `/compact keep decisions` calls Compact with the instructions;
on a busy chat it queues and runs at idle; Mac source scan: no `slash_commands` parsing.
