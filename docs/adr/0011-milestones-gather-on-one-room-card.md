# Milestones gather on one Room card, even in a solo Pond

A Duck's work shows in the Room as one card per piece of work, updated in place as Milestones land: a pull request
merged, a release out, a plan step done. Squeak notices Milestones from what happens (plan steps, merges, pushes to the
main branch, release tags), not from the Duck remembering to post, and a model words them. A Duckling's work counts as
its Duck's. One card covers one plan, or without a plan one person's request (the 30-minute window), and a Task's
Milestones land on its Task card. The card stays where it was first posted; the finish line at the bottom links back to
it. Its status follows the work (In progress, Needs you, Blocked, Done). A question for a person is always its own line
and is the only thing that notifies. This replaces the per-turn "changed X for Y" line (ADR 0009, spec 16) in every
Pond, and the quiet rule no longer hides Milestones in a solo Pond; it still hides chatter ("took it", "working").
Private Ducks still leave nothing. No back-fill of work done before this.

The owner decided this on 2026-12-03: a Duck merged three pull requests over half an hour in a solo Pond and the Room
showed only "Cleo is working". The quiet rule, lines written only at a turn's end, and Duckling edits not counting had
together hidden everything. One card per piece of work was chosen over a line per Milestone so the Room stays short,
and the card stays put because the feed only appends (no line moves).

## Amendment (2026-12-05): the migrations back-fill

"No back-fill" no longer holds. On 2026-12-05 the owner approved the migrations that fold a Pond's earlier Duck updates,
Duck posts and step traces into work cards (`duck-updates-to-cards`, `duck-posts-to-cards`, `traces-to-cards`). They run
once per Host Mac at boot, each under its own `host_migrations` key with a backup first, and never again once recorded.
The back-fill and the live path are one rule (WorkUnits): the same posts give the same cards whether they arrive live or
are folded later, and a test holds that.
