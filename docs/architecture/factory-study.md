# Lessons from Factory (2026-11-30)

Factory (factory.com; docs.factory.com; `Factory-AI/factory` all rights reserved, no open licence) was read for ideas
only; nothing copied. factory.com itself was not reachable here; the docs were.

Factory in one line: one agent ("Droid") behind CLI, desktop, web, Slack and Linear; an orchestrator session delegates
to subagents on managed cloud machines or your own (outbound relay); workstreams with a shared folder; missions with
milestones; automations triggered by schedule, Slack, GitHub or webhook; work returns as pull requests.

## Ideas adopted (owner, 2026-11-30)

1. A Task folder: plans, notes, findings and deliverables any Duck on the Task reads and writes, shown on the Task card.
   → specs 19, 25.
2. Needs you rows open straight into the Duck's chat with the question pinned. → spec 27.
3. Placement by load: the decider picks the ready Mac with the fewest working Ducks under a per-Mac cap (default 3);
   offline Macs are skipped, never woken. → spec 26.
4. Duck roles as plain files in the Pond (name, short description, model and effort, allowed tool categories);
   Pond files override personal ones; start a Duck "as Reviewer". → specs 22, 26; ADR 0006.
5. Ducklings never exceed their Duck: same or lower permissions, they cannot ask a person (questions surface through
   the Duck) and cannot start Ducklings. → spec 21.
6. Model fallback: a pinned model that is unavailable falls back to a named second model instead of failing; light
   steps use a small model. → decider, model writer (spec 05).
7. A Task that fails N times (default 3) becomes "needs you"; Pause and Resume on a Task. → spec 21.
8. Outside triggers (schedule, webhook, GitHub event) post a Room message that the decider judges like any other.
   → later spec; ADR 0009 holds.
9. A "can Ducks check their work here?" hint on the Pond Dashboard (tests, lint, run script found). → Dashboard.
10. Project instruction files: nested ones load when a Duck works in that folder; a size cap; the person's request
    outranks standing rules. → spec 10.

## Kept differences

No orchestrator (ADR 0001); agents on people's Macs; sealed content; three roles plus policy; the Room as the record,
not pull requests. Not taken: cloud machines, sandboxes, mission control agents, unattended runs bypassing approvals,
org telemetry, per-seat packaging.
