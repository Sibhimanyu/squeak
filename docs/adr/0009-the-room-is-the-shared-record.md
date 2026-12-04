# The Room is the shared record; a Duck's chat is its workbench

Everything that changes a Pond or passes between Ducks leaves a line in the Room; detail stays in the Duck's chat. A
direct-chat turn that changes something (files, a push, an artifact) leaves one collapsed plain-words line; questions
and chat that change nothing stay in the chat. Ducks talk to each other only through the Room (`send_to_chat` goes):
an @mention reaches the other Duck's chat as a message from the Room, linked to its line, and the reply goes back to
the Room. Ducks wake only on an @mention, the decider's pick or a change to their own Task. Tasks come only from the
Room (make it a task, the decider, hand-offs); a direct chat never makes one.

The owner decided this on 2026-11-30: direct prompts left no sign in the Room and Ducks could coordinate out of sight,
so nobody could tell from the Room what had happened. The quiet rule still holds: a solo Pond with one Duck working
gets no such lines.

Addendum 2026-11-30: Ducks waking each other with no person in between are capped at 8 in a row; then they pause and
the Room shows "Ducks paused, waiting for a person".

Amended 2026-12-03 by ADR 0011: Milestones gather on one Room card per piece of work, in every Pond; the per-turn line goes and the quiet rule no longer hides Milestones.
