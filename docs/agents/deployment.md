# Deployment

Everything on the Mac runs from the **main checkout** (`~/conductor/repos/squeak`):
the daemon (`com.squeak.daemon`, `dist/squeak/cli.js`). Squeak for Mac is a
separate, self-contained native app (`/Applications/Squeak.app`) that is _not_
run from the checkout: it is built and released from `macos/`
(`macos/scripts/release.sh <version>`: tests, DMG, Sparkle appcast; it prints
the publish steps and never runs them) and updates itself through Sparkle.
Conductor workspaces are **git worktrees** on their own branches, so your edits
are isolated from the live processes. Nothing you do reaches them until it is
shipped:

```bash
./scripts/ship.sh
```

It runs CI, merges your branch into the live branch, builds beside the live
`dist` rather than over it, smoke-tests that the build imports, swaps it in,
then restarts the daemon. It does not touch the Mac app. If Squeak does not answer on `127.0.0.1:8477` it restores
the previous `dist` and leaves the bad build at `dist.failed`. The iPhone app
ships separately with `ios/scripts/release.sh`.

**Squeak.app also owns the daemon for installs without a checkout** (`macos/scripts/embed-daemon.sh`
bundles it; `DaemonManager` installs it to `~/Library/Application Support/squeak/daemon/<version>`, switches
`current`, health-checks and rolls back). A launch agent whose plist runs a git checkout (this dev loop) is
detected and left alone: the app never replaces or restarts it. `ship.sh` remains the way to update it.

**The native session host is its own launch agent** (`com.squeak.host`, `squeakd host`, KeepAlive always, written and
loaded by `install-squeak-agents.sh` beside the daemon). `ship.sh` restarts it only when `src/native/` changed in what
it ships _and_ `GET /native/sessions` shows no chat working or waiting (host down counts as safe); otherwise it prints
"host not restarted: N chats running; rerun with --restart-host when they finish". `--restart-host` forces it. After a
restart the host must answer within 10 s or `ship.sh` warns loudly; it never rolls the daemon back for it.

Rules:

- **Never** run `npm run build` against the live checkout. It does `rm -rf dist`,
  and a failed compile would leave Squeak with no code to restart into.
- Only ship when the user asks. Editing and testing freely in the worktree is
  fine and expected; putting code live is their call.
- Commit before shipping — `ship.sh` refuses a dirty worktree.
- **A Mac release is one command, run by the `mac-release` agent (Haiku, `.claude/agents/mac-release.md`), never by hand
  or by a bigger model:** `macos/scripts/release-mac.sh <version>` (`--dry-run` builds and publishes nothing). It builds
  `origin/master` in its own warm checkout (`~/.squeak-release`), so other chats' uncommitted edits cannot ride along
  and a release does not wait for a clean tree; the version needs a `## <version>` section in `macos/CHANGELOG.md`
  _on master_. It makes the GitHub release with the DMG as its asset (`gh release upload --clobber`; the appcast enclosure is
  `https://github.com/Sibhimanyu/squeak/releases/download/v<version>/Squeak-<version>.dmg`, which Sparkle follows through
  its redirect to the asset host), publishes only the appcast and delta patches to sibhimanyu.github.io through the Git
  Data API (`publish-pages.sh`: no clone of that 1.6 GB repo, the commit may touch only the paths it names, never a DMG:
  three 66 MB DMGs made a ~208 MB deploy that timed out at "syncing_files"; `--prune-dmgs` is a one-time, manual
  cleanup of old Pages DMGs), waits until the live appcast on Pages and the DMG at the release URL both answer
  (`--finish` copes with a release made the old way, DMG on Pages), updates
  `website/release.json` and pushes the version commit. One at a time (`/tmp/squeak-mac-release.lock`). Everything is tested on this Mac, nothing on GitHub (there is no CI workflow): the Mac tests run beside the build (`--scratch-path .build/tests`, kept warm) and nothing is published unless they are green; `ship.sh` runs `npm run ci` for the daemon. Each step prints its elapsed seconds, and release.sh prints `[release.sh Ns]` per phase. The five delta patches are made in parallel (one Sparkle run per baseline). The uplink is
  the floor (~1 MB/s: a 50 MB DMG is ~1.5 min), so the DMG is uploaded once. The iPhone app has its own
  `ios/scripts/release.sh`; the daemon ships with `scripts/ship.sh`.

- **Conductor is an add-on the owner adds, off until then** (`addons/conductor/`, `src/addons.ts`; core's `addons.json`
  in the support dir, `{ enabled: { [id]: { enabledAt } } }`, absent = none). Every Mac starts with it off, including
  ones that were linked before: the old `conductor-link.json` is neither read nor deleted. Off: the observer returns
  nothing (conductor.db is not even opened), the replier, new-chat, workspace actions, icons, tabs and relay route
  refuse or answer empty with "Conductor isn't added to Squeak. Add it in Squeak › Settings › Extensions."; terminal,
  Claude, Codex and native chats are unaffected. `GET/POST /control/addons` (token-gated; `[{id, name, blurb,
available, enabled}]` / strict `{id, enabled}`), `/state.addons` (enabled ids). The add-on keeps serving
  `GET/POST /control/conductor/link` (`{linked, available, appInstalled}`; POST `{linked}` is enabling or disabling it)
  and `GET/POST /control/conductor/workspaces` for the current Mac app, and `/state.conductorLinked` /
  `conductorWorkspaces`. Enabling takes effect on the next refresh without a restart, Enabling alone
  shows nothing: the owner ticks Conductor workspaces (`<support dir>/conductor/workspaces.json`, starting empty). The
  observer still returns chats in unpicked workspaces but flagged closed and retired, so their transcripts are not
  rediscovered as anonymous sessions and nothing renders or pushes; the replier refuses them. The add-on's
  `maintenance` hook runs at every start whether or not it is enabled: when
  Conductor's `roundhouse_client_url_override` is Squeak's own loopback address, it puts Conductor back. A distributed
  add-on is one esbuild bundle (`scripts/addons.sh build`, `macos/scripts/embed-daemon.sh` puts `conductor` in the app's
  daemon); core must stay buildable and runnable with `addons/` deleted.
  `notify` finishes mode `conductor` is now `replyable` (the old spelling is still read from files and old phones).

