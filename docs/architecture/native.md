# src/native/: the session host

Mapped 2026-11-30 from the code as it is. Sizes are `wc -l`. The numbers in `docs/agents/cleanup.md` are stale
(host 1,994 and store 1,577 there; 2,171 and 2,470 now).

## 1. Purpose

`src/native/` is the process `squeak host` (`main.ts`, `com.squeak.host`, 127.0.0.1:8479). It runs every Duck's agent
(Claude or Codex), stores chats, requests, queue and timeline in `native.db`, owns each Pond's Room, Tasks, Notebook,
Streams (workspaces) and canvases, and serves them over the token-gated `/native/*` routes plus a per-chat MCP endpoint
for the agent's own tools. It is the source of truth for everything a Pond holds on this Mac. The daemon, the Mac app,
the phone channel and Flotilla only read it or call its routes.

51,155 lines in the folder, about 20,000 of them tests. 106 non-test files.

## 2. Modules

Grouped by concern. "Deep" and "shallow" follow the codebase-design vocabulary.

### 2.1 Wiring and process

- `main.ts` (261): constructs everything in order (store, host, room, workspaces, sources, placement, starter, jobs,
  tools, server) and starts the timers. The only place the object graph is visible (`main.ts:66-247`). Shallow by design
  (composition root).
- `server.ts` (1,980): `NativeServer`. One `route()` method of about 1,090 lines (`server.ts:650-1740`) that is a
  chain of `if (area === ... && sub === ... && method === ...)`, 119 method checks. Also hosts the MCP endpoint
  (`handleMcp`, :399), the pond directory build (`buildDirectoryNow`, :553), and five SSE streams
  (`canvasStream`, `showStream`, `artifactsStream`, `roomStream`, `stream`). Interface is "every route"; the
  implementation is mostly one-line delegations plus inline validation. Shallow and a god file.
- `client.ts` (145): `NativeHostClient`, the daemon-side HTTP client; `NATIVE_HOST_DOWN`, `NativeHostError`,
  `tokenFromFile`. Callers: `remote/native-phone.ts`, `fleet/native-reply.ts`, `fleet/fleet-controller.ts`,
  `squeak/app.ts:89`, `remote/remote-bridge.ts:88`. Shallow adapter (one method per route).
- `show-relay.ts` (76): the "open this in the Mac app" request and ack relay between an agent tool and the app's SSE.

### 2.2 The turn runner (the engine)

- `host.ts` (2,171): `SessionHost extends EventEmitter` (:299). 47 methods. Owns chat lifecycle and the turn state
  machine: `create`, `send`, `interrupt`, `respond` (approvals), `setMode/setModel`, queue and steer
  (`steerQueued`, `sendSteerNow`), `compact`, `handoff`, `fork`, `edit`, `revertFiles`, `retry`, `warm`, `standDown`,
  `recoverStream`, `reconcile`, plus the idle timer, auto-compact, checkpoints, ducklings tracking and the folder-Pond
  file-lock guard. Emits one `HostEvent` union (:88) that `Room`, `RoomTasks`, Flotilla and the SSE streams subscribe to.
  Wide interface and deep behaviour: a god file by cleanup.md's own rule (over 1,500).
- `claude-runner.ts` (966): `ClaudeRunner implements Runner`. Drives the Agent SDK (`ClaudeQueryFn`), the `canUseTool`
  gate (:706), read-only-root denial (`readOnlyDenial`, :158), steering through a `Pushable` stream, background-task
  counting. Interface is the small `Runner` (`types.ts:85`); implementation large. Deep.
- `codex-runner.ts` (414) with `codex-input.ts` (41): the same `Runner` over the codex app-server JSON-RPC
  (`src/adapters/codex-app-server.ts`); approval-policy mapping (`codexPolicyFor`, :78). Deep.
- `agent-sdk.ts` (297), `agent-sdk-pin*.ts`, `binaries.ts` (119), `agent-procs.ts` (166), `shell-env.ts` (48),
  `agent-plugin.ts` (13), `agent-settings.ts` (52), `model-catalog.ts` (47): finding or fetching the SDK and CLIs, env,
  process cleanup, settings JSON. Small deep helpers.
