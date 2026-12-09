# The Room is the source of truth; platform mirrors are projections plus inputs

Extends [ADR 0009](0009-the-room-is-the-shared-record.md) and [ADR 0016](0016-one-work-state-surfaces-are-projections.md)
to platform mirrors (Cliq today, any chat platform later).

The Squeak Room, with WorkState for the state of work, is the only source of truth. A mirror such as a Cliq channel is
two things and nothing more: a projection of the Room, and an input to it.

Input becomes Room state first. A person's message, reply, quote-reply, edit, delete or button tap in the platform is
applied to the Room or to WorkState, and only then reflected back out. Nothing lives only in the platform. A platform
message the Room cannot accept is a dead letter with a reason, never a silent drop.

The mirror decides nothing. Card states, labels and buttons come from the Room post and the WorkState version. A platform
id is only an address (mirror_message, mirror_thread). The mirror reads the same daemon projections the Mac draws (the
Room feed, the thread projection, the work cards) and derives no second copy of any of them.

Reconcile runs both ways against the Room. Inbound, the platform's history is read and any missed person input is
imported, exactly once. Outbound, any Room post, thread entry or card state that is missing or stale in the platform is
posted again or edited from the Room. Where the platform diverges (an edit we cannot apply, a tap on a card that has
since changed), the Room's version corrects it.

Parity: a mirror of Squeak mirrors Squeak's functionality. Everything the Room does, the platform does too, in both
directions: posts, threads and replies, Duck threads, mentions, Suggested Tasks and their actions, Task progress, asks and
approvals, files, edits and deletes, Duck and Member identity. Where the platform cannot express something, that is
written down with the reason, in the parity matrix kept beside the mirror's docs (docs/cliq.md).

The owner decided this on 2026-12-09. A Cliq message ("say hi to me") was lost on the way in, a Mac thread reply landed
top-level in Cliq, and a Duck's thread never reached Cliq at all. Each came from a mirror path that kept its own state or
derived its own view, so the two sides could drift apart.
