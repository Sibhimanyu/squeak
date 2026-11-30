# Lessons from HumanLayer (2026-11-30)

HumanLayer (humanlayer.dev; `humanlayer/humanlayer` Apache-2.0; `12-factor-agents` content CC BY-SA 4.0; some repos
unlicensed) was read for ideas only; nothing copied, adopted ideas are reimplemented in Squeak's words and code.

HumanLayer in one line: a multiplayer coding-agent IDE plus cloud; a daemon per host runs Claude Code, Codex and others;
Postgres and Electric sync; a Task groups sessions and artifacts (research, plan, design) with git worktrees; workflow
phases with human checkpoints; comment-driven review of artifacts; Slack out only.

## Ideas adopted (owner, 2026-11-30)

1. Comments on artifacts feed the agent, with an "N of M resolved" counter. → specs 25 (Pad pins), 19.
2. Optional plan-first Tasks: the Duck posts a short plan, works after a person approves; small Tasks run straight.
   → decider, spec 21.
3. Compaction as a habit: before a Duck's session rolls over or hands off, it writes decisions into the Task thread or
   Memory; a context meter on the Duck. → specs 21, 26, 10.
4. Typed asks with urgency (yes/no, options, free text; urgent or not) that survive a sleeping Mac; Needs you sorts by
   urgency. → specs 13, 27, E.
5. Personal notification rules by event and owner (only my Tasks, only finished, mentions). → specs 19, 27.
6. A shared Stream setup file plus a per-Mac local override (branch naming, files to copy, setup commands). → specs 11, 26.
7. A Task card lists its artifacts (plan, research, Pads) beside its Ducks. → specs 19, 25.

## Kept differences

Agents on people's Macs; sealed content; Room and named Ducks (people-first, not workflow-first); no coordinator; Main
read-only; phases never mandatory. Not taken: cloud workers and Postgres sync, Electron, mandatory phase ceremony,
unattended runs with prompts bypassed, Slack as a channel, per-seat pricing.