- `types.ts` (287): `SessionRow`, `MessageRow`, `RequestRow`, `Runner`, `RunnerHooks`, `SessionStatus`. The shared
  vocabulary of the area, and the wire shape the daemon and apps decode.
- `pending-input.ts` (242): queued messages and steers in flight (`PendingInput`); events `PendingEvent`. Deep.
- `context-usage.ts` (66), `compact.ts` (216): context-window percent per agent, and the one-time database compaction
  (clips tool-result text and base64 images in old rows; journal `native-compact.json`).
- `checkpoints.ts` (199): per-turn git checkpoints under a private ref so a turn can be reverted. `version-history.ts`
  (278) is the older sibling that lists them for the Mac.

### 2.3 Timeline

- `timeline.ts` (703): `TimelineProjector` turns the agent's raw messages into typed `TimelineEvent`s (steps, notes,
  waiting, retrying, steer, progress; `TimelineBody`, :31), and `readTimelineEvent` (:635) is the decoder Flotilla uses.
  Pure. Deep.
- `timeline-log.ts` (391): `TimelineLog` (the `timeline_events` table, paging by turns, `KEEP_TURNS` = 400) and
  `TimelineRecorder` (:226) which projects then stores then emits. Deep.
- Used by: `host.ts:355` (`new TimelineRecorder(new TimelineLog(store.db)...)`) and, separately, `room.ts:360`
  (`new TimelineLog(options.store.db)`) for the Room's per-Duck turns.

### 2.4 Store

- `store.ts` (2,470): `NativeStore` (:493), 146 methods over one better-sqlite3 handle (`store.db` is public).
  `MIGRATIONS` array (:34) plus eight ad-hoc `CREATE TABLE IF NOT EXISTS` blocks run from methods (:1712-1860).
  Covers projects, workspaces, sessions, messages, requests, queue, rules, turns, diff comments, backlog, routines,
  timeline events, room posts, room tasks, room attachments, ducks, aliases, duck streams, notebook, shown artifacts,
  search. Interface is as wide as the implementation (one method per query). Shallow and the biggest file.
- `searchableText` (:403) and `snippetAround` (:421) are search rendering rules living in the store; `remote/native-phone.ts:10`
  imports `searchableText`.

### 2.5 Pond content: Room, Tasks, Ducks

- `room.ts` (1,584): `Room` (:335, 45 methods). Posts (`post`, `personPost`, `agentPost`), feed paging, Room turns
  (`turns`, `toTurn`, steer settling), the Duck roster and views (`duckView`, `listDucks`, `threads`), Duck rename,
  open or closed (`setOpen`, `retireIdleDucks`), thread candidates for routing, activity words (`activityOf`, :1236),
  `attachSqueakPosts` (:1550) which turns host events into Room lines. Mixes four concerns. God file.
- `room-turns.ts` (329): pure projection of a turn into `RoomTurn` (ask, progress, ducklings). `room-moments.ts` (98),
  `room-finish.ts` (97), `room-handoff-summary.ts` (135), `room-summary.ts` (191): model-written Room lines.
- `room-voice.ts` (239): `RULE`, `check`, `duckName`, `personName`, `statusLine`, fixed lines. Pure, no I/O, imported by
  six native files and two Flotilla files. The best-placed small module in the area; deep for the writing rule.
- `room-attachments.ts` (294): file attachments on Room posts (validation, storage under `room-attachments/`).
- `room-tasks.ts` (1,869): `RoomTasks` (:321, 26 methods). A Task's whole life: detect from a post (mention, phrase,
  model check `JOB_CHECK_SYSTEM`), create, route (calls `Decider`), start (through `ChatStarter`), claim, act (done,
  drop, reroute, hand off), reconcile with the Duck's session, write the finish line. It also contains its own
  scoring (`score`, :1149; `rank`, :1129; `choosePlace`, :1069), prompt building (`promptOf`, `briefingOf`), and
  a text tokenizer. God file mixing a state machine, routing and prompt text.
