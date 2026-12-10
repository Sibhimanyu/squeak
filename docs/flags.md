# Feature flags

One registry for Squeak's on/off switches: `src/squeak/flags.ts`. Each flag has a name, an environment variable, a
default, a description and a stage (`stable`, `beta` or `off-switch`). `flag(name)` answers a boolean.

## Where a value comes from

1. The flag's environment variable, parsed exactly as its call site always did (a blank value counts as unset).
2. `flags.json` in the support dir: a flat object of flag name to `true` or `false`, for staged rollout.
3. The default.

The environment always wins over the file. The file is read once, when the config loads at start; edit it and restart
the daemon. A missing file is fine. An invalid file, an unknown name or a non-boolean value is logged and ignored.

```json
{ "remote.local": false }
```

## Flags

On by default. Set the environment variable to `off` to disable it.

- `remote.verbose` / `SQUEAK_REMOTE_VERBOSE` enables live turns on the phone.
- `remote.local` / `SQUEAK_REMOTE_LOCAL` enables the direct same-Wi-Fi path.
- `caffeinate` / `SQUEAK_CAFFEINATE` keeps the Mac awake. The separate value `working` disables the plugged-in hold.
- `autoTitle` / `SQUEAK_AUTO_TITLE` uses a model to name new chats. Off uses a local title from the first message.
- `roomSummary` / `SQUEAK_ROOM_SUMMARY` enables model-written Room status lines.
- `roomJobs` / `SQUEAK_ROOM_JOBS` checks Room messages for Tasks. Manual Tasks still work when it is off.
- `shareMemory` / `SQUEAK_SHARE_MEMORY` publishes a shared Pond's Memory (entry text, author, times) to its Members and the web as the
  `memory` document (spec 10.1c). Off writes nothing and removes a copy already in the cloud.

These also default to on and accept `off`, `0`, `false` or `no`.

- `askFormat` / `SQUEAK_ASK_FORMAT` gives agents the lettered ask format.
- `ducksOwnBranch` / `SQUEAK_DUCKS_OWN_BRANCH` lets Ducks start Pond-wide in a Git Pond and choose their Streams with
  `streams`, `open_stream` and `leave_stream`; Main is read-only for them. The name is from the earlier "own branch"
  design and is kept so Macs and phones keep reading it.

`cloud` / `SQUEAK_CLOUD` is **off by default** (owner decision 2026-12-10: the Catalyst project is being rebuilt for the Squeak CLI).
Set it to `on`, `1`, `true` or `yes` (or `flags.json` to true) to bring the hosted cloud back. Off, the daemon makes no request
to the relay, `squeak-live`, Data Streams or the Firebase relay: no account sign-in, no Pond sharing or Members sync, no phone or
web channel, no Room-to-Cliq mirror, no history or live uploads, no avatar fetch. The seam is `activeLocation`
(`src/cloud/config.ts`), which answers null; `relayFetch`, the hosted sign-in, a joined Pond's store and the Cliq module check
`cloudEnabled()` (`src/cloud/enabled.ts`) too. `/state.cloud` is `false` (the Mac and web draw no sign-in, sharing, devices or
Cliq setup from it); the `/control/cloud*` routes answer 404 and account link answers "Cloud features are off in this version."
Telegram, local Ducks, chats, Room and Tasks are unchanged. The session host reads the same flag.

