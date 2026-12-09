# What a test must be to stay

A test drives a public interface and would catch a regression the owner would see, data loss, a phone-channel byte
change (Swift and Node fixtures) or a live-machine touch. One regression test per real incident, named for it. Don't write:
- source-grep tests (reading a .ts/.swift file for a string). A real architecture rule gets one case in
  `src/test-support/structural-rules.test.ts` or `StructuralChecksTests.swift`;
- the same behaviour at a second layer: test it once, at the highest layer;
- tests of constants, copy, labels, colours or snapshots that restate the code, unless the string is a contract;
- asserts on mock calls instead of outcomes;
- wall-clock perf budgets in the normal run. Benchmarks are on demand (`SQUEAK_BENCH`, `*.bench.ts`);
- tests for retired features. Delete them with the feature.

(2026-12-09 test diet: about 45% of files went, under these rules.)

# Tests never touch the live machine

On 2026-12-02 a builder's tests ran against the owner's real files: a Cliq route rewrote the real `.env` keys and a
probe ran `pmset -a powermode 1`. The rule since: **a test changes only temp dirs and in-process fakes.** The guard
below makes breaking it a loud failure, not a surprise on the owner's Mac.

## The vitest guard

`vitest.config.ts` lists `src/test-support/vitest-setup.ts` in `setupFiles`; it runs before every test file
(`src/test-support/safety-guard.ts`). It:

- forces `HOME`, `USERPROFILE`, `SQUEAK_SUPPORT_DIR`, `SQUEAK_ENV_PATH`, `SQUEAK_DB_PATH`, `CLAUDE_CONFIG_DIR`,
  `CODEX_HOME` and the `XDG_*` dirs into a fresh per-worker temp home (removed at exit), makes `os.homedir()` and
  `os.userInfo().homedir` return it, and writes a `.gitconfig` there (identity, `main`) so real git works;
- throws on any WRITE (fs and fs/promises, sync and async: writeFile, appendFile, mkdir, rename, copyFile, cp, rm, rmdir,
  unlink, createWriteStream, open with write flags, and better-sqlite3 opens) under the real home's
  `Library/Application Support/squeak`, `Library/Application Support/Squeak Mac`, `.claude`, `.codex`,
  `Library/LaunchAgents`. Reads are allowed;
- throws on a connection (fetch, http/https, net) to loopback ports 8477 or 8479 unless the test itself is listening
  on that port;
- throws when node:child_process (spawn, spawnSync, exec, execSync, execFile, execFileSync) is asked for `pmset`,
  `launchctl`, `caffeinate`, `osascript`, `sudo`, `networksetup`, `systemsetup` or `defaults write`, directly or
  through `sh -c`. A test that `vi.mock("node:child_process")` replaces the module, so the guard never sees its calls;
- remembers every refusal, so a test that catches the error still fails its file at the end.

`src/test-support/safety-guard.test.ts` tests the guard; `test-safety-scan.test.ts` fails when a test file runs one of
those binaries unmocked or names the real support folder (allow-list with reasons inside).

## Writing a test that needs a machine effect

Inject, never run. Every machine-changing module takes its runner: `PowerMode({ system })`, `LidSleepGuard({ run })`,
`LidActions({ run })`, `Caffeinator(spawnImpl)`, `HotspotFailover({ system })`, `MacControls(system)`,
`ensureBackstop({ launchctl })`, `readPower(run)`. For the whole daemon, `new SqueakApp(config, inertMachine())`
(`src/squeak/machine.ts`): every Mac effect does nothing; override one field to assert it was called
(`machine.power = { read, ruleInstalled, set: vi.fn() }`). Production calls `new SqueakApp(config)` and gets the real
ones. Config and `.env` writes go to a `fs.mkdtempSync(path.join(os.tmpdir(), ...))` dir passed in; the temp HOME is
the safety net, not the plan.

## Deterministic under load

- No real sleeps or raised timeouts: use fake timers or an injected clock/sleep, and await the event (`host.on("event")`,
  a deferred you resolve) instead of polling. A test that passes alone and fails when the machine is busy is a bug.
- `WorkspaceManager({ gitUser })` in server tests: without it every settings read spawns a sync `git config` that blocks
  the loop the server and client share. Fetch with `connection: "close"` when the test shells out to git between calls.

## Opting out (do not)

`allowRealMachine("reason of at least a sentence")` from `src/test-support/real-machine.ts` switches the guard off for
that file and restores the real HOME and env. Nothing in the repo uses it. If a test seems to need it, stop and ask the
owner: it is almost certainly a missing injection point.

## Swift (macos/Tests)

Tests use `TestSandbox.makeTempDirectory()` and `TestSandbox.makeDefaults()` (a `UserDefaults` suite with a unique
name). `TestSafetyScanTests` fails when any test file uses `UserDefaults.standard`, `NSHomeDirectory()`,
`homeDirectoryForCurrentUser`, `URL.homeDirectory`, `expandingTildeInPath`, `NSUserName()`, `$HOME` or
`applicationSupportDirectory` (2026-12-09: a chat benchmark read the live `native.db` through `~` expansion; it now
runs only on a copy named by `SQUEAK_BENCH_DB`). There is no runtime guard for Swift: the scan is the guard.