- `decider.ts` (339): `Decider` (:171), `DECIDER_WEIGHTS` (:67), similarity port plus model port, `Decision`
  = duck | hatch | wait. Deep; the ADR 0001 decider.
- `on-device.ts` (285): the Apple on-device helper (`squeak-decider`) as adapters: similarity, decider, title,
  finish and summary writers, each with a Haiku fallback (`createDecider`, `createSummaryWriters`,
  `createFinishWriters`).
- `auto-title.ts` (365): `AutoTitler`, `defaultTitleCall()` (:89) which is the shared "one tiny model call"
  (`TitleModelCall`) all four model writers use.
- `duck-names.ts` (177), `stream-names.ts` (407): name pickers. Pure.
- `pond-notebook.ts` (125): the Notebook. `pond-changes.ts` (288): what changed in a Pond since the person last looked,
  read from git. `idle-closer.ts` (49): closes idle Ducks on a timer.
- `thread-context.ts` (179): the note prepended to what an agent receives (placement lines, who spoke, Room rule).

### 2.6 Ducklings

- `ducklings.ts` (525): `DucklingTracker` (:168). Rebuilds a chat's background helpers (Agent/Task and
  `run_in_background` shells) from stored rows; states running, done, failed, stopped, unknown.
- `ducklings-output.ts` (73): reads a helper's output file or transcript.
- A second, unrelated duckling model lives in `src/fleet/ducklings.ts` (137): `DucklingOnlyTracker` and
  `helpersKeepWorking`, imported by `host.ts:1`. See leak L4.

### 2.7 Streams, placement, git

- `workspaces.ts` (674): `WorkspaceManager`. Create, archive, delete a Stream (git worktree), run scripts
  (`scripts.ts`, 143), settings (`project-settings.ts`, 302), setup status, clone dependencies (`clone-deps.ts`, 209).
- `workspace-sources.ts` (466): make a workspace from a branch, base, PR or issue, or clone.
- `limits.ts`: every Duck limit (`LIMITS`, `MAX_STREAMS_PER_DUCK` 4, `MAX_STREAMS_PER_POND` 24) and the refusal sentences built by `waitUntil` and friends; a refusal says what to do (leave a Stream first, wait until a clock time).
- `placement.ts` (586): `Placement`. Where a Duck stands: join and leave Streams, limits
  (the caps live in `limits.ts`), `mainReadOnlyRoot`, `joinedStreamDirs`, `activeBranches`.
- `stream-edits.ts` (37), `stream-missing.ts` (88), `stream-migration.ts` (97), `main-place.ts` (82),
  `git-pond.ts` (140), `git-actions.ts` (389): stream edits, missing-folder recovery, migration of old Ducks, the main
  folder's branch, folder-to-git conversion, git and `gh` actions on a Stream (commit, push, PR).
- `file-locks.ts` (73): per-file locks for folder Ponds, checked by `host.guardEdit` (:1452).
- `chat-starter.ts` (253): `ChatStarter`, "the one way a chat starts" (placement aliases, inherited model, Duck link).
  The only caller of `host.create` for Ducks per `docs/agents/layout.md`.

### 2.8 Agent tools (MCP)

- `agent-tools.ts` (1,600): `AgentTools` (:516), 40 `ToolDef`s (:161 `TOOLS`, :429 `PLACEMENT_TOOLS`), one big
  `call()` switch (:559) and a handler per tool: workspace diff, terminal output, post_to_room, hand off, notebook,
  claim task, read/list/send/start chat, show file, canvas, stream placement. HMAC token per chat (`mcpTokenFor`, :43).
  Wide interface with inlined logic. God file that duplicates Room and Task rules at the edges (L6).
- `shared-tools.ts` (27): builds the tools for the daemon's shared use. `show-relay.ts` above.

### 2.9 Content surfaces the server exposes

- `canvases.ts` (688), `artifacts.ts` (613): canvases (artboards, edit, bundles) and shown artifacts. Each is deep
  enough; each has its own SSE and its own routes in `server.ts:1471-1560`.