`ownDucks` / `SQUEAK_OWN_DUCKS` is **Beta** and off by default. Set it to `on`, `1`, `true` or `yes` to let a Member
run a Duck on their own Mac in a joined Git Pond, but only when the Owner has also set the Pond's `runOwnDucks` policy to
Members for them (docs/ponds.md, spec 26.1); the flag alone changes nothing for a Pond whose policy says off.
`SQUEAK_POND_OWN_THREADS` and the flag name `pondOwnThreads` (also in `flags.json`) are deprecated aliases that still set
it; `SQUEAK_OWN_DUCKS` wins when both are set. `GET /control/flags` lists `ownDucks` only.
Reading code follows the same rule (26.1b, #744): a person's access to a Git Pond's changes is `git` only when this flag,
`effectivePolicy(person).runOwnDucks` and a Git remote all agree (`accessOfStanding`, `src/flotilla/pond-standing.ts`);
otherwise it is `remote`, exactly as with the flag off. `ownDucks` is safe to flip once this and 26.3 (the start path) land.

`roomPostThreads` / `SQUEAK_ROOM_POST_THREADS` is on by default (spec 19, slice 19.1). Set `SQUEAK_ROOM_POST_THREADS` to `off`, `0`, `false` or `no` (or `flags.json` to false) to turn it off. With it on, this lets Room posts carry `threadOf`, reactions, `editedAt` and `deletedAt` in the Room's documents. The columns,
the reaction table and the readers are always there; the flag gates new behaviour only. Slice 19.2 adds: a Duck's Task
updates, questions and hand-offs post as replies on the Task's card (not main-Room lines), the card carries
`replyCount` and `lastReply`, and 👀 and ✅ reactions replace the "took it" and "finished" lines.

`roomCards` / `SQUEAK_ROOM_CARDS` is on by default (spec 17, slice 17.2). Set `SQUEAK_ROOM_CARDS` to `off`, `0`, `false` or `no` (or `flags.json` to false) to turn it off. With it on,
`post_to_room` with `kind: message` takes `headline`, `status`, `points[]`, `forYou` and `details` instead of prose;
prose-only and over-long fields are refused with a rewrite reason. Other kinds are unchanged.
It is also the off switch for Room v3 work cards for outside work: with it off, a turn started outside the Room
(Create, a Duck tab's composer) makes no Task and posts nothing (WorkState's origin rule for `outside` turns, ADR 0016).

`handoverNote` / `SQUEAK_HANDOVER_NOTE` is on by default (spec 21, slice 21.16). Set `SQUEAK_HANDOVER_NOTE` to `off`, `0`, `false` or `no` (or `flags.json` to false) to turn it off. With it on, a
Duck about to compact its chat or hand its Task on writes one short note (what is decided, what is still open) into the
Task's thread; it needs `roomPostThreads` too. The same flag fills `contextPercent` in `/state` for Squeak chats from their
stored token usage (null when unknown). Spec 21.18 rides the same flag: at those same two points the Duck also saves up to two
lasting lessons from its last reply to the pond's Memory (the shared Memory Members may read), so nothing is written when it is off. Off, nothing is posted or saved and `contextPercent` stays null.

`taskFolder` / `SQUEAK_TASK_FOLDER` is on by default (spec 19, slice 19.16). Set `SQUEAK_TASK_FOLDER` to `off`, `0`, `false` or `no` (or `flags.json` to false) to turn it off. With it on, each Task
has a folder of small text files (plans, notes, findings, deliverables) any Duck working it reads and adds to with the
agent tools `task_files`, `task_file_read` and `task_file_add` (listed only with the flag on; a Duck must hold a working
Task). Files live under `<support dir>/task-folders/<task>/` (not the repo, not native.db), capped at 30 files, 32 KiB per
file and 256 KiB per Task; text that `redactSecrets` would change is refused. The Task feed item lists them as
`files: [{name, bytes, by}]` and the briefing says the folder exists. Off, no tool is listed or answered and nothing is
written or listed. With it on, the daemon removes the folder of a Task done or dropped over 30 days ago (at start, then daily).

Values are trimmed and case-insensitive.

## Environment switches outside the registry

These are read where they are used, not through `flag()`. They are not in `GET /control/flags`. Put them in the
daemon's `.env` (the host reads the same file) or the launchd environment.

- `SQUEAK_FLOTILLA=off` disables Ponds. The host checks for the literal value `off`. Ponds are on by default.
- `SQUEAK_ADDONS` lists extra add-on IDs to load, separated by commas. Distributed add-ons load automatically.
  Enable an add-on in Settings › Extensions to run it.
- The `figcraft` add-on is off by default and inert unless `figcraft-cli` is installed. Enabled, it offers Figcraft's MCP
  server to Squeak's own Claude chats (via `addon-mcp-servers.json`, which the session host reads at each start) and
  renders a Duck's finished Figcraft tool calls to PNGs, shown as `/state.figcraft` (`installed`, `enabled`, `openApp`,
  `renders[]`). Codex chats do not get the server.
- `SQUEAK_NATIVE_COMPACT`: on; `off` skips the compaction of `native.db` at start.
- `SQUEAK_AGENT_SDK_PREFETCH`: on; `off` skips fetching the Claude Agent SDK at start.
- `SQUEAK_API_STALL_MIN`: minutes without a stream event before the host gives up on a request (default 10, `0` = never).
- `SQUEAK_REMOTE_NATIVE_BYPASS`: off; `1` lets a phone start a native chat that skips approvals.
- `SQUEAK_CLOUD_URL` overrides the hosted relay base URL for sign-in and provisioning. The daemon accepts an HTTPS
  Catalyst relay URL and falls back to Squeak's hosted URL if the value is invalid.
