# One work state; surfaces are projections

Amends [ADR 0009](0009-the-room-is-the-shared-record.md), [ADR 0010](0010-thread-and-duck-chat-are-one-conversation.md),
[ADR 0011](0011-milestones-gather-on-one-room-card.md) and [ADR 0015](0015-room-threads-and-duck-tabs-replace-the-zoom.md)
where they let more than one place decide the state of a piece of work.

The daemon has one module, WorkState, that decides the state of every Task and every Duck. It holds one state machine per
Task: queued, working (what it is doing now and its Ducklings), needs you (a question with its options, or an approval),
then done (one outcome sentence, at most four bullets, chips) or failed (a reason). It is fed only by facts that happened:
a turn starting or ending, tool steps, the host's one list of Ducklings, asks and approvals, pull request facts, the
decider's or a person's routing, and a person's actions. A Task is done only when its turn has ended and every Duckling
has finished. When work is routed it records whether a new Duck was hatched or an existing one chosen, when that Duck last
worked, and the decider's reason in words.

Every turn carries its origin: a Room Task, a thread, an @mention, a hand-off, outside work, or the agent's own. The
origin is required when a turn is sent, and one policy says what each origin may produce. A thread turn produces only
thread entries: never a Task, a card, a summary or a moment. Outside work may open a card, by ADR 0011's rule. No origin
lets Squeak write a Room line on a Duck's behalf: what the old Squeak-written summaries said is now the card's outcome.

Every surface draws WorkState and derives nothing: the Room card, the thread, the Tasks lanes, moments and Needs you,
the sidebar and Pond rollups, the Dashboard, and the phone and web shapes. WorkState sends one change per Task and per
Duck, so no surface waits on a poll or misses the end of a turn. A Duck is working when its chat has an open turn or a
running Duckling; that one rule replaces the card's, the sidebar's and the host's separate rules.

One read model, Attention, owns unread, seen, needs-you counts and the "new" divider per Pond, per thread and per chat.
What is on screen is read. A Pond row shows one mark (waiting, then unread, then working, then error). Waiting-on-you
counts only real decisions and clears when acted on. The divider marks only what arrived while the person was away. The
daemon holds the read markers, including one per thread; the Mac reports what is on screen and counts nothing. The Room,
the thread panel and the chat transcript share one at-bottom rule.

The owner decided this on 2026-12-07: on Mac 2.50.1 the Room contradicted itself (a thread "Hi" became a Task card and a
Squeak-written summary with two Needs-you badges, working rows outlived their turn and showed twice, a card said Done
while its Ducklings ran, a Duck's question never reached the Room, "N new" showed while the Room was in view). About ten
producers decided work state, three rules decided "working" and nine places counted attention. Patching each one would
have left them free to disagree again.

What this changes in the older decisions: ADR 0009's "one collapsed plain-words line" and ADR 0011's "finish line" and
"a model words them" now mean fields on the card, never a separate Room post written by Squeak. ADR 0010's "a direct
message to a Duck that holds a Task also shows in that Task's thread" comes from the turn's origin, not a mirror copy.
ADR 0011's card status (In progress, Needs you, Blocked, Done) is WorkState's status; a Duckling's work still counts as
its Duck's, and now holds the card at working until it ends.