- `disk-cleanup.ts` (638): scan and trash caches and merged Streams. `project-prefs.ts` (326), `icon-trim.ts` (148):
  sidebar prefs and project icons (JSON under the support dir). `inline-images.ts` (127), `slash-commands.ts` (229),
  `rules.ts` (146): auxiliary.
- `planner.ts` (386): backlog and routines (schedules). Runs SQL straight on `store.db` (`planner.ts:161-247`).
- `api-wait.ts` (324): waits for an API outage to end and resumes. Not read in depth.

## 3. Data and state

Persisted (support dir):

- `native.db` (SQLite). Writer: only this process through `NativeStore`, `TimelineLog`, `Planner`, `PondNotebook`
  (`pond-notebook.ts:104` uses `store.db.transaction`). Tables: projects, workspaces, sessions, messages, requests,
  queue, session_rules, project_settings, turns, diff_comments, backlog, routines, timeline_events, room_posts,
  room_tasks, room_attachments, ducks, duck_sessions, session_ducks (legacy), duck_aliases, duck_streams,
  pond_notebook, shown_artifacts, host_migrations, deleted_duck_chats, once_flags, room_backfill (`store.ts:34-244`,
  :1712-1860). Readers outside the process: `fleet/observers/squeak-native.ts:54` opens it read-only with its own
  hand-written SQL and column fallbacks for old schemas (:59-65).
- `native-compact.json` (`compact.ts:90`), `host-agents.json` (agent pid ledger, `main.ts:57`), `agent-settings.json`,
  `project-prefs.json` and `project-icons/`, `room-attachments/`, `agent-sdk/<version>/`.
- Git: per-turn checkpoint refs in each repo (`checkpoints.ts`), worktrees for Streams.
- The agent's own transcript (`~/.claude/projects`, Codex rollouts) is the full truth; `messages` rows are a clipped copy
  (`compact.ts:5-10`).

In memory (lost on restart, rebuilt or not):

- `host.ts`: runners, timers, contexts, ducklings trackers, guest chat and guest turn sets (`:337-340`), steer maps,
  retryable set, last auto-compact time. Pending approvals live as promises in `host.settle`; `reconcile` (:788) denies
  orphans after a restart.
- `room.ts`: turn emit timers, viewed marks. `room-tasks.ts`: rate counters, per-project start lines.
  `server.ts`: directory cache.
- Sources of truth: sessions status in `sessions`; a Duck's open or closed in `ducks.state`; a Task in `room_tasks`.
  Copies: `/state` (built by the daemon from the observer), the phone view, Flotilla's mirrored Room and Tasks.

## 4. Seams

- HTTP `/native/*` (127.0.0.1:8479, `x-squeak-token`): consumers are the daemon (`client.ts`), the Mac app
  (`NativeHostClient.swift`), and the web app. The host decides every field; shapes are `SessionRow` etc. in `types.ts`.
- `/mcp/<chat id>` (`server.ts:399`, `agent-tools.ts:1544` `handleMcpMessage`): each agent calls Squeak's tools; a started
  chat is never wider than its parent (`limits.ts` LIMITS).
- `native.db` read-only by the fleet observer (`fleet/observers/squeak-native.ts`). The seam is a schema, not an interface.
- In-process event bus: `host.on("event", HostEvent)` (`host.ts:88`) feeds `Room` (`attachSqueakPosts`), `RoomTasks.attach`,
  the SSE `stream`, and Flotilla (`flotilla/bridge.ts:2`, `flotilla/journey-support.ts:3`, `flotilla/index.ts:12`). Also the
  `file-clash` event (`host.ts:1476`).
- Flotilla gets live objects, not routes: `flotilla/index.ts:11-20` imports `Artifacts`, `SessionHost`, `ChatStarter`,
  `AgentTools`, `NativeStore`, `Room`, `RoomTasks`, `WorkspaceSources`, `WorkspaceManager` types; `room-sync.ts`
  imports `Room` helpers, `RoomTasks`, `checkAttachments`, `NativeStore`. `NativeServer` takes `flotilla.handle(ctx)`
  to mount its routes (`server.ts:80`).
