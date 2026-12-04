# 29. Milestones gather on one Room card

Owner decision 2026-12-03, ADR 0011 (amends ADR 0009 and spec 16's RoomTrace).

## Today

Cleo merged three pull requests over 30 minutes in the solo rasanai Pond; the Room showed only "Cleo is working". Three
rules hide it: the quiet rule (`Room.quietFor`: no Members and at most one Duck working drops trace and status lines),
RoomTrace writes only at `turn.ended`, and it counts only files, pushes and shown artifacts in the Duck's own timeline,
so Duckling work does not count.

## Decisions

- A **Milestone** is: a plan step done, a pull request merged, a push to the default branch, a release (tag or GitHub
  release), or a question for a person. Squeak notices them from what happens; the Duck need not post. A model words them
  (RoomVoice-checked), falling back to a fixed wording.
- A Duckling's Milestones count as its Duck's; the Room never names Ducklings.
- **One card per piece of work**, updated in place (`post-updated`), never moved: a piece of work is one plan (the Duck's
  plan steps, as the chat's step strip shows them; a new plan starts a new card), else one person's request (the existing
  30-minute coalescing). A Task's Milestones land on its Task card.
- The card (spec 17 `RoomCard`): headline is the work (plan title or request), status follows the work (In progress
  while steps are open, Needs you while waiting on a person, Blocked when a turn fails or is stopped, Done when every
  step is done or the turn ends finished with no plan), points are the Milestones so far (newest last, at most 4: older
  ones fold into Details), plus "Next: …" when a step is open.
- When the work ends, the finish line at the bottom of the Room says Done and links back to the card.
- A question for a person is always its own new line, and is the only thing that notifies. Card updates notify no one
  (`noWake`, no push).
- Every Pond, solo or shared: this replaces RoomTrace's per-turn "changed X for Y" line. The quiet rule no longer hides
  Milestones; it still hides chatter (took it, working).
- Private Ducks leave nothing. No back-fill.

## Tests

Solo Pond, one Duck: a plan step done mid-turn adds a point to one card without the turn ending; a merged PR and a
release add points; a Duckling's merge lands on its parent Duck's card; a second plan starts a second card; the card
keeps its id and position (append-only feed); statuses In progress → Needs you → Done and Blocked on a failed turn; a
question makes its own line and is the only notice; a private Duck posts nothing; a Task's Milestones update the Task
card; chatter lines still quiet in a solo Pond. Temp dirs and fakes only.
