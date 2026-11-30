# 10. Memory (was the Pond Notebook)

Owner request 2026-11-30: the Notebook's name and interface were not understood.

## Today

`src/native/pond-notebook.ts`: up to 40 one-line lessons (6,000 chars) per Pond; a Duck adds up to 3 when it finishes a
Task (`note_to_notebook`); every Duck taking a Task reads them; past the caps the least recently used go. Mac
`PondNotebookSection.swift`: a text box, one lesson a line, Save and Reload.

## Decisions

- User-facing name **Memory**, subtitle "What your Ducks remember about this Pond". GLOSSARY updated (Notebook →
  Memory; "Memory" no longer avoided). The agent tool becomes `remember` (description in RoomVoice plain words).
- A list, not a text box: each entry shows its text, who added it ("Upma, while doing 'Zoom setup'" or "You"), when
  added and when last used; edit in place, delete, and an Add field at the top. Every change saves at once; no Save or
  Reload.
- People's own entries never drop off; only Duck-added entries drop past the caps, least recently used first.
- The Owner edits; Members read.
- A dot on the rail button when Ducks added entries since you last looked; no Room post.
- Empty state: "Your Ducks will note things worth remembering here, like how to run the app or what you prefer. You can
  add your own too."
- Opens as a popout with Expand (spec 09).

## Design

Daemon: entries carry `by: { kind: person | duck, name, taskTitle? }`, `createdAt`, `lastUsedAt`, `pinned` (people's
entries); `overCap` skips pinned. Routes: list, add, edit, delete per entry (no whole-text save). `/state` sends
`memory.unseen` per Pond (per person, cleared on open). `me.can` gains `edit-memory` (Owner only).

Mac and web draw the list from the daemon; no parsing of lines.

## Tests

Overflow drops only Duck entries; a person's entry survives; a Member cannot edit; unseen count rises on a Duck entry and
clears on open; tool rename keeps old transcripts readable.

## Instruction files (owner, 2026-11-30)

Nested `AGENTS.md`/`CLAUDE.md` load when a Duck works in that folder, with a size cap; the person's request in the
moment outranks standing rules.