- Imports from the daemon side into native (outward from native): `../fleet/*` 18 import lines, `../squeak/*` 13,
  `../utils/*` 17, `../flotilla/*` 3 (`directory`, ...), `../adapters/*` 3. Notably `host.ts:39-40` imports
  `fleet/needs-you.js` and `fleet/observers/squeak-native.js` (`toFleetState`).
- Add-ons: no `addons/` import found in `src/native` (grep). Clean.
- Decides here, surfaces draw: status, `needsYou` (`host.ts:772`), `context`, `ducklings`, `large`, `streamMissing`,
  Room duck `activity`, statusLine words (`room-voice.ts:197`), task routing. The phone's `/state` is rebuilt by the
  daemon from `native.db`, so a field added here needs the observer change too (L2).

## 5. Leaks

L1. Two server-side copies of "what the chat's state means". `SessionStatus` groups are defined three times:
`BUSY` and `NEEDS` in `host.ts:251-252`, another `BUSY` in `placement.ts:586`, `BUSY_STATUSES` in `workspaces.ts:71`.
Separately `threadState` (`room.ts:1514`) maps status to a Room state, `activityOf` (`room.ts:1236`) maps again to
`DuckActivity`, `room-voice.ts:183` has a fourth union `DuckActivityWord` for the same four words, and `server.ts:588`
recomputes `working`/`needsYou` from `activity`. Outside the folder, `fleet/duck-mood.ts`,
`fleet/observers/squeak-native.ts` (`toFleetState`) and the Mac's `ClaudeActivity.swift` hold the same rule
(`fleet/ducklings.ts:15-20` says "The same rule as the Mac's `ClaudeActivity.resolve`"). One status vocabulary, four
spellings, three languages.

L2. Two readers of the same database schema. `NativeStore` owns the schema; `fleet/observers/squeak-native.ts:36-65`
re-reads `native.db` with its own SQL and older-column fallbacks (`duty`, `off`). Any column change must be mirrored
there by hand. Also `planner.ts:161-247` and `pond-notebook.ts:104` run SQL through the public `store.db` instead of
store methods; `store.db` is used outside `store.ts` in 5 places (`room.ts:360`, `host.ts:355`, `main.ts:171`,
`planner.ts`, `pond-notebook.ts`).

L3. `projectOfSession` is defined twice with different answers. `placement.ts:146` resolves by workspace, else
`getProjectByRoot(cwd)` (exact). `room.ts:272` falls back to a `path.resolve` scan over `listProjects()`. It returns a
narrower type. 25 call sites choose between them by import. A chat whose cwd differs only by symlink or trailing
slash lands in a Pond for one caller and none for another. Third variant: `projectIdOf` in `room.ts:1505`.

L4. Two duckling models. `src/native/ducklings.ts` (`DucklingTracker`, row-based, rebuilt from `messages`) and
`src/fleet/ducklings.ts` (`DucklingOnlyTracker`, event-based, for "only helpers are active") are both used by
`host.ts` (:1, and the `ducklingsOf` path at :664). The rule "a chat with running helpers stays working" is then
also in `helpersKeepWorking` (`host.ts:~780`) and in `room.ts` `DuckHelpers.keepWorking` (:129-166). The native name
"duckling" also names Room-visible `RoomDucklings` (`room-turns.ts`), a third shape.

L5. Ten-plus private git/process wrappers, each with its own timeout and error rule: `placement.ts:127`
(`defaultGit`, 15 s), `workspaces.ts:36,51` (5 s), `main-place.ts:11` (5 s), `disk-cleanup.ts:105,118` (20 s),
`git-pond.ts:26`, `checkpoints.ts:7`, `clone-deps.ts:161`, `project-prefs.ts:8`, `agent-tools.ts:30,851`,
`workspace-sources.ts:354,428`, `version-history.ts` (2 execFile git calls). Only `placement.ts`'s `Git` type is
injected elsewhere (`stream-migration.ts:30`). Tests fake each one differently.

