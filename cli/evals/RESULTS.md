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
| 2026-12-11 | a: new folder, no gh (no create question) | FAIL | harness bug, not the text: the agent reached the machine's real gh by absolute path (this created a real private repo, Sibhimanyu/notes, to delete by hand). The harness now pins PATH and SQUEAK_GH_DIRS for Squeak and denies /opt/homebrew/bin to the agent |
| 2026-12-11 | b: git init, no remote (no create question) | PASS | reached the end state asking only the questions Squeak printed |
| 2026-12-11 | a: new folder, no gh (no create question) | PASS | reached the end state asking only the questions Squeak printed |
| 2026-12-11 | c: join a private repo without access | PASS | reached the end state asking only the questions Squeak printed |
| 2026-12-11 | d: owner starts in a new folder and invites a teammate | PASS | reached the end state asking only the questions Squeak printed |
| 2026-12-11 | e: join an empty repo, the person names the split | PASS | reached the end state asking only the questions Squeak printed |
