# A Task's thread and its Duck's chat are one conversation

A Task thread is the plain-words view of the Duck's chat for that Task; the Duck's chat is the full view of the same
messages (tool steps and detail included). A reply in a thread is delivered to the Duck holding the Task (after a
hand-off, the new holder) and its answer returns to the thread; a direct message to a Duck that holds a Task also shows
in that Task's thread, credited to its sender. Direct work with no Task gets a thread rooted at its trace line (spec 16);
a direct chat still never makes a Task. A Duck's chat marks each Task with dividers linking to its thread. One routing
rule covers the Room: a thread reply goes to that thread's Duck, an @mention to the named Duck, a new Room message that
reads like work to the decider, anything else wakes no Duck.

The owner decided this on 2026-11-30: as two separate pipes, a discussion about one piece of work split between the
thread and the Duck's chat and each side missed the other.

Addendum 2026-12-06: Members of a shared Pond can read a Room Duck's chat by default, read-only. The Owner's Mac seals
every non-Private Room Duck's chat into the Pond's `threads`/`tevents` documents (ADR 0005; Private Ducks are never
written), and a Member zooming into that Duck's card reads it from there, stamped "as of" when the Owner's Mac is offline.
A Member steers through the Room with an @mention of the Duck; a direct message goes only where the Pond policy allows
`message-duck` (ADR 0006). The owner decided this on 2026-12-06 so a Member's Room is the Owner's Room, not a summary of it.