L6. Duplicate small utilities. The stop-word list and tokenizer: `decider.ts:84-100` (`words`) and
`room-tasks.ts:174-190` (`tokens`), same word list, different regexes (the decider splits camelCase and paths, the task
scorer does not), so a Task is scored on different tokens than the decider routed it by. `ago()` three times with three
different phrasings: `room-voice.ts:185` (`4m`), `room-tasks.ts:230` ("5 min ago", `today`), `thread-context.ts:35`
("5 min ago", 48 h threshold). `cleanSummary` exported from both `room-summary.ts:40` (first line, 8 words) and
`room-handoff-summary.ts:50` (two sentences, 240 chars), same name, unrelated rules. `clip`/`oneLine` in
`ducklings.ts:144`, `room-moments.ts:46`, `auto-title.ts` (`clip` inside `titlePrompt`), `timeline.ts` (imported from fleet).

L7. Four model-writer families copy one pattern. Title (`auto-title.ts`), decider (`decider.ts:298`), finish
(`room-finish.ts:65`), handoff summary (`room-handoff-summary.ts:69`), Room summary (`room-summary.ts`). Each defines a
system prompt, a port interface, a `haiku*` adapter over `TitleModelCall`, a cleaner and (for the first four) an
on-device twin in `on-device.ts:188-285`. The "on-device first, Haiku on failure" rule is therefore written four times
(`on-device.ts:211-285`) and wired in `main.ts:91,127,149`. `titleModel()` returns the literal "haiku"
(`auto-title.ts:25`), an indirection with no variation.

L8. `host.ts` mixes five concerns. Turn state machine, compaction policy (`compact`, `autoCompactIfDue`,
`contextNote`, `compactThreshold`, :419-483, :978, :2073), Claude vs Codex branching (19 `agent === ...` checks in
`host.ts`, 3 in `server.ts`, 2 each in `agent-tools.ts`, `planner.ts`, `thread-context.ts`), guest-text wrapping
(`guestTurns`, `guestChats`, `agentText`, :337-340, :485-500, tied to `thread-context.ts:159`), and the list-row builder
(`withBackground`, :746-790) which computes `needsYou`, `busy`, `large`, `autoCompactAt`, `streamMissing`. The last is
the "decide fields" rule for `/state`, living in the runner class. `Runner.compact?` is optional so Claude's compaction
is "send `/compact` as text" in the host (`host.ts:983-990`) while Codex's is an RPC: the difference leaks to the caller.

L9. `server.ts` is a routing table written as control flow. One 1,090-line method; validation (`readSource`,
`optionalName`, `optionalBranch`, `optionalTitle`, `server.ts:~110-150`) and business rules inline (for example the
stream-recovery, return-to-pond and woken-chat logic in :319-357, project removal checks at :594-612, `createSession`
at :1743). The `route()` has no testable seam short of a live HTTP server (`server.test.ts` 797 lines).

L10. `agent-tools.ts` restates Room and Task rules. `postToRoom` (:880) applies the Room writing check and rate
limit; `Room.agentPost` (`room.ts:600`) applies similar ones (`ROOM_AGENT_POSTS_PER_HOUR`); `claimJob` (:1018) wraps
`RoomTasks.claim`; `sendToChat` mirrors to Room (:1327 `mirrorToRoom`); `startChat` (:1508) re-checks parent limits.
The tool layer can drift from the engine it calls.

L11. Names. "Task" in the glossary is `RoomTask` in code, with `job` everywhere in variables (`JOB_*` constants,
`jobs`, `jobsOf`, `openJobs`, `claimJob`, "job check"), `egg` in some copy. "Stream" is `workspace` in the store, tables,
routes (`/native/projects/:id/workspaces`) and types. "Pond" is `project` in the store, `projects` table,
`projectOfSession`. "Duck" is `session`/`chat` in host routes plus `ducks` table. The GLOSSARY words reach users only
through `room-voice.ts`; inside, every module translates in its own way.

