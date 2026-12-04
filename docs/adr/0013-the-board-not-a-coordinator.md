# The Board, not a coordinator

A Pond has one **Board**: structured data with one row per Duck saying what it is on (its goal), where it works (its
scope: Stream and paths) and whether it is working, blocked or idle. Squeak writes the facts it already knows (branch,
files touched, turn state); the Duck states its goal and intended paths with one tool when it takes work. The decider
routes each new Task by reading the Board (scope overlap first, text similarity second), and a big Task may be split
once, by a one-shot planner, into sub-Tasks that route the same way. There is still no coordinator agent: nothing
wakes on chatter, nothing holds who-does-what in a context window, nobody talks to a middleman.

The owner asked on 2026-12-04 for a shared place where every Duck says what and where it works, so work finds the right
Duck or a new one. Of the patterns weighed (supervisor, hierarchical teams, swarm hand-offs, pipeline,
orchestrator-worker, market claims, blackboard), the blackboard fits: Ducks are long-lived, few, and work beside a
person in the Room. Classic blackboards keep the control piece separate from the knowledge sources and need not be a
model; here it is the existing decider. Orchestrator-worker is kept only for the one-shot split of a big Task.

Reaffirms ADR 0001 (no coordinator agent in a Pond) and amends it: the decider reads the Board, not words alone.