- `SQUEAK_CLOUD_DEFER_MOVE`: off; `on`, `1`, `true` or `yes` (or a `cloud-defer-move` file in the support dir) holds an
  existing install's move to the hosted relay until `POST /control/cloud/move-now`.
- `SQUEAK_HOST_PORT`: the session host's port (default 8479).
- `SQUEAK_ENV_PATH`: where the daemon's `.env` lives; Squeak's support folder follows it.
- `SQUEAK_DB_PATH`: Squeak's own `squeak.db`, when it is not in the support folder.
- `SQUEAK_HANDS_APP`: path of Squeak Hands, or `off`.
- `SQUEAK_RASANAI_ENGINE_DIRS`: extra folders, colon-separated, where the RasanAI add-on looks for its engine.

Channel and voice settings (`SQUEAK_BOT_TOKEN`, `SQUEAK_ALLOWED_CHAT_IDS`, `SQUEAK_CLIQ_*`, `SQUEAK_VOICE_*`) are
described with their features: `docs/cliq.md` and `docs/voice.md`. `SQUEAK_REMOTE_DATABASE_URL` and
`SQUEAK_REMOTE_PROJECT` belong to the old Firebase setup, which a Mac keeps until it signs in. When a new
switch is added, add it to the registry, not here.

`notificationChoices` / `SQUEAK_NOTIFICATION_CHOICES` is on by default (spec 19, slice 19.14). Set `SQUEAK_NOTIFICATION_CHOICES` to `off`, `0`, `false` or `no` (or `flags.json` to false) to turn it off. With it on, the daemon drops the notices a person turned off in their notification choices (mentions, Needs you, my Tasks finishing, any Task finishing; `GET`/`PUT /native/notification-choices`). Off, every notice is made as today; the choices are still stored.

## Reading them

`GET /control/flags` (token-gated, read-only, no CORS header) answers
`{ flags: [{ name, env, value, source: "env" | "file" | "default", default, stage, description }] }`.

`taskPause` / `SQUEAK_TASK_PAUSE` is on by default (spec 19, slice 19.17). Set `SQUEAK_TASK_PAUSE` to `off`, `0`, `false` or `no` (or `flags.json` to false) to turn it off. With it on, a Task whose Duck's turns fail 3 times in a row (outcome `error`; a stop is neither a failure nor a success) carries `needsYou: {reason, at}` ("Pixel failed 3 times on this Task") and `failures`; a successful turn and Continue reset the count, Resume keeps it. The Task act route also takes `pause` (a working Task's turn is interrupted through the host's `interrupt`, the same path as Stop; a waiting one leaves the start line) and `resume` (a paused Task, or a blocked one, "try again"). A paused Task keeps its `state`, carries `paused: {at}`, and is never auto-started, offered to a Duck or claimed. Off, those fields never appear, `pause` and `resume` are refused as unknown actions, and a failed turn blocks the Task as before.
`planFirst` / `SQUEAK_PLAN_FIRST` is on by default (spec 21, slice 21.14). Set `SQUEAK_PLAN_FIRST` to `off`, `0`, `false` or `no` (or `flags.json` to false) to turn it off. With it on, big or
risky Tasks (the decider's word-and-file heuristic) start plan-first: the Duck's chat is held in plan mode, it posts a short
plan into the Task's thread and waits for the `approve-plan` act; `plan-mode` switches a waiting Task between plan-first and
straight. Off, those acts are unknown and every Task starts and works straight away.

`pondFolderMigration` / `SQUEAK_POND_FOLDER_MIGRATION` is **Beta** and off by default (set it to `on`, `1`, `true` or `yes`, or `flags.json` to true; there is no Mac setting). With it on, the session host runs the one-time folder migration `pond-folders-v1` (`src/native/folder-migration.ts`, docs/ponds.md "Folders") at start and every 15 minutes until nothing is left: Pond folders move into `~/squeak/<pond>/main` and `~/squeak/<pond>/streams/<stream>`. Off, nothing moves; new Ponds and Streams use the new layout either way. The owner approves before it is turned on.