L12. Dead or stale. `session_ducks` table is still created (`store.ts:175,1848`) after ducks moved to `ducks` +
`duck_sessions`; `migrateDucks()` (`room.ts:373`) and `stream-migration.ts` are one-shot migrations kept in the hot
path. `types.ts:13` says legacy status names persist. `agent-sdk-pin-gen.ts`, `agent-sdk-pin.ts` are build artifacts.
`api-wait.ts` is imported only by `claude-runner.ts` and `host.ts`; `slash-commands.ts` by `server.ts` (`/native/commands`), so both are reachable.

L13. Cleanup doc is out of date. `docs/agents/cleanup.md` lists host 1,994, store 1,577, server 1,558; actual 2,171,
2,470, 1,980. The files also grew since the last split target was set; Room (1,584), room-tasks (1,869) and
agent-tools (1,600) exceed the 1,500 rule and are not in the backlog.

## 6. Deepening candidates, ranked

C1. `ChatStatus`: one module for "what state is this chat in".

- Owns: the `SessionStatus` groups (busy, needs-person), `threadState`, `DuckActivity`, needsYou reason, "helpers keep it
  working", a single `statusLine` word source. Pure functions over a plain snapshot.
- Interface sketch: `classify(s: SessionRow, ctx: { helpers, requests, now }): ChatState` returning
  `{ busy, needsYou?: {reason,text}, activity, stateWord }`; `isBusy(status)`; `isWaitingOnPerson(status)`.
- Deletes: `BUSY`/`NEEDS` x3 (`host.ts:251`, `placement.ts:586`, `workspaces.ts:71`), `threadState`/`activityOf`
  (`room.ts:1236,1514`), `DuckActivityWord`, the `server.ts:588` recomputation, and the matching branch in
  `fleet/observers/squeak-native.ts`.
- Tests: one table test of status x helpers x requests x age, replacing five scattered ones.
- Risk: low in code, medium in coordination (the Swift `ClaudeActivity` copy must stay in step; recommend the daemon
  sends `activity` and the Mac drops its copy). Independent; unlocks C3 and C5.

C2. `Pond resolution` plus a `git` port.

- Owns: one `projectOfSession`, `projectOfCwd`, and a single injected `Git` (`run(cwd, args, {timeout})`) with
  uniform errors, used by placement, workspaces, main-place, git-pond, checkpoints, disk-cleanup, clone-deps,
  version-history, workspace-sources.
- Interface: `pondOf(store, session) -> Pond|null`; `type Git = (cwd, args, opts?) => Promise<string|null>`;
  `createGit({ run, timeouts })`.
- Deletes: 2 `projectOfSession` plus `projectIdOf`; about 10 local wrappers (L5). Tests fake one thing.
- Risk: low; must pick the `path.resolve` behaviour (L3) deliberately. Independent.

C3. Split `NativeServer.route` into a route table.

- Owns: `Route = { method, pattern, handler(ctx) }` grouped per area file (sessions, ducks, projects/streams, room and
  tasks, canvases/artifacts, settings), a small matcher, one `HttpError` mapper, shared body validators.
- Interface: `defineRoutes(deps): Route[]`; `NativeServer` keeps start/stop, auth, SSE, MCP.
- Deletes: the 1,090-line `route()`, the five stream helpers move to a `streams.ts`. Matches the plan in cleanup.md
  ("routes, turn runner, persistence").
- Tests: handler-level tests without HTTP; route coverage test that lists every method and path (today 119 checks are
  only visible by reading).
- Risk: medium (largest mechanical move, must stay a pure move). Depends on nothing; do before C4 so store
  splits do not collide.

C4. Split `NativeStore` by aggregate behind the same handle.

- Owns: `SessionsRepo`, `MessagesRepo`, `RoomRepo` (posts, attachments, tasks, notebook), `DucksRepo`, `StreamsRepo`
  (workspaces, ducks-in-stream), `PlannerRepo` (backlog, routines), one `Schema` module holding all migrations (fold the
  eight ad-hoc `CREATE TABLE` blocks into `MIGRATIONS`, drop `session_ducks`).
- Interface: `NativeStore` stays as a facade for a release so callers do not change; each repo is constructed from
  `db`. `store.db` stops being public: Planner, PondNotebook, TimelineLog get repos.
