# Phase-2 survey brief (shared by all survey agents)

Repo: /Users/sibhi-zstch1643/conductor/workspaces/squeak/chisinau (git worktree at origin/master db5f042a). READ ONLY: do not edit
any tracked file, do not run builds, do not run `squeak start`, do not touch ~/conductor/repos/squeak, never read ~/squeak-sealed
or any Conductor app internals. You may run grep/rg, wc, sed -n, git log/blame, and `npx vitest run <file>` is NOT needed.

Context: `docs/specs/PLAN.md` "Phase 2: Foundations" (lines ~157-318) lists slices as
`id what. Main files. Size. after: ids. flag. migration. mock.` Sizes: S < half a day, M ~half a day, L up to one day for ONE
Sonnet agent. Mac Swift: `macos/Sources/SqueakMac/` (views), `macos/Sources/SqueakMacCore/` (Core). Relay:
`cloud/catalyst-relay/functions/squeak_relay/`. `decide` is `src/shared/pond-policy.ts`. Phase 1 (lines ~60-155 of PLAN.md:
22.x Start a Duck/ChatStarter, 12.x slash list, 14/15 cursors+images, 23.x UI polish incl. SessionDetailView Duckling rows,
07.8 Duck limits in agent-tools.ts) is being built RIGHT NOW in other branches and will change some of the same files.

For EACH slice in your scope, report (be terse, facts with file:line):
1. Pointers: do the named files/functions/symbols exist? Give the real path and line(s) of each symbol the slice names
   (functions to replace, call sites to switch, tests to flip). Correct any wrong path or name.
2. Counts: verify any count the slice or spec claims ("59 role checks", "~91 raw checks in 27 files", "13 blocks", "about 177")
   with the grep you used, and the real number.
3. Size: is it realistic for one Sonnet agent at the stated size? If too big (> ~1 day, or > ~8 files of real change, or
   mixes daemon + Mac + relay), propose a split into sub-slices (e.g. 01.7a/01.7b) with files and after: edges for each.
4. Hidden dependencies: on phase-1 slices (22.x, 12.x, 23.x, 07.8, 14.x, 15.x) or on other phase-2 slices not listed in after:.
   Also file overlap with other phase-2 slices (who else edits the same file).
5. Behaviour-neutral? Could it land on master before the phase-1 release without changing anything users see (pure
   additions, refactors under tests)? yes/no + why.
6. First failing test: the concrete test file (existing or new, beside the code) and the one assertion to write first.
7. Risks: one or two lines.

Read the spec file(s) for your scope in `docs/specs/` and the relevant `docs/architecture/*.md` map first; ADRs in `docs/adr/`.
Write your report to the output file named in your prompt (markdown, one `## <id>` section per slice, plus a final
`## Cross-cutting` section with file-overlap table and proposed order). Keep it under ~400 lines. Return a 10-line summary.
