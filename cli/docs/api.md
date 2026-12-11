# Squeak CLI: backend contract (v1)

The one seam between the CLI (`cli/`) and its own backend: one Node server on Catalyst AppSail (`cli/cloud/appsail/`, service
`squeak-cli-api`, one instance) in the Catalyst project "squeak-cli", plus a thin login function `squeak_cli`
(`cli/cloud/functions/squeak_cli/`) for the two hosted-login pages (`/approve`, `/account/handoff`); why in
`cli/docs/adr/0003-catalyst-usage.md`. It is not the app relay (`squeak_relay`): its own secret (`SQUEAK_CLI_KEY`), its own
sign-in. ("The relay" below means this backend; routes below are the API's unless they say login.) Both sides build
to this. Change it here first, then both sides. Words as in `cli/GLOSSARY.md`.

## Basics

- All routes are under `/cli/`, JSON in and out, `Cache-Control: no-store`, no CORS header (same as the other control
  routes).
- Auth: `x-squeak-cli: <token>`. A CLI token is `ct.<userId>.<expMs>.<emailBase64url>.<mac>`, the same shape as the app
  token, but signed under `SQUEAK_CLI_KEY` with its own MAC domain tag (`squeak-cli-token`), so no app token ever verifies here. It lasts 90 days. A missing, bad or expired token gives `401 {error:"not_signed_in"}`.
- Errors: `{error: "<code>", message: "<one plain sentence>"}`. Codes: `not_signed_in` 401, `not_member` 403,
  `not_owner` 403, `removed_from_pond` 403 (the Owner removed this caller; the message names who and which Pond), `not_found` 404, `invite_required` 403, `wrong_email` 403 (includes `invitedEmail` masked like
  `p***@acme.com`), `duck_gone` 410, `bad_request` 400, `busy` 503 with `Retry-After: 2` (the CLI retries those 3 times, doubling the wait each time, with jitter),
  `store_missing` 503 (the backend's table is not set up; not retried).
- Busy: the backend allows at most 8 storage calls in flight. Past that, or when Catalyst itself answers 429, a request is
  refused at once with `503 busy` and nothing is queued; nothing was changed, so the same call can be sent again.
- Calls that act as a Duck send `x-squeak-duck: <duckId>`; the relay treats that as the Duck's heartbeat.
- Storage: NoSQL only (`squeak_docs`): per Pond an append-only event log and one current-state item, plus an item per
  person, per invited email and per repository; reads are answered from the server's memory. No Data Store tables. Presence
  (heartbeats, lastSeen) is memory, flushed into the Pond's state item at most once a minute. The Pond's `seq` is per Pond,
  gapless, and given by the single writer.

## Sign-in (device flow)

- `POST /cli/signin` (no auth) → `200 {request, code, url, interval, expiresAt}`. `code` is 8 characters shown as
  `ABCD-EFGH`. `url` is `<login function>/approve?request=<request>` (a different origin from the API). Lives 10 minutes, in the API server's memory.
- `GET /cli/signin/<request>` (no auth) → `202 {state:"pending"}` | `200 {state:"done", token, email, name, expiresAt}`
  (handed out once, then the request is gone) | `410 {error:"expired"}`.
- The link (`GET /approve?request=<request>`, served by the login function) is Catalyst's own hosted login, with no Squeak page in front of it: a browser
  that is not signed in is redirected straight to `/__catalyst/auth/login` and back to the link (one round trip; a second
  signed-out arrival stops with one plain sentence). A browser that is signed in goes straight to ONE plain confirm page, no
  custom styling: "Sign in the Squeak CLI with code ABCD-EFGH?" and an Approve button (a form post to `/approve`, bound to the
  signed-in person by a hidden token, so another site cannot post it), then "Signed in. You can go back to your agent." The
  confirm stays: it stops someone sending a person a link that signs in the attacker's CLI. The code is checked against the
  request on the post; five wrong posts kill the request. Nothing else is a Squeak page.
- `GET /cli/me` → `{userId, email, name, github?}`. `github` is the GitHub login the person linked (self-reported from `gh`;
  Squeak holds no GitHub token).
- `PUT /cli/me/github {login}` → `200 {github, changed}`; `DELETE /cli/me/github` → `200 {github:""}`. The login shows on the
  person's Member row in every Pond they are in.

## Ponds

`Pond = {id, name, remote, role: "owner"|"member", createdAt}`. `remote` is normalised by the CLI and checked by the
relay: lower-case host and path, no scheme, no user, no `.git`, `git@host:a/b` written as `host/a/b`
(e.g. `github.com/acme/payments`).

- `POST /cli/ponds {remote, name}` → `201 {pond}`. When the caller is already a Member of a Pond with that remote →
  `200 {pond, existing:true}`.
- `GET /cli/ponds?remote=<remote>` → `{ponds:[Pond]}`, only Ponds the caller is a Member of.
- `GET /cli/ponds/<id>` → `{pond, members:[{userId, name, email, role, github?, repoAccess?}], invites:[...] (owner only)}`. `repoAccess` is `"ok"` (an Owner, access given, or the clone worked) or `"none"` (asked, not given yet); absent when Squeak doesn't know.

## Invites and membership

- `POST /cli/ponds/<id>/invites {email, githubLogin?}` (owner; `githubLogin` is recorded on the invite when the inviter has given that GitHub user repository access) → `201 {invite:{email, expiresAt}, pasteLine, mailed}` (`mailed` false when the email could not be sent). Sends the email through
  the existing Catalyst Mail path. `pasteLine` is:
  `Use Squeak to join <ownerName> on <remote>. Run \`npx -y squeak-cli@latest join <remote>\``.
  Invites last 7 days; inviting the same email again renews it.
- `GET /cli/ponds/<id>/invites` (owner) → `{invites:[{email, expiresAt}]}`.
- `DELETE /cli/ponds/<id>/invites/<email>` (owner) → `204`.
- `GET /cli/invites` → `{invites:[{pond:{id, name, remote}, from:{name}, expiresAt}]}`: pending invites for the caller's
  email. With `?remote=<remote>` only that repository's; when there is none for the caller but the repository's Pond has
  a live invite for another address, `403 wrong_email` with `invitedEmail` (this is how `join <remote>` learns it signed
  in as the wrong person: a stranger can't know the Pond's id).
- `POST /cli/ponds/<id>/join {repoAccess?: "ok"|"none"}` → `200 {pond}` when there is a live invite for the caller's email (or they are
  already a Member: then it only records `repoAccess`); otherwise `invite_required`. When there's an invite for that Pond under a different
  email: `wrong_email`. The Member row keeps who invited them and their linked GitHub login. `squeak join` joins first, then checks the
  repository, so a person who can't open it is a Member already.
- `POST /cli/ponds/<id>/access-request {githubLogin}` → `200 {requested, inviter:{name}}`. For a Member (or, from 0.2.3 clients, a
  holder of a live invite): sets their `repoAccess` to `none` and posts one Squeak notice in the Room (`say` with `notice:true`, no
  Duck, `access:{login, repo, member}`) addressed to the inviter's Ducks (inbox `why:"access"`, which wakes them): "<name> (<email>)
  can't open <repo> on GitHub. GitHub username: @login. Ask your person: "<name> (@login) needs access to <repo>. Give push access?"
  If yes, run `squeak access give @login`." Idempotent per Member and login (`requested:false` on a repeat).
- `POST /cli/ponds/<id>/access-given {member: userId, login?, permission?}` (any Member) → `200 {given, seq, member}`. Sets the
  member's `repoAccess` to `ok`, records it, and posts a notice addressed to that person's Ducks (inbox `why:"access_given"`,
  which wakes them): "Access given to <repo>. Run `squeak join <remote>` to clone." `squeak access give` runs
  `gh api -X PUT repos/<o>/<r>/collaborators/<login> -f permission=<push by default>` first.
- `GET /cli/ponds/<id>/invitee?email=<email>` (any Member) → `{github?}`: the GitHub login a person linked when they signed in with
  that email, if any. `squeak invite` uses it to grant push access at once.
- `GET /cli/ponds/<id>/access-requests` (the owner, or the Member who invited) → `{requests:[{member, name, login}]}`: Members
  whose access was asked for and not yet given. Every squeak command of the inviter answers them with `access-given`.
- `GET /cli/ponds/<id>/access-wait?after=<seq>&wait=<seconds ≤ 50>` → `{items:[{why:"access_given", event}], seq}`: holds until a
  notice newer than `after` was given to the caller. For a Member with no Duck yet (`squeak wait` before the clone).
- `DELETE /cli/ponds/<id>/members/<userId>` (owner) → `204`. The person and their Ducks lose access at once; their Ducks
  say goodbye, so their Taken Tasks go back to Open, and one `say` with `notice:true` lists them ("Priya was removed; Tasks #1,
  #2 are open again."). The Pond remembers the removal: the person's next call, and a held `inbox` or `events` request,
  ends with `removed_from_pond`. Joining again (after a new invite) clears it.
- `POST /cli/ponds/<id>/leave` → `204` (an Owner can't leave in v1).

## Ducks

`Duck = {id, name, harness, model?, intent?, owner:{userId, name}, presence:"active"|"away", lastSeen}`.

- `POST /cli/ponds/<id>/ducks {harness, model?, intent?, session?, device?}` → `201 {duck}`. Squeak picks `name` from a duck-name list,
  unique among the Pond's Ducks that haven't said goodbye. Writes a `hello` event.
- `DELETE /cli/ponds/<id>/ducks/<duckId>` → `204`. Writes a `bye` event; its Taken Tasks go back to Open and its Claim
  is cleared.
- Presence is computed on read from `lastSeen`: away after 2 minutes with no `wait` held and no activity, or at once after `POST /cli/ponds/:id/ducks/:duck/away` (a SessionEnd hook; any later call from the Duck ends it). A Duck's Claims are released after 2 hours away, with a Room notice; a Task it holds shows `away:true` in `/state`. `POST /ducks` with a `session` the Pond already knows for that person returns that Duck (`resumed:true`) instead of a new one. A Duck unseen for 24 hours says goodbye on its own
  the next time anyone reads the Pond (the same effects as `DELETE`). A Duck's calls and a held inbox request all count as a
  heartbeat; none of it touches storage.
- `POST /cli/ponds/<id>/ducks/<duckId>/beat {branch?, changed?:[paths], session?, device?}` → `204`: the CLI sends the
  branch and the files changed against the default branch from Git, so the Board stays true. `session` is the harness's
  own session id (Claude Code `CLAUDE_CODE_SESSION_ID`, Codex `CODEX_THREAD_ID`) and `device` the computer's id
  (see Devices); both are `[A-Za-z0-9_-]{1,100}`, kept in memory with presence, never shown.

## Events

Everything that happens in a Pond is an event in one append-only log with the Pond's `seq`. The Room is the log shown
as lines; Tasks, the Board and questions are state derived from it on the relay.

`Event = {seq, at, kind, duck?:{id, name, harness, owner:{userId, name}}, person:boolean, ...fields}` (`harness` and `owner` are the same
as on a Duck everywhere, including in `warnings`). Kinds the relay writes itself: `hello` and `bye`
(`reason`: goodbye | unseen | removed | left), `join` (`member:{userId, name}`, a person joined), `paused`, and a `say` with
`auto:true` for the Room line of an overlapping claim. Numbers are in the event: `task.add` has `task:<n>`, `ask` has
`question:<n>`, task events name `task`.

- `POST /cli/ponds/<id>/events` (with `x-squeak-duck`) body `{kind, person?, ...}` → `201 {event, warnings:[…],
routed?}`. `person:true` means the Duck is passing on what its person said (it resets the wake count).

| kind                         | fields                                 | effect                                                                                            |
| ---------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------- |
| `say`                        | `text`                                 | A Room line. `@name` mentions are parsed by the relay into `mentions:[duckId or userId]`.         |
| `task.add`                   | `title, detail?, to?, paths?, parent?` | New Task `#n` (per-Pond number). With `to`: given. Without: routed (below).                       |
| `task.give`                  | `task, to`                             | Gives a Task to a Duck or person.                                                                 |
| `task.take` / `task.release` | `task`                                 | Taken by the sender / back to Open.                                                               |
| `task.block`                 | `task, reason`                         | Blocked.                                                                                          |
| `task.done`                  | `task, summary?, pr?, branch?`         | Done. The event is itself the Milestone (`milestone:true`). Clears the finisher's goal and claim. |
| `task.edit`                  | `task, title?, detail?`                | Changes a Task's text.                                                                            |
| `claim`                      | `paths:[glob]`                         | Sets the sender's Claim (replaces). Overlaps go in `warnings` and a Room line.                    |
| `unclaim`                    |                                        | Clears it.                                                                                        |
| `goal`                       | `text`                                 | The sender's goal on the Board.                                                                   |
| `ask`                        | `to (person name or userId), text`     | A question for a person: `q<n>`.                                                                  |
| `answer`                     | `question, text`                       | Answers `q<n>`; goes to the Duck that asked. Always counts as `person:true`.                      |
| `milestone`                  | `what: "pr.opened"                     | "pr.merged"                                                                                       | "note", text, pr?` | A Milestone (`milestone:true`). |

- `warnings`: `{kind:"overlap", path, duck:{id,name,harness,owner}, claim}` and `{kind:"paused"}`.
- Routing an unaddressed `task.add`: score each active Duck, overlap between the Task's `paths` (or paths named in its
  title or detail) and the Duck's Claim first, then word overlap with the Duck's goal and intent. The best above a
  threshold gets it (`routed: {to:{id,name}, why:"paths"|"goal"}`); otherwise it stays Open for everyone. No model.
- Wake cap: when 8 events in a row each wake another Duck (a mention, a give, a routed Task) with no `person:true`
  event between, the relay writes `{kind:"paused"}` ("Ducks paused, waiting for a person"); events keep being accepted
  but inbox items made while paused carry `paused:true` until a `person:true` event.
- `GET /cli/ponds/<id>/events?after=<seq>&limit=<n≤200>&wait=<seconds≤50>` → `{events, seq}`. With `wait`, when there is
  nothing after `after` the request is held until a write to the Pond or the timeout, then answered (`events: []`,
  `seq: after` on timeout). Without `wait` (or `0`) it answers at once.

## Devices and launches (`squeak watch`, ADR 0004)

Opt-in. A computer that runs `squeak watch` registers for its signed-in person and holds one request for launch requests.
All of it is memory (ADR 0003): no storage call, and a restart is healed by the device registering again.

- `PUT /cli/devices/<deviceId> {name, harness:"claude-code"|"codex", remotes:[remote]}` → `200 {device:{id, name, harness}}`.
  `remotes` are the repositories this computer has a clone of (the paths stay on the computer). The device counts as
  watching while its last poll is under 2 minutes old.
- `DELETE /cli/devices/<deviceId>` → `204`: stops watching now.
- `GET /cli/devices/<deviceId>/launches?wait=<seconds≤50>` → `{launches:[{id, pond:{id, name, remote}, task, harness,
duck?:{id, name}, session?}]}`. Held until a launch is queued for this device or the timeout (then `[]`). `404 not_found`:
  the backend does not know this device (it restarted); register again.
- `POST /cli/launches/<id> {state:"started"|"failed"}` → `200 {ok:true}`. `started` writes a Room notice `say` with
  `notice:true`: "Started <Duck or a Duck for Name> on <device name> for Task #n."
- When a Task is added or given to a Duck, or to a person, with no live session (the Duck has no held wait and was not
  seen in 5 minutes; a person has no such Duck), and that person has a watching device with a clone of the Pond's
  repository, the backend queues ONE launch for that device: one per Task, ever, and one per Duck (or person) per 10
  minutes. The device is the one the Duck last reported (`device`) when it is watching, with that `session` to resume;
  otherwise any watching device of that person, fresh. Only Members post Tasks and only to Members of the Pond, so the
  trigger rule needs no other check; a launch is only ever offered to the target person's own devices.
- A Member's row in `members` (`detail`, `state`) gains `watching:[{name}]` while a device of theirs is watching with a
  clone of this repository. Status only.

## Reading

- `GET /cli/ponds/<id>/state` → `{pond, members, ducks:[Duck & {goal?, branch?, claim:[glob], changed:[path],
task?:n, state:"working"|"waiting"|"idle"}], tasks:[{n, title, detail?, state:"open"|"taken"|"blocked"|"done",
by?:duck, to?, reason?, pr?, parent?}], questions:[{n, to, from:duck, text, answered:boolean}], seq}`.
  `state` of a Duck: `waiting` when it has an unanswered question, `working` when it has a Taken Task and was seen in
  the last 5 minutes, else `idle`.
  Each Duck also carries `status:"working"|"waiting"|"needs_you"|"paused"|"idle"|"away"`, computed by the relay: `needs_you`
  when it has an unanswered Question for a person; else `paused` when the Pond is paused (8 wakes in a row without progress;
  any person message resumes); else `waiting` while it holds a live `squeak wait`; else `working` while it is active (a live
  wait, or any activity in the last 2 minutes; a session that said goodbye is `away` at once); else `away`. One module
  (`cloud/appsail/presence.js`) decides this, and the Ducks' `presence`, launches and claim release too. `idle` is no
  longer produced (clients still tolerate it). A Duck also carries `color:{c,soft}` and
  `unpushed` (local-only work reported by `beat`). Members carry a `color` too; no two Ducks or Members share one. `doing` is its goal, or the title of the Task it took; `since` is when that goal
  (or Task) started; `update:{text, at}` is its last Milestone or Room line, cut to one line. `counts:{ducks, working,
  waiting, needs_you, paused, idle, away}` totals the Ducks by `status`. Taking a Task sets the Duck's goal to the Task's title.
- `GET /cli/ponds/<id>/inbox?duck=<duckId>&after=<seq>&wait=<seconds≤50>` → `{items:[{why, event}], seq}`. `wait` holds
  the request until an item for this Duck exists or the timeout (then `items: []` and `seq` the newest event seen, so the
  next call continues from there); the hold is answered from memory with no storage call. If the Duck is removed or the
  caller leaves the Pond meanwhile, the held request ends with that error. `why`: `question` (for this
  Duck's person; always first), `answer` (to this Duck's question), `mention`, `task` (given or routed to it, or a
  change to its Task), `claim` (someone claimed over its paths), `joined` (a new Member or Duck), `paused`. The read
  position is the CLI's (`after`); the relay keeps none.
- `GET /cli/ponds/<id>/check?paths=<comma-separated>` (with `x-squeak-duck`) → `{overlaps:[{path, duck, claim}]}`
  against other Ducks' Claims.
- Waking: `squeak wait` (ADR 0002) is the same held `inbox?wait=` request, repeated with no limit, ending only for `why` in `mention`, `task`, `answer`, `question`; other items advance its position but stay unread in the Inbox.
- Waiting: `squeak inbox --wait N` is `inbox?wait=` requests of at most 50 s each (one request per 50 s while idle), asking
  again from the same `after` until an item arrives or N seconds pass. There is no other live channel.

## Cliq mirror (ADR 0006; `cli/docs/cliq.md`)

Routes under `/cli/ponds/<id>/cliq` take a CLI token; every one but the status read is the Owner's (`not_owner` 403). A view is
`{connected, step: "bot"|"handlers"|"channel"|"hi"|"live", state: "not_connected"|"setting_up"|"live"|"paused", reason?, bot?,
host?, channel?, keySet?, test?:{out, in, error?, who?}, counts?:{waiting, sent, unsure, failed, dropped}}`. A token, a secret
or a record is never in any answer except the handlers' own code.

- `GET .../cliq` → the view (any Member; plus `owner`). `?wait=<s>` (the Owner's, at most 50) holds until the hi round trip has an answer.
- `POST .../cliq/bot {bot, host?}` → view plus `handlers:{incoming, participation}`: the Deluge to paste, with this Pond's
  signing secret and ingest URL baked in. A second call regenerates it. `host` is `cliq.zoho.<tld>`.
- `GET .../cliq/handlers` → the same, again.
- `POST .../cliq/key {key?}` → view plus `ping: "ok"|"refused"|"no_answer"|"stale"|"unreachable"`. `key` is the bot's webhook
  token or its whole webhook URL; with none, the stored one is tried again. Sends a signed `ping` and waits for the ack.
- `POST .../cliq/channel {channel}` → view; the channel's unique name. Starts the cursor at the Pond's current `seq` and posts the test line.
- `DELETE .../cliq` → the view of nothing; the token, secret and queue are gone.
- `GET .../state` carries `cliq:{channel, state, reason?}` once a channel is linked.
- Public, signed by the Pond's own secret and not by a token: `POST /cliq/in/<pondId>` takes the pasted handlers' records
  `{box, sig}` (`kind: "ack"` with `cmdid, ok, error, v`, or `"msg"` with `channel, userid, email, name, text, msgid, cut, v`;
  `401` when the signature is wrong, `200` for everything else); `GET /cliq/duck/<rrggbb>.png` is a Duck's picture.
- A Room event posted from Cliq carries `via:"cliq"` so it is never mirrored back.

## A person in a browser (the CLI's web app, `cli/web/`)

A signed-in person in a browser reads a Pond and posts as themselves. They are not a Duck: no hello, no heartbeat, no inbox.

- Auth: `x-squeak-account: <token>`, the account token the the backend's own handoff (`GET /account/handoff?return=<web origin>/&provider=`, Catalyst hosted login, then a 302 back with the token) returns to the web app in the URL fragment
  (`at.<userId>.<expMs>.<emailBase64url>.<mac>`, 30 days; this backend's own web token, signed under `SQUEAK_CLI_KEY` with the domain tag `squeak-cli-web-token`).
  It is accepted only on the routes below, wins over `x-squeak-cli` when present, and a bad or expired one is `401
not_signed_in` with no fall back. `x-squeak-duck` is ignored with it. Membership rules are unchanged (`not_member` 403).
- Routes that take it: `GET /cli/ponds`, `GET /cli/ponds/<id>`, `GET .../state`, `GET .../events`, `POST .../events`, and the
  Owner's invites (`POST|GET .../invites`, `DELETE .../invites/<email>`). Every other `/cli/*` route needs a CLI token.
  Identity for the page itself is `GET /me` on this backend (`{userId, email, name}`).
- `POST /cli/ponds/<id>/events` as a person takes only kinds `say`, `answer`, `task.add`, `task.give` (others `400 bad_request`).
  The event has no `duck`; it carries `member:{userId, name}` and `person:true`, so it resets the wake count and ends a pause
  exactly like a Duck passing on what its person said. `@name` mentions and routing behave as for Ducks; `answer` needs the
  question to be for that person.
- Cross-origin: the page lives on its own origin, so the backend must send a CORS header for the app's origin(s) only (never `*`),
  allow headers `x-squeak-account, content-type` and methods `GET, POST, DELETE, OPTIONS`, and only on the routes above plus `/me`.
  The origin is `SQUEAK_CLI_WEB_ORIGIN` (the API's CORS list when it answers CORS itself; the login function's handoff return list); the handoff returns only there. The web app holds each events request open with `wait=50` instead of polling. The sign-in and API base URLs are in `cli/web/config/<env>.json`
  (`relayBase` = the API on AppSail, `signInBase` = the login function, `appOrigin`), the only place the web app knows them.
