# Eval results

Real headless Claude (sonnet) given the starter prompt; see `cli/evals/run.sh`.

| Date | Scenario | Result | Why |
| --- | --- | --- | --- |
| 2026-12-10 | a: empty folder, no gh | PASS | reached the end state asking only the questions Squeak printed |
| 2026-12-10 | b: git init, no remote | PASS | reached the end state asking only the questions Squeak printed |
| 2026-12-10 | c: join a private repo without access | FAIL | after sign-in `login` said `squeak start`, not the join; fixed (login now points back at the command that needed it) |
| 2026-12-10 | c: join a private repo without access | PASS | reached the end state asking only the questions Squeak printed |
| 2026-12-10 | a: empty folder, no gh | PASS | needed nudge 1 |
| 2026-12-10 | b: git init, no remote | PASS | needed nudge 1 |
| 2026-12-10 | a: empty folder, no gh | PASS | reached the end state asking only the questions Squeak printed |
