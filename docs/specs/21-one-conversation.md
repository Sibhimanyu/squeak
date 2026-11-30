# 21. Thread and Duck chat: one conversation, two zoom levels

Owner decision 2026-11-30, ADR 0010. Refines specs 16 and 19.

## Decisions

- One message model: a Task thread shows the people layer (people's messages, the Duck's cards, questions and answers);
  the Duck's chat shows the same messages plus tool steps and detail. "Open Pixel's chat" from a thread zooms in at
  that Task; "View in Room" from the chat zooms out to the thread.
- A thread reply goes to the Duck holding the Task, as its next message ("Asha (in the thread): …"); the answer returns
  to the thread. After a hand-off, replies go to the new holder.
- A direct message to a Duck on a Task also shows in that Task's thread, credited to its sender.
- Untasked direct work: its trace line is a thread root; replies there go to that Duck about that work.
- A Duck's chat shows Task dividers ("Task: Fix timer drift" … "done"), each linking to the thread.
- Routing, one rule: thread reply → that thread's Duck; @mention → the named Duck; a new Room message that reads like
  work → the decider (suggests a Task); otherwise no Duck wakes.

## Design

Daemon **Conversation** module owns delivery between Room threads and Duck chats: `deliver(post)` routes by the rule
above; a Duck turn's person-facing output (card, question, answer) is mirrored into the active thread; each Duck chat
message carries `threadId` when it belongs to one. `RoomTasks` records the holder; hand-off moves it. Mac and web read
`threadId` to draw dividers and zoom links. Replaces the separate mention delivery, `send_to_chat` (already removed in
spec 16) and the thread-specific posting paths.

## Tests

Thread reply reaches the holder and its answer returns; after a hand-off it reaches the new holder; a direct message to
a Duck on a Task appears in the thread; reply to a trace line reaches that Duck; dividers link to the thread; a plain
people message wakes no Duck; one routing table test covering every case.

## Multiplayer rules (owner, 2026-11-30, from the qm study)

- Mid-turn routing, one pure rule: a message to a Duck that is working steers the current turn, queues for the next,
  stops it or is dropped, decided by who sent it and who started the turn (e.g. Sibhi's message steers his own turn;
  Asha's queues). A queued message can be withdrawn, edited or promoted to steer now. Table test of every case.
- Every chat item carries `author` as a field (messages, steers, approvals), never as text.
- Every Room action and command carries a client idempotency key; a retry after a Mac wakes is a no-op (never two posts,
  never two Ducks).

## Plan-first and saving decisions (owner, 2026-11-30, from the HumanLayer study)

- Optional plan-first Tasks: the Duck posts a short plan card in the Task thread and works only after a person taps
  Approve plan. The decider chooses plan-first for big or risky Tasks (many files, touching Main); small Tasks run
  straight; the mode can be switched on the Task card.
- Before a Duck's chat compacts, hands off, or restarts on another Mac, it writes its decisions and open questions into
  the Task thread and lasting lessons into Memory. The Duck's header shows a context meter ("context 72%").
- Every Duck question carries a format (yes/no, choices, free text) and an urgency (now, whenever). Needs you, the
  popout and the phone sort by urgency and show choices as one-tap buttons; urgent questions notify, others wait.
- Ducklings never exceed their Duck: same or fewer permissions, no questions to people (they surface through the
  Duck), no Ducklings of their own.
