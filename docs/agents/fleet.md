# The fleet layer

- **Host wording comes from the add-on.** Core (`src/fleet`, `src/squeak/app.ts`, `src/telegram/telegram-host.ts`, `uninstall.ts`, `src/voice/{favorites,fixtures}.ts`) says "a chat" or "the host app"; a host's name reaches people only through its observer's `rules.label` (on `/state` as `rules`/`source`; `deliveredText` takes it as `hostLabel`, falling back to "the host app"). `src/addons-guard.test.ts` scans for the word and lists every kept compatibility spot with its reason: stored/wire values, `conductorSessionId`/`conductorWorkspaceId` aliases, `conductor_session_id`, `conductor.json`, `CONDUCTOR_*`, `imported_conductor_sessions`.

**Claude Code and Codex started outside Squeak are two add-ons, off for everyone** (`addons/claude-external`, `addons/codex-external`, ids `claude-external` / `codex-external`, distributed, no migration). Core reads Claude transcripts and Codex rollouts in _claimed mode_ only (`observe({ ids })`: the sessions a native or host row names by `agentSessionId`, for `transcriptPath`, `waitingOn`, `looping`); the full scan, Cowork and process liveness (`AddonHandle.liveness`, `addons/external-shared/process-liveness.ts`) are the add-ons'; core never starts it. Their watch folders exist only while enabled (`AddonHost.watchSpecs` checks `isEnabled`; `FleetMonitor.rewatch()` on a toggle). Enabling installs that agent's hooks and ask format, disabling removes only Squeak's entries (`fleet/external-hooks.ts`, also reconciled by each add-on's `maintenance` at every start); `fleet-notify.sh` does nothing unless `<support>/hooks/enabled` exists; `/hook` answers 200 and drops events while neither is on; `/control/hooks*` answer 404. A reply to an external session refuses with `EXTERNAL_NOT_ENABLED`. The terminal replier itself has not moved into the add-on yet.

`src/fleet/` watches Squeak's own chats. With the external add-ons enabled it
also reads every Claude Code and Codex session on the machine from their
transcripts, and ranks them by what is blocked on the human.