- The relay as one AppSail server, the dual-run with the function, cutover and rollback: `docs/cloud-cutover.md`.
- `native.db` `host_migrations` (name, at) guards one-shot data repairs (`migrationDone`/`recordMigration`, in `src/native/store-schema.ts`, with the `NativeStore` methods of the same names delegating to them). The five one-shots `duck-names-no-digits`, `duck-names-are-masks`, `archived-to-off-duty`, `hide-move-notes` and `ducks-to-pond` were removed in phase 2 after shipping in 2.34.5-2.34.7; the table and helpers stay for the next ones. The `idempotency_keys(key, scope, result, created_at)` table (7-day ledger of command, ask and inbox keys, 21.6b) is additive; its migration first copies `native.db` to `native.db.backup-before-idempotency-keys` (once, recorded under that `host_migrations` key; a failed copy stops the open). The positional `MIGRATIONS` list, `BACKUP_BEFORE` and the guarded helpers live in `src/native/store-schema.ts` (05.3; append the next migration to the end of `MIGRATIONS` there; `store.ts` keeps no DDL but its `db` is private: outside code uses named store methods, tests use `rawDbForTests` from `store-test-support.ts`; `store-schema.test.ts` snapshots the whole resulting schema). The shared helper is `NativeStore.backupBeforeMigration(name)` (public, synchronous `VACUUM INTO`, returns whether the copy exists): a data migration that runs after the open calls it first and does nothing on false (11.2a and 21.8 reuse it). `closed-ducks-keep-names` (08.1c, `keepClosedDuckNames`, run by the `Room` constructor) copies a Closed Duck's `last_name` into `name` (a fresh unique name when another Duck of the Pond wears it), after `native.db.backup-before-closed-ducks-keep-names`; once, then it changes nothing. `duck-streams-implied` (11.2a, `recordImpliedDuckStreams`, run by the `Room` constructor right after it) records the memberships `ducks.workspace_id` and the current chat's non-archived workspace implied as `duck_streams` rows (flag-independent, `INSERT OR IGNORE`), after `native.db.backup-before-duck-streams-implied`; `ducksInStream` no longer reads the column. A failed copy changes nothing and retries next start. `room-post-threads-backfill` (19.1, `backfillPostThreads`, run by the `Room` constructor after those) sets `room_posts.thread_of` of every existing reply to the root of its `reply_to` chain (a reply to a gone post gets that post's id), after `native.db.backup-before-room-post-threads-backfill`; once, then it changes nothing. The additive columns `thread_of`, `edited_at`, `deleted_at` and the table `room_post_reactions(post_id, actor_id, emoji, at)` come from the last `MIGRATIONS` step (guarded, no backup of its own; `BACKUP_BEFORE` indexes count from the end, so they moved by one). A Task's card post has no stored row to derive from: Task threads start empty. `chat-item-author-kinds` (21.8, `backfillAuthorKinds`, run by the `Room` constructor after those) fills the new `author_kind` of existing user messages and queued prompts (no author id: `owner`, an id: `person`), after `native.db.backup-before-chat-item-author-kinds`; once, then it changes nothing. The additive `messages.author_kind` and `queue.author_kind` columns come from the last `MIGRATIONS` step (guarded; `native.db` copied first as `backup-before-chat-item-author`; the `BACKUP_BEFORE` indexes moved again). The additive nullable `room_posts.card` (TEXT, JSON `RoomCard`, 17.1b) is the new last `MIGRATIONS` step (guarded; `native.db` copied first as `backup-before-room-post-card`); old rows stay NULL and read as text. The additive nullable `room_posts.stream_ref` (TEXT, JSON `{streamId, branch, pr?}`: the Stream and pull request of a Duck's Room-level done post, written by `Room.agentPost` through `postStreamRef`) is the new last step (guarded, no backup of its own). `duck-updates-to-cards` (`migrateDuckUpdatesToCards` in `work-units-legacy.ts`, run by `WorkUnits.backfill()` at boot, no longer by the `Room` constructor) turns the old `working`/`done`/`plan`/`needs` posts a Duck or Squeak wrote at room level into settled Task cards, after `native.db.backup-before-duck-updates-to-cards`: one transaction, once. A unit is one chat's lines up to a `done` (a later `done` within 10 minutes joins it; a 6 h gap with no `done` ends a run; a run with no `done` is left). Each unit is a done Task `task:duck-update:<first post id>` (handed to the chat's Duck, `createdAt` first line, `updatedAt` last `done`, `summary` the `done` text). Its posts stay stored, linked in the lazily made `room_post_absorbed(post_id, task_id)` table, and `Room.feedRows` no longer serves them (an agent's `read_room` with `all` still does); `RoomTasks.list` serves these cards whatever their age. Messages, replies, Duck-to-Duck posts, card posts and unanswered `needs` are never touched. `BACKUP_BEFORE` indexes are now -6 (idempotency keys), -5 (memory entries), -3 (chat item author) and -2 (room post card); a test that fakes an older version counts from the end, so it moves when a step is appended.
