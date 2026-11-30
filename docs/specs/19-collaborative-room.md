# 19. The Room as a collaborative space (threads, reactions, presence, unread)

Owner request 2026-11-30: the Room should feel like a real team chat (Slack, Cliq). Builds on ADR 0009, specs 16-18.

## Decisions

- **Threads.** Any message can have replies in a side panel; the Room shows "3 replies · Upma, Asha" under it. Every
  Task is a thread on its card: its updates, hand-offs and questions go in the thread, and the card in the main Room
  shows its latest state. The main Room keeps conversation and Task cards.
- **Reactions.** Six quick emoji plus a picker. Ducks react too, replacing lines: 👀 when a Duck picks up your
  @mention (instead of a "took it" line), ✅ when done (with the card).
- **Presence and typing.** Avatars of who is here now at the top; "Asha is typing…" for people; "Upma is working on
  it…" with the working glyph for a Duck on your message.
- **Unread and mentions.** A "New" divider where you left off, a Jump to latest pill, an unread count on the Pond in
  the sidebar; an @mention of you is a notification and a highlighted row, and the Pond's unread count marks it (not red: red
  means failure only, DESIGN.md).
- **Edit and delete your own.** "(edited)" and "Message deleted"; a Duck that already read it gets the edit only when
  it is @mentioned in it.
- **Previews.** Files and images as thumbnail chips now; web link cards later (they need the Owner's Mac to fetch).
- **Long Rooms.** Today, Yesterday and date dividers; ⌘F search across messages and Tasks.
- **No read receipts.**
- **Mac and web draw the same** from daemon and relay state.

Task-state lines (took it, blocked, done) live in the Task's thread; the main Room shows the card with its latest
state and reply count.

## Design

Data (sealed Room documents, `src/shared` shapes from spec 03): `replyTo`/`threadOf` on posts (a Task's thread id is
its card post), `reactions: { emoji: [actorId] }`, `editedAt`, `deletedAt`; per-person `readUpTo` (private, relay-owned,
not shared) for unread and the divider; presence and typing as short-lived relay signals (not stored in the Room).
Daemon: Task updates post into the Task's thread; the decider and mention delivery react 👀/✅ through the same
reaction path; RoomVoice applies to thread posts. Notifications: an @mention of a person notifies them (daemon on the
Owner's Mac, relay notice for Members).

## Tests

A Task's updates land in its thread and the card shows the latest state; reactions round-trip on Mac and web
fixtures; 👀 replaces the took-it line; unread divider and count from `readUpTo`; mention notifies once; edit reaches a
Duck only when it is mentioned; search finds a Task by title; no "seen by" anywhere.

## Depends on

Specs 03 (shapes), 16 (Room as record), 17 (cards), 18 (polish). Mock first (spec 17's HTML mock includes threads).

## Notify once (owner, 2026-11-30)

Beside `readUpTo`, each person has a `notifiedUpTo` marker so a mention notifies once across Mac, web and phone.

## Task cards and notifications (owner, 2026-11-30, from the HumanLayer study)

- A Task card lists its documents beside its Ducks (plan, research notes, Pads, Changes), each opening as a popout, and
  its comment counter ("3 of 5 resolved").
- Each person chooses what notifies them in Settings: mentions, Needs you, my Tasks finishing, any Task finishing
  (defaults: mentions, Needs you, my Tasks).
- Each Task has a folder (plans, notes, findings, deliverables) any Duck on the Task reads and adds to; the Task card
  shows it as Files (Factory study).
- A failing Task becomes "needs you" after 3 failures; Tasks have Pause and Resume.