- Also owns the read model the observer needs: export `readChatsForFleet(dbPath)` so the observer stops duplicating
  SQL (L2).
- Tests: per-repo tests with an in-memory db; a schema test that the observer's query runs against the real schema.
- Risk: medium-high (146 methods, many callers). Depends on C1 only loosely.

C5. `HostRow` projection out of `SessionHost`.

- Owns: `withBackground`, `needsYou`, `large`, `autoCompactAt`, `streamMissing`, `context` and `helpersWorking`
  assembly: `describe(session, snapshot) -> SessionRow` as a pure function fed with snapshots the host gathers.
- Also move compaction policy to `compaction.ts` (`threshold`, `due`, `note`) with both agents behind one
  `compact(runner|send)` so callers stop branching.
- Deletes about 400 lines of `host.ts`, 8 of the 19 agent branches. Depends on C1.
- Tests: projection tested without runners or a store.
- Risk: medium; the 1.4 s cold-context budget (`host.ts:748`) must be kept.

C6. `ModelWriter`: one port for "small model text with a cleaner and an on-device first".

- Owns: `write(kind, input) -> string|null` with kinds title, decider choice, finish, handoff summary, room summary; each
  kind is a data record (system prompt, builder, cleaner). One fallback chain in one place (on-device, then Haiku,
  then a local rule).
- Deletes: four `haiku*` adapters, four on-device classes (`on-device.ts:236-285`), the factory functions, three
  wiring blocks in `main.ts`, and the duplicate `cleanSummary` name.
- Tests: the chain is tested once; each kind tests its prompt and cleaner.
- Risk: low-medium. Independent.

C7. `RoomTasks` into three: `TaskStore/lifecycle`, `TaskRouting` (rank, score, choosePlace, decider call, one tokenizer
shared with `decider.ts`), `TaskBriefing` (promptOf, briefingOf, attachLines). The tokenizer and `ago` shrink into
`text-utils.ts` (L6). Tests: routing without a store; briefing as pure text. Risk: medium-high (1,869 lines, 1,118 lines of
tests). Depends on C1 for status and C6 for the finish writer.

C8. Agent tools as thin adapters: move each handler body into the module that owns the rule (Room, RoomTasks, Placement,
Artifacts, Canvases) and leave `agent-tools.ts` as schema plus a dispatch map (`name -> (session,args) => string`). Fixes
L10. Risk: medium; each moved handler needs its existing tests kept. Depends on C7.

## 7. Open questions for the owner

Q1. Should the daemon send `activity` (working, needs you, idle, error) and the Mac and phone drop their own copies of the rule
(`ClaudeActivity.swift`)? Recommended: yes. That is "surfaces decide nothing" and removes the three-language copy (C1).

Q2. Rename in code to match the glossary (`job` to `task`, `project` to `pond`, `workspace` to `stream`) or keep the
legacy names inside `src/native` and only translate at the edge? Recommended: rename `job` to `task` now (code only, no
wire change: `RoomTask` already exists), leave `project` and `workspace` because they are in the database and the
routes the shipped Mac apps call.

Q3. May the one-shot migrations and the `session_ducks` table be deleted (L12)? Recommended: yes after one more Mac
release, with a `host_migrations` guard, since every owner install has run them.

Q4. Is a missing on-device helper plus Haiku fallback chain (C6) the permanent decider design, or should Haiku
go away once the on-device path is trusted? Recommended: keep the fallback; it costs nothing and covers Macs without
Apple Intelligence.

Q5. Which resolution should `projectOfSession` use for a chat in a symlinked or renamed folder (L3)? Recommended: exact
`getProjectByRoot` after `realpath`, never a name or fuzzy match, as in the Pond identity rule (pond = project id).

Q6. Is `api-wait.ts` (324 lines, wired in `claude-runner.ts` and `host.ts`) still needed now that the Agent SDK retries itself?
Recommended: check its trigger rate in logs before keeping it.

Q7. Should the Room's `agentPost` rate limit and writing check be the only place those rules live (L10), with the tool
reporting the error only? Recommended: yes.
