# Lessons from yc-software/qm (2026-11-30)

qm ("Multiplayer agent harness for teams", MIT) was read for ideas only; nothing is copied, adopted ideas are
reimplemented in Squeak's own words and code.

qm in one line: a hosted Node core on Postgres is the single authority (items, run queue, approvals as tables;
LISTEN/NOTIFY to SSE); agents run centrally with per-scope cloud sandboxes for execution; desktop and iPhone are thin
clients; no offline model.

## Ideas adopted (owner, 2026-11-30)

1. One pure mid-turn routing function (`src/wake/route-incoming.ts` in qm): a message to a busy agent steers, queues,
   aborts or drops, by who sent it and who started the turn; queued messages can be withdrawn, edited or promoted.
   → spec 21.
2. Authorship as a field on every chat item, not text. → specs 21, 26.
3. The approver is the account whose credentials the step uses ("audience narrows authority"). → ADR 0006, spec 26.
4. Per-person read position plus a "notified" marker so a mention notifies once across devices. → spec 19.
5. Stop targets one run; Ducklings and pending Tasks have stated stop rules. → specs 08, 21.
6. An idempotency key on every Room action and command, so retries across sleeping Macs are no-ops. → specs 13, 21.
7. An audit line in the Room for each access grant. → spec 13.
8. A cap on consecutive Duck-to-Duck wakes (qm: 8). → ADR 0009.
9. A Task has one claimant at a time; a lost claim (Mac asleep) returns it to the queue. → spec 26.

## Kept differences

Agents on people's Macs; sealed content (no server-side search or screening); no coordinator (ADR 0001); Main
read-only with code doing the git work (ADR 0003, stronger than qm's prompt rules); three roles plus two policy
settings. Not taken: Postgres as truth, server-side decision providers, swarms and agent spawning, cloud sandboxes,
prompt-text incident fixes, principal links and capability tokens.