- **HookIngress control routes are route tables (spec 04, 04.5 and 04.6).** Every `/control/*` route except the add-on
  routes lives in `src/fleet/control/<area>.ts` (remote, cloud, chats, flags, power, hooks, machine, usage, settings, voice,
  channels, session, session-detail), registered on the shared `Router` through `control/http-adapter.ts` (`ControlRoutes`),
  built in order by `control/tables.ts`. Each file declares its own narrow dependency type (`RemoteDeps`, `VoiceDeps`, ...)
  for what the daemon must supply; `tables.ts` unions them into `ControlDeps` and `HookIngressServer.setControl` takes that
  plus the add-on routes (`IngressDeps`). The 280-line `IngressControl` interface is gone: add a callback to the file that owns
  the route, never to a shared interface. The ladder in `hook-ingress.ts` keeps `/state`, `/hook`, the token gate (403
  `forbidden`, not the router's 401, before any table) and "503 control unavailable", then asks the tables before the add-on
  routes (`beforeAddons`), the add-on routes (dynamic `:params` and methods, so they stay a loop), then the tables after
  them (`afterAddons`, which an add-on route may shadow, as before), else 404. The adapter writes the ladder's bytes; each
  handler keeps its own 405/503 precedence and fixed sentences; a `:param` registers its exact shape (a session id is 1 to 120
  of `[A-Za-z0-9_:-]`) and a path that does not fit is the ladder's 404. A handler that throws at once is 500
  `internal error`, never a crash. `control/route-characterisation.test.ts` pins the bytes of every route (keep it green and
  unedited when moving or changing one) and `control/ingress-route-coverage.test.ts` lists every table route and every
  ladder branch with its reason, failing on an unlisted one. `/state` (ETag, `?wait=`, 750 ms cache) is untouched.
- **JSON stores write through `src/utils/json-file.ts`.** `writeJsonAtomic(file, value, {mode, space?, newline?})`
  (temp beside the file, rename, temp removed on failure) and `readJson(file, schema)` (null for missing, unreadable,
  bad JSON or schema mismatch). The caller keeps its own `mkdir`, its default on null and its exact byte format.
  Backup writers (`hook-install.ts`, `ask-format.ts`) stay separate. `native/`, `cloud/`, `squeak/`, `remote/` and
  `addon-host.ts` use it too (scan: `src/utils/atomic-write-scan.test.ts`).
- **Refreshes are event-driven; the poll is only the safety net.** The monitor
  watches `conductor.db` / `-wal` and the Claude/Codex transcript folders
  (`change-watcher.ts`: `fs.watch`, stat-poll fallback), coalesces a burst to
  one refresh 250 ms after the first event and never more than one per 600 ms
  (a working agent writes constantly). A Stop hook for a chat Conductor still
  calls working schedules re-reads at 0.5/1.5/4 s, since Conductor flips its
  status a moment after the turn-end row. `RemoteBridge` publishes on a change
  in what the phone shows, not on timestamps alone. A refresh costs ~440 ms,
  ~300 of it the Conductor query, so that is the floor on latency.
- **Observers are independent and must stay that way.** Each one answers "what
  does my source say" and nothing else; `merge.ts` is the only place that
  reconciles them. That is what keeps them testable against fixture files.
- **A transcript cannot say a session is Conductor's.** `sdk-*` entrypoints
  (Claude) and `*sdk*` originators (Codex) are any harness — Superset, gstack
  and `codex exec` runs appear on a real machine beside Conductor's. They are
  origin `sdk` ("headless"); only `mergeObservations` joining a Conductor row
  makes a session `conductor`. Codex's interactive CLI writes
  `originator: "codex-tui"`, and the Codex desktop app `codex_work_desktop`
  with `source: "vscode"`, so originator is checked before source.
- **Claude Desktop has two surfaces.** The Code tab writes ordinary
  transcripts to `~/.claude/projects` (`entrypoint: "claude-desktop"`,
  origin `desktop`). Cowork (`entrypoint: "local-agent"`) runs Claude Code
  with a config folder per session under `Application Support/Claude/
local-agent-mode-sessions/<account>/<org>/local_<id>/`, so its transcripts
  and hooks never touch `~/.claude` — `addons/claude-external/cowork.ts` (loaded only with that add-on on) finds them, takes
  the title and `isArchived` from the sibling `local_<id>.json` (~300KB,
  parsed only when a transcript is recent), and follows `cliSessionId` since
  one session can hold several transcripts. No hooks means Cowork can never
  report being blocked on an approval.
- **Sessions join on the agent's own session id.** Conductor stores it in
  `sessions.claude_session_id` for both agents, despite the column name.
- **Transcripts cannot record an approval prompt.** Blocked states only ever
  come from hooks. Anything that infers "awaiting approval" from a file is
  wrong.
- **Use `PermissionRequest`, not `Notification`, to detect blocked-on-approval.**
  Both measured with a temporary settings file against a real SDK-mode run:
  `Notification` never fires there, because the prompt goes to the host app
  rather than to a terminal user — but `PermissionRequest` does. So Conductor
  sessions _can_ report that they are waiting on an approval, which an earlier
  version of this file wrongly said was impossible. `Notification` is still
  installed, because it also covers idle-waiting-for-input on terminal agents.
  Do not try to infer approval from a "PreToolUse then silence" timer — a slow
  test run looks identical. Note that a third of Conductor sessions run
  `bypassPermissions` and never block on approval at all.
- Hooks _do_ fire in SDK-spawned sessions: 32 of 34 `sdk-ts` transcripts on
  this machine ran a Stop hook.
- **Hooks must never block.** The installed script backgrounds its request,
  caps curl at 2s, and exits 0 unconditionally. These run inside other people's
  agents; a Squeak problem must never become their problem. There is a
  regression test that runs the real script against a dead port.
- **`~/.claude/settings.json` is shared.** On a typical machine it already
  carries entries from other tools. Install merges, uninstall removes only
  entries naming `fleet-notify.sh`, and both back the file up first.
- **Callback data caps at 64 bytes.** Session keys do not fit, so
  `FleetStore.handleFor` allocates short integer aliases. Never put a raw
  session key in `callback_data`.
- **The needs-you and rollup rule lives in `src/shared/chat-status.ts`** (`classify`, `rollup`, `transition`,
  `isBusyStatus`, `isWaitingStatus`). `src/native/` and `flotilla/directory` read those two predicates; never declare a status set of your own. `fleet/needs-you.ts` and `fleet/status-rollup.ts` re-export it with the old 5-reason union:
  `plan` never reaches the phone wire until 01.3b/01.6a.
- **`/state.notices`** (01.5a): `[{ id, sessionKey, kind, since?, at }]`, newest first, last 50 and at most 10 min old, from `NoticeLog` (`notice-log.ts`, fed by `FleetMonitor.refresh`; in memory, the first refresh after start is a silent baseline). One per needs-you transition or reason change, through `transition`, plus a `finished` kind when a turn ends (same conditions as the Mac's old `NotificationPolicy.detect`: Squeak or Conductor chats only, helpers done, not a question or failure, not the focused chat), for the Mac's banners only: Telegram and Cliq still push approvals, questions and plans (`PUSH_KINDS`). No settings gate them (Telegram's and Cliq's gate only their own pushes). Nothing consumes them yet: the Mac switches to them in 01.8, in the same release.
- **`chatStatus` is additive on every Mac-side shape** (01.4): `/state` rows (`{ working, busy, needsYou?, recent }`, from `chatStatusWire(classify(...))` in `state-providers.ts`, stalled included), `/state.pondStatus`, Ducks (`DuckView.chatStatus`, a one-chat rollup), and `/native/directory` Ponds and Streams (`{ activity, working, needsYou }` from `rollup`, fed by `DirSession.chat`). The phone builders pick fields by name and send none of it; keep it that way. Note `pondStatus` (via `rollupStatus`, shared with the phone) does not pass `stalled`, rows do. Room threads carry it too (`RoomThread.chatStatus` from the one `classifyChat` in `threadOf`; `state` is derived from that); the Mac's `RoomDucks.duck(_:)` reads it, nil from an older daemon draws idle.
- **The Room reads `classify` (01.2c):** `threadState`, `activityOf` and `duckView` in `src/native/room.ts` have no status sets of their own. A Duck's `needsYouReason` is the shared reason, so an `awaiting_plan` Duck says `plan` (not `question`); an unseen failure reads `failed` only within 24 h, older reads idle. `stalled` is not passed in the Room yet (it has no event clock there). The Mac only compares the reason with `failed`.
- **An access request is an Owner-only Needs-you ask (13.2c):** `classifyAccessRequest` (`chat-status.ts`) gives an open Member request the reason `access` (never reaches `fleet/needs-you.ts`'s old union), so `rollup` counts it and `transition` raises one notice (gated by the `question` switch). `Room.accessAsks(projectId)` (fed by `RoomOptions.accessRequests`, wired in `native/main.ts` to `FlotillaService.ownerRequests`, empty on a Member's Mac) returns items in a Duck question's shape (`ask` with options Allow once, Decline, Open, `requestId` = the request key); `Room.page` carries them as `accessAsks` and `duckCounts.needsYou` includes them. They are never Room posts. Answering is still `answerRequest`; the Mac and web drawing them is 13.7.
- **A Task's updates are replies on its card (19.2, flag `roomPostThreads`):** the Task's thread id is its card post (`RoomTask.messageId`). `post_to_room` (`agent-tools.ts`) of a Duck holding a working Task (`workingTaskOf`) sends `needs`, `done` and `handoff` posts as `threadOf` (`NewRoomPost.threadOf`, host-set; `Room.post` stores `replyTo` and `threadOf` = the card) and `feedRows` drops a Duck's thread post from the main Room; `message` posts stay main-Room lines, and a hand-off that makes a Task is a `message`. Its `working` post is not posted: `Room.react` adds 👀 (actor: the Duck id) on the card, and `reconcileJob` adds ✅ when the Task turns done; `Room.wake` adds 👀 on the post that @mentions a Duck, and a pick-up (`handTo`, `startFor`) adds it on the Task's card. `RoomTasks.item` adds `replyCount` and `lastReply {at, by, text}` (absent with no replies; `store.threadReplyStats`), and the Members' `rtasks` document `replyCount` and `lastReply {at, by}` (optional, additive; Swift ignores the keys, no fixture change). **19.12:** `RoomTasks.item` also adds `documents` (`native/room-task-documents.ts`, `store.roomDocumentPostsBySession`): the `plan` cards and the Pads (canvas cards on `done` lines) the owner Duck's chat posted since the Task began, newest first, titles only; Members' `rtasks` carry the same list. Research notes and Changes have no sync source yet (Changes need an async git read), so they are not listed. A thread post re-emits the Task's `job` event. Off: every post is a main-Room line as before. **17.4 (no flag):** a Duck's `post_to_room` kind `working` with no held Task posts nothing and answers that progress belongs in `set_progress`; opening, joining or leaving a Stream (`open_stream`, `leave_stream`) posts no Room line (Streams show in the sidebar, progress on the Duck); the old `createdLine`/`joinedLine`/`leftLine` are gone. Task-state lines, `startedLine`, waiting and finish lines stay.
- **The Members' `rtasks` extras (19.18, daemon/wire part):** `RoomTaskDoc` also carries, all optional and additive (`v` stays 1, absent when unset, written by `taskDocOf` from the feed item and read by `readRoomTaskDoc`, each wrong field dropping only itself): `paused {at}`, `failures` (positive int), `needsYou {reason, at}` (reason up to 300), `files [{name, bytes, by}]` (30 entries, names up to 60), `plan {state}` (never the chat's `priorMode`) and `planMode {first, by, reason}`. Writer and reader keep the same key order because `room-sync.ts` republishes a Task doc when `JSON.stringify` of it differs from the cloud's read-back. Webapp, Mac and iPhone do not draw them yet.
- **The Task folder (19.16, flag `taskFolder`, on by default; `SQUEAK_TASK_FOLDER=off` turns it off):** `native/room-task-folder.ts` (`TaskFolders(supportDir)`, built in `main.ts`/`server.ts` and held by `RoomTasks.folders`) keeps each Task's small text files under `<support dir>/task-folders/<task id with : as _>/` with a private `.index.json` (name to author name and key). Caps: `TASK_FOLDER_CAPS` (30 files, 32 KiB a file, 256 KiB a Task, names up to 60 characters of `[A-Za-z0-9 _.-]`, no `..`, no leading dot). Writes are atomic (temp file, rename; 0600 files, 0700 dirs), a symlink folder or file is refused and never read (`O_NOFOLLOW`). The same Duck (id, else chat id) replaces its own file of a name; another Duck's file is never overwritten: the new one takes `-2`, `-3` (names compare ignoring case). Text that `redactSecrets` would change, NUL or non-UTF-8 is refused. Duck tools `task_files`, `task_file_read`, `task_file_add` (`agent-tools.ts` `taskFolderTool`, listed in `tools/list` only with the flag on, answered as "Unknown tool" when off; the Duck must hold a working Task, as with `remember`); a read comes back wrapped as `<task-file>` data after a precedence line (a person's request wins), the body's closing tag escaped. `RoomTasks.item` adds `files: [{name, bytes, by}]` (flag on, absent with none) and `briefingOf` adds one bullet about the folder. The Members' `rtasks` document does not carry `files` yet (the shared reader is untouched; 19.18 adds it with the card's Files). Sweep (19.16b): `TaskFolders.sweep(lookup, now)` (flag on only) removes `task_<uuid>` folders of Tasks done/dropped over 30 days ago by `updatedAt` (no new field), and of Tasks that no longer exist when the folder's mtime is over 30 days; open Tasks keep theirs; symlinks and other names are skipped (lstat, never followed). `startTaskFolderSweep` runs it at daemon start in `main.ts`, then daily on an unref'd timer, errors logged at debug.
- **A mention reaches the Duck's chat with a `fromRoom` link (16.1b):** `Room.wake` hands `deliver` `fromRoom: {postId}` (the Room post that woke the Duck); `host.send` puts it on the turn's `turn.started` (`fromRoom?: {postId}`, `shared/timeline-event.ts`, additive, read by `readTimelineEvent`) or, when steered into a running turn, on the steer step's `detail.fromRoom`. A mention that waits in the queue keeps its link in `SessionHost.queuedFromRoom` (in memory, no column; lost on restart, the message is not). Swift decoders ignore the key (no fixture change). The reply still goes to the Room (`room-finish.ts`); delivery stays `steer` until 21.11. A mention that reads like work is a Task hand-off (`room-tasks.ts`) and does not carry the link yet.
- **Task card Milestones (29.1):** `RoomTasks.item` serves `milestoneCard {points, details?}` (from `RoomTask.milestones` and `nextStep`, which `RoomTrace` sets through `tasks.setNextStep`). `taskMilestoneCard` in `room-milestones.ts` uses the Room card's `cardOf`: newest last, at most 4 points, "Next: ..." last only while the Task works, older ones in `details`. It rides the `rtasks` document too (`readTaskMilestoneCard`). The Mac Task card (`RoomTask.milestonePoints/milestoneDetails`) and the web Tasks list (`views/task-milestones.tsx`) only draw it. Shared fixture `src/shared/fixtures/task-milestones.json`, copied byte for byte to `macos/Tests/SqueakMacCoreTests/Fixtures/room-cards/` (a vitest check keeps them equal).
- **Milestones gather on one Room card (spec 29, ADR 0011; replaces the per-turn "changed X for Y" line of 16.2a/b):** `RoomTrace` (`room-trace.ts`, wired in `main.ts`; pure parts in `room-milestones.ts`) watches the host's events, not turn ends. A Milestone is a plan step done (the progress strip, `squeak/progress`, step id `progress`: steps before `current` are done, the last one when its turn ends finished or `percent` is 100), a pull request merged (`gh pr merge`, not `--auto`), a push to the project's default branch, or a release (`git tag`/push of a version tag, `gh release create`). Commands come from the `message` events (Claude Bash `tool_use` then a `tool_result` that is not an error; Codex `item/commandExecution` that did not fail), Ducklings' rows included (`parent_tool_use_id`): the Duck's session owns them, the Room never names a Duckling. One card per piece of work: one plan (`samePlan`: a shared first step or half the steps; a different plan is a new card), else one person's requests within 30 minutes (`TRACE_COALESCE_MS`); in memory, a restart starts a new card. Id `fb:trace:<session>:<turn>` (`:2` for a second card in one turn), `noWake`, `at` = the first Milestone; later Milestones, status and Next rewrite it in place (`updateRoomPostLine` + `post-updated`, the feed never moves it). Card: headline = the request's first line, status In progress / Needs you (an open request) / Blocked (turn error or stopped) / Done (plan finished, or no plan and the turn finished), points = newest Milestones (4 at most in all; the open step's "Next: ..." takes one place; older ones fold into Details). A model words each Milestone through `RoomTraceOptions.writers` (RoomVoice-checked, `usableLine`), else the fixed words. A Done card also gets one finish line `<card id>:done` at the bottom (`replyTo` = the card). A question request is its own `needs` line (`ask:<request id>`), the only thing in this path that is not a quiet update. A Task's Duck sends its Milestones to the Task card instead (`RoomTasks.addMilestone` fills `RoomTask.milestones`; `RoomTraceOptions.task` is injected in `main.ts`). A private Duck (`isPrivate`) and a Room turn (it speaks in the Room itself) leave nothing; no back-fill. `Room.quietFor` is untouched and still drops chatter (`working`/`done` status lines) in a solo Pond. Members get the card: `roomDocOf` carries a `fb:trace:` post under `traceDocId`, and `RoomSync.publish` adds the text to the post's mark so a grown card is written again.
- **Every ask carries a `format` and an `urgency` (13.7a):** `RoomAsk` (`native/room-turns.ts`) has `format` (`yesno`, `choices`, `text`) and `urgency` (`now`, `whenever`); shapes and the 2..8 choices bounds are in `shared/pond-wire.ts` (`AskFormat`, `AskUrgency`, `ASK_*`). Reply options, an `AskUserQuestion` with options, and access asks are `choices`/`now`; a question with no options is `text`. `post_to_room` `kind: needs` takes `format` (default `text`), `choices` (2 to 8, required for `choices`; `yesno` makes Yes/No) and `urgency` (default `now`); `Room` keeps the latest one per chat in memory (`typedAsks`, no store column) and draws the thread's `ask` from it until the chat's next turn. The fields are additive on the phone channel (no fixture change); the daemon orders and notifies by urgency (13.7b, next bullet).
- **Needs you is ordered and notified by urgency, by the daemon (13.7b):** `needsYouOrder` in `shared/chat-status.ts` puts `now` before `whenever` (no urgency reads as `now`), then newest first. `Room.needsYouOrder(projectId)` applies it to the waiting or asking threads (`sessionId`) and access asks (`id`) and `Room.page` sends the ids as `needsYouOrder`; surfaces draw that order and never sort Needs you themselves. `ChatStatusInput.askUrgency` (optional) lands on `classify().needsYou.urgency` and `chatStatus.needsYou.urgency` on `/state` rows (additive; phone builders pick by name and send none of it). `transition` emits no notice for a `whenever` ask, and one notice when a `whenever` ask turns `now`. The pond's `needsYou` count (`Room.duckCounts`, the sidebar badge) holds only `now` asks: a Duck whose ask is `whenever`, and a `whenever` access ask, are in the list and order but not the count (13.7c). Native chats' urgency is only known on the Room's typed asks today, so `fleet/notice-log.ts` does not pass `askUrgency` yet; every fleet notice stays urgent.
- **Every list is newest first by last activity; urgency lives in Needs you, not in sort order.**
  Home projects by their newest chat, chats newest first inside a project and inside a status group
  (group order stays Needs you, Working, Done, Error, Idle), on the phone, web, Mac and the daemon's
  `/state` and radar. Ties are stable by title. Do not reintroduce attention ranking into a sort. The Mac sidebar's ponds may follow the person's own order
  (`/native/pond-order`, mode manual) when they choose it; every other list stays newest first.
- **Only _active_ sessions reach a screen** — running, blocked, finished in the
  last 24 hours (`DEFAULT_RECENTLY_FINISHED_MS`; the Mac app's `ConductorStatus`
  mirrors it; the Mac's `SessionOrdering` reads the row's `chatStatus.recent`), or quiet with a live process. Everything else stays
  tracked but hidden. On this machine that is 4 of 26; without the filter the
  radar is an archive rather than a status display.
- **Telegram and Cliq push approvals, questions and plans only** (`PUSH_KINDS` in `attention.ts`: blocked approval,
  blocked question, a finish that ends on a question). Stalls, loops, quiet finishes, errors and context pressure
  stay on the radar and in the apps; they never push. An error older than 24 h (`RECENT_MS`, by last activity) yields
  no `errored` item. `needsYou()` (`types.ts`) and `needsYouAt()` (`attention.ts`, with the clock) delegate to
  `classify` in `src/shared/chat-status.ts`; the radar and the duck count by `needsYouAt`.
- Push cards are **three short lines at most** — which session, what the agent
  said it did, what changed on disk — and the last one is only on a finish.
  They are lock-screen notifications, not documents: no commit counts
  (`describeGitState(state, { countCommits: false })`), and the heading drops
  the repo rather than wrapping, since the branch identifies the work. The
  agent's own last message is the point of the card; `card-text.ts` strips its
  markdown, because Telegram would otherwise show `##` and `**` literally.
- **A card carries no button that is also a command.** Snooze and Radar sat on
  every card and read as chrome repeated down the chat; they are `/snooze` and
  `/radar`. Only per-session actions stay.
- `src/fleet/active.ts` owns the active rule. The monitor, the radar and the
  local state endpoint all read it; do not reimplement the predicate.
- **The surfaces decide nothing.** Mood, the active set and every rendered field
  come from `/state`; the Mac app, the phone and Telegram only draw. Logic put in
  a client escapes the daemon's CI and can start disagreeing with Telegram about
  what is happening. Formatting an existing field (agent name, a context-percent
  warning glyph) is fine and duplicated on purpose; a real computation across
  sessions (the title-collision check below) is not, and belongs server-side in
  `radar.ts` so every surface stays in sync instead of drifting.
- **Two sessions can share repo, branch, _and_ agent** — Conductor allows a
  second chat on the same workspace, and this is not hypothetical: this
  session and an earlier one in it were, on this machine, simultaneously
  "squeak · blume-style-session-hub" with nothing to tell them apart.
  `distinctTitles` in `radar.ts` appends each session's own title, but only
  once two rows actually collide, and `/state` carries the result so the duck,
  the window and Telegram disambiguate identically — the same
  discipline `formatWorkspaceLabel` already uses for repo names, applied here
  because most rows never collide and don't need the extra text. Conductor's
  own "Untitled" placeholder counts as no title.
- **The Electron app (`desktop/`) is gone** — retired 2026-10-18, deleted 2026-10-21;
  it is in git history. Anything that still says duck window, NSPanel, Electron or
  `desktop/renderer` is stale. Its icon, menu-bar template and mood sprites now live
  in `macos/assets/`, `brand/logo/` and `brand/mood-sprites/`.
- The ingress serves `GET /state` unauthenticated on loopback for local UIs.
  It is read-only and exposes nothing a local process could not already read
  from the same files; hook posts still require the token.
- **Conductor writes two timestamp spellings.** The app writes ISO-8601 with an
  offset, but its `update_sessions_updated_at` trigger rewrites `updated_at`
  with `datetime('now')` — a UTC wall time with no offset. `Date.parse` reads
  that in local time, so on a UTC+5:30 machine every trigger-touched row looked
  5.5h stale: finished sessions permanently missed the 15-minute active window
  and the fleet never pushed them, while brand-new chats (still carrying the
  app-written ISO stamp) pushed a bogus "done" at creation. `listFleetSessions`
  normalizes via `conductorTimestampToIso` (and orders by `datetime()` so both
  spellings sort by real recency); the conductor observer additionally reports
  a session with no `last_user_message_at` as idle, since a chat nobody spoke
  in never ran. Do not compare raw `updated_at` strings across rows — the `' '`
  in the naive spelling sorts before the `'T'` in ISO and inverts recency.
- **An idle Conductor chat is "finished" only if its last turn _ended_.**
  The observer used to infer a finish from `sessions.updated_at` being recent,
  but Conductor's trigger bumps that on any write to the row: closing a chat
  (`is_hidden`), touching several at once, a rename. And a turn that errors a
  second after you send it is just as recent as one that completed. Both made
  the duck celebrate and Telegram push "done" with nothing done — seen on a
  real machine for a user-aborted turn, an "OpenCode 2 required" failure, and
  a chat idle since the week before. The turn-end record is the `result` /
  `error` row every agent writes (Claude and Codex both), read per chat in
  `listFleetSessions` via the `session_id` index (~20ms for the whole list).
  `{"type":"error","content":"aborted by user"}` is you pressing stop, so idle;
  other `error` rows or `is_error: 1` are `error`. A resting chat's
  `lastActivityAt` is its content time, never `updated_at`.
- **A turn ending is not the chat being done when background work is
  running.** A Claude chat that fans out background subagents ends its turn
  ("waiting on the workers"), and each time one reports in (a
  `<task-notification>` user entry) Claude Code runs a short turn by itself
  that also ends with `end_turn`, fires Stop, and writes a `result` row to
  Conductor. Read as finishes, one fan-out of nine workers pushed six "done"
  cards in ten minutes on a real machine. Conductor alone knows better: its
  status is `working` during those turns and `waiting` between them (and
  while a background shell it started is still alive). So `waiting` maps to
  working, a Stop hook cannot finish a chat Conductor says is working, and a
  working Conductor status gets a 30s grace over a newer transcript — its
  status write lands a moment after the `end_turn`, in whole seconds. A
  status minutes behind still loses, as a stale one should. Terminal
  sessions have no such referee and can still flicker "finished" on the
  radar between workers; they never push a finish, so it stays visual.
- **A `waiting` Conductor chat is finished when only an old shell is left.** The observer keeps `waiting` as `hostWaiting` (still state `working`); `resolveWaiting` (`addons/conductor/waiting-resolve.ts`, run by the monitor with `BackgroundWorkReader` before hooks) makes it finished when the transcript's turn ended, no subagent runs and the newest running background shell began over 60 s ago (a dev server left up for preview), which also lets the Stop hook through; any subagent, a fresh shell, no task or no transcript stays `working`.
- **Native chats stall by one clock (01.10a, `stallOf` in `src/shared/chat-status.ts`):** 3 min with no event of any kind (progress, output, tool result), 10 min while a tool call is open. A Duck's clock is the runner's `activity().lastAt`; a Duckling's is its `lastSeenAt`, which `system/task_progress` rows advance. `host.ts` `stalledOf` decides it. The 10/5 min `STALLED_AFTER_MS` below applies only to external/fleet sources that have no event clock.
- **Keep waiting (01.10b):** `POST /native/sessions/<id>/keep-waiting` (token-gated, `{ ok: true }`, 404 unknown) stores `snoozedAt` in `SessionHost` memory; `stalledOf` counts it as the last event, so the chat reads working until 3 more silent minutes (10 with a tool open). A real event after it, or the clock, overtakes it; a host restart forgets it. The Mac has no button for it yet (01.11).
- **"Seems stuck" is timed from the transcript's last entry, not the session's
  activity.** The Claude observer records what an unfinished turn waits on
  (`waitingOn`: a running tool, the model, or an API retry) and since when;
  `isStalled` flags a working session (by Squeak's or Conductor's word) waiting
  on the model 10 min or API retries 5 min, never a running tool. Measured
  over 1,580 turns: 17 of 48 long waits after a tool result ended inside 5
  min and thinking alone ran to 10, while 26 went past 10 — sessions that
  never came back; long tools (builds, renders, 66 cases, median 10 min) are
  legitimate. A newer hook is a sign of life; Conductor's `updated_at` is not
  (its trigger bumps it on any write). Each stall is its own episode, keyed by
  `waitingSince` (an attention item, never a push). Merged `lastActivityAt` includes
  Conductor's row, so do not time a stall from it. And a quiet transcript no
  longer makes a chat Conductor says is working look idle.
- **Closed Conductor chats stay in the Conductor observation, flagged.**
  `listFleetSessions` used to skip `is_hidden` chats, but their transcripts
  still exist, so the fleet rediscovered each one as an anonymous
  non-Conductor session (labelled by folder, not repo). They are returned with
  `isHidden` and the observer marks them retired. Hidden repos likewise.
- **An idle Conductor chat is never active because of a live process.**
  Conductor's sidecar keeps a warm `claude` process per recently used chat
  for many hours (four at once on a real machine, all idle 16h), so "quiet
  with a live process" — the right signal for a terminal agent — means nothing
  for a Conductor chat, whose status Conductor reports itself.
- **A session can want attention for several reasons at once**, so
  `classifyAttentions` returns a list. Do not collapse it back to one.
- **`workspaces.state = 'archived'` does not mean "done", it means the worktree
  is gone** — which is still a reason to stop asking for review. On this
  machine that is 8 of 18 workspaces, so getting it wrong either buries the
  radar in dead work or hides live work.
- **Git runs only for sessions that will be rendered**, and is cached for 30
  seconds including misses — an archived workspace whose directory is gone must
  not be re-probed every refresh. Enrichment happens _before_ push cards are
  emitted, so the card carries the diffstat.
- **A Conductor branch usually has no upstream**, so `@{upstream}` exits
  non-zero and that is the normal case, not an error. Unpushed work is counted
  against `origin/<repos.default_branch>` instead — and note that
  `default_branch` is the real target branch, not necessarily `main`.
- **The diff is taken against the base branch, not HEAD**, and includes
  untracked files. Agents create files without staging them, so a review built
  on `git diff HEAD` alone silently omits most new code.
- **`git diff --no-index` exits 1 when the files differ**, which for a new file
  is always. Its stdout is the answer even though execFile rejects; read
  `error.stdout` rather than treating it as a failure.
- **Diff buttons carry absolute file indices**, not positions on the page, and
  the page number is clamped — a stale button from a longer list must not open
  the wrong file.
- Writing to `diff_comments` is **not implemented**. Every row in that table on
  this machine was written by an agent via the MCP DiffComment tool
  (`author` is a model alias), so there is no example of a human-authored row
  to copy, and Conductor renders a wrong envelope as broken. Confirm the shape
  against a real human comment before writing one.
- Conductor fields that look useful but are **not populated** on a normal
  single-user install: `sessions.unread_count`, `workspaces.unread`,
  `sessions.queue_paused_at`. They read as all-zero; do not build on them
  without checking a real database first. `context_used_percent` is populated
  for roughly two thirds of sessions and is the one worth using.
- **Host names lead (06.1a).** `FleetSession`/`ObservedSession` carry `hostSessionId`, `hostWorkspaceId` and `hostWaiting` (the `conductor*` fields are gone from the model); test fixtures use `withHost` (was `withConductorHost`). `/state` (`serializeSession`, `fleet/state-providers.ts`) sends both the new names and the old `conductorSessionId` / `conductorWorkspaceId` / `conductorWaiting` with the same values, so the Mac, web and iPhone keep decoding. The phone bridge rows, Telegram/Cliq cards, `/state` sub-objects and the `conductor_session_id` DB column keep their `conductor*` names until their own slices (06.1c for the phone).
- **Asks reach the web through the mirrored documents (13.7c):** `FlotillaBridge.noteAsk` (fed by `flotilla/room-asks.ts` from the Room's `thread` and `post` events) and question requests write `urgency` into the Duck document's `status.needsYou`; `RoomSync` writes `Room.needsYouOrder` onto the Owner's member document (`FlotillaService.setNeedsYouOrder`). Shapes: `docs/ponds.md`, "Thread fields".
- **The web draws asks and keeps the daemon order (13.8b):** `webapp/src/pond/derive.ts` carries `urgency`, `orderKey` (Duck id or `access:<key>`) and the open `question` (options, `recommended`) on each `NeedsYouItem`; `orderNeedsYou` puts each Pond's items in the Owner member document's `needsYouOrder` (`ownerOrder`), unlisted ones after, newest first, a `whenever` below a `now` (also across Ponds), so the web never ranks otherwise. `views/choices.tsx` draws options as buttons in sent order, the recommended one the only primary (yes/no is two options; no options is the reply box). A `whenever` ask is a tagged quiet card with no warning and is not counted (`countedNeedsYou`, the Pond triangle). A typed ask arrives only as a waiting Duck with `status.needsYou.urgency`: urgency and a link, no buttons. Tests: `webapp/test/choices.test.tsx`.

- **Room cards in `post_to_room` (17.2, flag `roomCards`, on by default; `SQUEAK_ROOM_CARDS=off` turns it off):** with the flag on and `kind: message`, `tools/list` advertises `headline`, `status`, `points[]`, `forYou`, `details` (`roomCardsAdvertised`), and a post is validated field by field (`cardOfArgs`: the error names the field and limit, then `readRoomCard` and RoomVoice `check(card)`); prose-only `text` is refused with a rewrite reason. `text` is the plain rendering (`renderCard`) and the validated `card` goes to `Room.agentPost`. **Stored and served (17.1b):** `Room.post` re-reads the card (`readRoomCard`) and, flag on and a Duck's room-level post, stores it as JSON in `room_posts.card` (null otherwise; `details` also becomes `full_body`; an edit or delete clears it). `toRoomPost` serves `card` (`RoomCard`: `headline`, `status`, `points[]`, optional `forYou`, `details`) on the Room page and SSE only with the flag on, read through `cardOfRow` (bad JSON or an invalid shape is no card, never an error), and `text` stays the plain rendering for old readers. The Members' `room` document (`RoomDoc.card`, optional, additive, `roomDocOf` opt `cards`, set from the flag in `flotilla/room-sync.ts`) carries it the same way; `readRoomDoc` drops an invalid one. Swift decoders ignore the new key (no fixture change). Other kinds and flag off are unchanged.
- **Model-written lines as cards (17.3, flag `roomCards`, on by default; `SQUEAK_ROOM_CARDS=off` turns it off):** the finish line (`room-finish.ts` `writeFinishLine`), a model-written trace line (`room-trace.ts`, only when `writers` are injected; the default worded line stays plain) and a hand-off summary (`room-handoff-summary.ts` `writeSummaryLine`, from `Room.summariseLater`; the startup backfill stays prose) ask the model for the card fields as JSON (`FinishInput.card`, `SummaryAsk.card`, system prompt plus `CARD_FORMAT`), parsed by `parseCard` (`readRoomCard` then RoomVoice `check(card)`). A refused answer is regenerated once with the reason (`askForCard`, `retry`), then the line falls back to today's prose path, so a new line is never missing or invalid. The card goes to `Room.post` (text = `renderCard`, now in `room-voice.ts`); finish keeps its `fb:` id, trace its `fb:trace:` id and coalescing (`updateRoomPostLine` grows text, card and `full_body` together). A hand-off keeps its message as `text`: the card's headline is the `summary`, its `details` the message, stored by `setRoomPostCard`.

## `/state` assembly (04.7)

- **`StateAssembler` builds `/state` from named providers** (`state-assembler.ts`, providers in `state-providers.ts`); `createFleetRuntime` wires them and hands the assembler to `HookIngressServer` as `state`. The old 8-argument `serializeState` is gone. The assembler owns the ETag cache: one build per 750 ms for every reader, an identical body keeps its tag, and `onBuilt` (project warming) runs after a build, not after a cached read. `hook-ingress.ts` still owns the HTTP side (`If-None-Match`, `?wait=`, 304).
- **Provider order is the wire key order.** The list is `clock` (generatedAt), `addons` (stateFields), `ponds` (pondStreams, pondMemory, each only when supplied), `cloud` (`cloud.hosted`), `fleet` (trackedCount, notices, ducklingsRunning, duck), `usage` (codexUsage, claudeLimits), `machine` (the awake fields), `chats` (active, pondStatus, others, archived, attention), `deskGlance` (27.1, last so every earlier byte holds). Slices merge with `Object.assign`, so a later key overwrites an earlier one in place, as the old object literal did. Reorder or split a provider and the ETag of every reader moves: `state-characterisation.test.ts` pins bytes and ETags through `createFleetRuntime` and must stay green and unedited.
- **A new `/state` field belongs to the module that owns it**: add a provider (or a key in the owning one) at the right place in `fleetStateProviders`, then regenerate the goldens (`UPDATE_STATE_GOLDEN=1`) only for an intended wire change. There is no `voice` provider: no voice field is on `/state` today. Tests build a payload with `buildState` (`state-test-util.ts`).
- **A Duck writes a handover note before it compacts or hands on (21.16, flag `handoverNote`, on by default; `SQUEAK_HANDOVER_NOTE=off` turns it off):** `HandoverNote` (`native/handover-note.ts`, wired in `main.ts`) posts ONE `message` as the Duck, `noWake`, with `threadOf` = the card of the Task it holds (`tasks.currentFor(sessionId).messageId`), when the host emits `before-compact` (the `/compact` turn starts: manual, typed or automatic) or `hand_off` runs. Text = "Decided so far:" the Duck's last finished reply (two sentences, `cleanHandoffSummary`) + "Still open:" its open question request and the question its last reply closed on (`askOfRequest`, `askOf`, at most two); no model call. Parts RoomVoice `check` refuses are dropped; nothing left, no Task thread, or `roomPostThreads` off: nothing is posted (never a main-Room line). The same text twice in a row is not posted again. Same flag: `SqueakNativeObserver` fills `contextPercent` (so `/state`, attention `context_pressure` and the Cliq/Telegram radar) from the newest top-level assistant usage in `native.db` via `claudeContextStep` (reset by `system/compact_boundary`; Codex and unknown usage stay null). Flag off, `contextPercent` stays null for Squeak chats, as before.
- **The same two points also save lessons to Memory (21.18, same flag `handoverNote`):** `MemoryLessons` (`native/memory-lessons.ts`) takes the Duck's last finished reply and keeps at most two sentences that read as a lasting rule: a rule word (always, never, must, make sure, prefer, do not...) and nothing one-off (first person, now/next/done/fixed, a path, code font, a commit code, a question), and passing RoomVoice `check`. If unsure it writes nothing. It writes through `PondNotebook.add` as the Duck with the Task title, only when the Duck holds a working Task, and shares `remember`'s per-Task slots (`notebook:<task>:<n>`, `NOTEBOOK_PER_TASK`); a lesson already in Memory is skipped and spends no slot, so a repeat event writes nothing. No model call, never throws into the host.
- **Notification choices (19.14, flag `notificationChoices`, on by default; `SQUEAK_NOTIFICATION_CHOICES=off` turns it off):** the daemon drops the notices a person turned off, at the one place each is decided, and never swaps in a different notice. `NoticeLog.setWanted` (wired in `squeak/app.ts` from `NotificationChoicesStore`) skips a Needs you notice when `needsYou` is off and a `finished` notice unless `myTasksFinishing` or `anyTaskFinishing` is on; the chat is still tracked, so turning a choice back on never replays what happened. `Room.noticeOwnerMention` skips when `mentions` is off (`mentionsWanted`, wired in `native/main.ts`). `finished` is a chat on this Mac ending a turn; the daemon cannot see another person's Task finish, so `anyTaskFinishing` only matters once Room events from others feed it (a later slice). Flag off: every notice as before. Telegram and Cliq pushes are not filtered.

## Snapshot stages (05.14)

`FleetMonitor.buildSnapshot` runs the list from `buildSnapshotStages` (`src/fleet/snapshot-stages.ts`), in order. A new
stage declares `needs: [...]` naming earlier stages it reads from (`retire-temp` and `hold-terminal-helpers` need
`alive`); `validateStages` throws at construction otherwise. Add a stage there, not as a nested call in the monitor, and
extend `fleet-monitor-stages.test.ts` (snapshot of a fixed fixture) when a stage changes what a row or card shows.

- **A Task that fails three times is needs-you, and a Task can be paused (19.17, flag `taskPause`, on by default; `SQUEAK_TASK_PAUSE=off` turns it off):** `TaskTurns.noteOutcome` (`native/room-task-turns.ts`) counts the Task's Duck's turns that end `error` (`RoomTask.failures`; a success or Continue clears it, a stop changes nothing, Resume keeps it); at `FAILURES_NEEDING_YOU` (3) the Task, still `blocked`, carries `needsYou {reason, at}` ("<Duck> failed 3 times on this Task"; the count grows past 3). There is no second needs-you mechanism: a blocked Task is already the Room's "blocked" notice; `needsYou` is the marker surfaces read for the reason. The Task act route (`room-task-act.ts`) takes `pause` (sets `paused {at}`, keeps `state`; a working Task's chat is ended through `RoomTasksOptions.interrupt`, which `main.ts` wires to `host.interrupt(id)` with no name, the Owner's Stop path; its turn ending leaves the Task `working`, held, not blocked) and `resume` (a paused working Task is sent "Continue it where you left off" and its next turn is followed as the Task's; a paused waiting Task re-enters the line; a `blocked` Task is sent "Try it again"). Paused Tasks are skipped by the start line, `openFor`, `claim` and `settleUnbound`. `state` stays in the shared `TASK_STATES` (no `paused` state), so Members' `rtasks` documents do not carry `paused`, `failures` or `needsYou` yet (19.18). Off: none of these exist, `pause` and `resume` are unknown actions.
- **Plan-first Tasks (21.14, flag `planFirst`, on by default; `SQUEAK_PLAN_FIRST=off` turns it off):** a Task can start by planning. `planFirstFor` (`decider.ts`, pure, no model) scores the Task's words (3+ files named 2, a risky word such as migrate/refactor/delete/rewrite 2, "all" 1, Main named 1, the Task landing on Main 1; 2 points make it plan-first) and `TaskRouter` stores `planMode {first, by, reason}` on the Task; the act `plan-mode` (`planFirst` boolean, Task still `waiting`) switches it and a person's choice stands over the decider. When a plan-first Task is handed to a Duck (`TaskActions.handTo`/`startFor`), its chat is put in `plan` mode (`RoomTasksOptions.setMode` = `host.setMode`; a new chat starts there via `StartSpec.permissionMode`), the briefing adds `PLAN_FIRST_BRIEF` (post one short plan card into the Task's thread, then stop), and the Task carries `plan {state: "proposed", priorMode}`. The plan turn ending leaves the Task `working` (held), never `done` (`TaskTurns.reconcileTask`). The act `approve-plan` (Task `working` with a proposed plan) gives the chat its `priorMode` back, sends "Plan approved. Go ahead." through `send`, sets `plan.state` `approved` and `resumedAt` so the next turn binds to the Task; a second approve is a 409, so it releases once. A call made for a Member (`member` key) is refused 403. Flag off: neither act exists and a Task starts as before. The Task's `planMode` and `plan` ride the Room feed item; the Members' `rtasks` document does not carry them yet.
- **`/state.deskGlance` (27.1) is what the menu bar popout and the floating duck draw** (`desk-glance.ts`, the provider of the same name; shapes `DeskGlanceWire` in `src/shared/shapes.ts`). `needsYou` is the one Needs-you order (`needsYouOrder`: `now` before `whenever`, then newest) with reason, urgency, `since` and the `ask`; `working` is the Ducks working now (not the ones needing you) grouped by directory Pond id (`pondId` null for a chat in no Pond), Ponds and Ducks newest first; `rooms` lists only Ponds with unread or @mentions, mentions first; each list is capped at `DESK_LIST_LIMIT` (20). `mood` is `deskMoodOf(deriveDuckState(...), hostReachable)` in `duck-mood.ts`, reusing the existing mood: needs_you wins, then offline (the host's feed last failed: `PondStreamsFeed.reachable()`), then celebrating -> `finished`, working, else `asleep` (idle too). `/state.duck` stays as it was. Room counts come from the host's `/native/room/unread` through a `PondStreamsFeed` (`roomUnread`; empty while `roomPostThreads` is off); nothing here waits on the host. The Mac fixture `macos/Tests/SqueakMacCoreTests/Fixtures/desk-glance/state.json` is written by `desk-glance.test.ts` (`UPDATE_FIXTURES=1`), the golden `state-characterisation.golden.json` by `UPDATE_STATE_GOLDEN=1`. Hooks (`hook-ingress.ts`) only serve the assembled body; no change there.
