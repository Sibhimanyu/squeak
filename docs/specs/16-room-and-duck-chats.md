# 16. The Room and Duck chats: one shared record

Owner request 2026-11-30, ADR 0009.

## Today

A direct prompt's reply stays in the Duck's chat; the Room hears only if the Duck calls `post_to_room`. Ducks reach each
other privately with `send_to_chat` (writes into another Duck's chat, never in the Room) and publicly with `hand_off`
or an @mention. Room lines: people's posts, Task lines and finish summaries (`room-finish.ts`), Duck posts, hand-offs,
joins and leaves, Duck questions (spec E). Quiet rule: solo Pond with one Duck working skips status lines.

## Decisions

- A direct-chat turn that changes something (edited files, a push, an artifact) leaves one collapsed Room line in plain
  words (RoomVoice), e.g. "Upma changed the login page for Sibhi", with a Details link to the turn. Turns that change
  nothing leave no line. Subject to the quiet rule.
- Ducks talk to each other only through the Room: `send_to_chat` is removed; Duck-to-Duck lines are collapsed by
  default.
- An @mention of a Duck arrives in its chat as a message from the Room, linked to the line; its reply goes back to the
  Room.
- Ducks wake only on an @mention, the decider's pick, or a change to their own Task; people chatting wakes no Duck.
- A Duck answering in the Room writes plain words there; technical detail stays in its chat behind Details.
- Tasks come only from the Room (make it a task, the decider) and hand-offs; a direct chat never makes a Task.

## Design

`RoomTrace` in the daemon: at a direct-chat turn's end, if the turn changed something (from the turn's tool results:
edits, push, shown artifact), write one line through the model writer port (spec 05) checked by RoomVoice, `onBehalf`
marked, linked to the turn. Agent tools: `send_to_chat` removed; `post_to_room` with @mentions is the one way to reach
another Duck; the Room delivers mention lines into the mentioned Duck's chat with a `fromRoom` link.

## Tests

A changing direct turn makes one line, a non-changing one none, a solo one-Duck Pond none; `send_to_chat` absent from
the tool list; a mention reaches the other Duck's chat with a link and its reply posts to the Room; a person's post
without a mention wakes no Duck; a direct chat never creates a Task.

## Follow-up decisions (2026-11-30)

- Consecutive changing turns by one Duck for one person within 30 minutes update one line, not one per turn.
- `list_chats` and `read_chat` stay (reading for context); only writing to another Duck goes through the Room.
- `start_chat` follows the Pond policy's `startDucks` and posts a line ("Upma started Kiwi to check the tests").
- Private Ducks leave no Room lines.
- A direct-chat line names whoever sent the prompt ("…for Asha").

## Amended 2026-12-03

Spec 29 (ADR 0011) replaces RoomTrace's per-turn line: Milestones gather on one Room card per piece of work, in every Pond.
