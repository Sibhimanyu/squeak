# The CLI backend uses Catalyst sparingly: one AppSail server, memory first, long-poll for waiting

The CLI backend is one long-running Node server on Catalyst AppSail, with at most one instance. Each Pond lives in that
process's memory; NoSQL (`squeak_docs`, keys `pk` and `doc`) holds it only so it survives a restart. Waiting is a held
request (long-poll), not a poll.

**Why.** The shared dev project hit "Concurrency limit reached for the feature COMPONENT" (HTTP 429) so badly that the
Catalyst console itself stopped working. The cause was ours: every waiting Duck asked `inbox` every 5 seconds and the web app
asked `events` every 4 seconds, and each of those requests read the Pond's rows and folded its whole event log from storage.
One idle Duck cost dozens of storage calls a minute, so a few people were enough to saturate the limit. Catalyst's limit is
on concurrent component calls, not bytes, so the fix is to make calls rare, not small.

## The design

- **AppSail, one instance.** One process is the single writer of every Pond, so event order needs no transactions and no
  sequence-number rows (the old `feed/` insert-race is gone). Scale-out later means partitioning Ponds across instances;
  not now. The server listens on `X_ZOHO_CATALYST_LISTEN_PORT`, answers `/health`, and sets no server request timeout.
- **The function stays, thinly.** `squeak_cli` keeps only `GET|POST /approve` and `GET /account/handoff`. They need
  Catalyst's hosted login and the browser's session cookie, and cookies do not cross Catalyst host patterns
  (`*.catalystserverless.in` vs `*.catalystappsail.in`). The cookie lookup is proven on the function origin and not on
  AppSail's (the app relay's own cutover notes the same open question). The function holds no state and makes no storage
  call: it proves who the person is, then makes three HMAC-signed calls to the API (`/internal/*`, under `SQUEAK_CLI_KEY`,
  60 s window): a sign-in's code, "this person approves it", "give this person a web token". Everything else is AppSail.
  If hosted login is later proven on AppSail's origin, delete the function and serve those two routes there.
- **Waiting is a long-poll.** `GET .../inbox?duck=&after=&wait=50` and `GET .../events?after=&wait=50` are held until
  something new or the timeout, answered from memory: zero storage calls while waiting. `inbox --wait` and the web app make
  one request per at most 50 s instead of one per 4 to 5 s.
- **NoSQL: one log, one state item.** Per Pond, `ev/<pondId>` holds the append-only event log (one item per event) and
  `pond/<pondId>` holds ONE current-state item: meta, Members, invites, Tasks, Board, questions, counters, `seq`, presence and
  the newest 40 events. A write is the events inserted in one call plus the state item in one call (2). Everything a command
  produces (a claim and its overlap line, a post and the pause it triggers) is one write. Reads come from memory; after a
  restart a Pond loads from its state item on first touch (1 read), never by folding the log. The log is read only for history
  older than the state item's tail (a web page opening on an old Room).
- **People and invites** are NoSQL items too: `user/<id>` (name, email, the Ponds they are in, with role, name and remote, so
  the Ponds list needs no Pond read), `invite/<email>` (invites waiting for an address) and `remote/<hash>` (the Ponds of one
  repository, so "this invite is for another address" still works). No Data Store tables, so no console schema steps.
- **Presence stays in memory.** Heartbeats and lastSeen are memory; they ride along on the next write and are flushed into the
  state item at most once a minute per Pond. "Away", the 24-hour auto-goodbye and invite expiry are computed on read. No
  crons. A restart can lose up to a minute of presence, which only makes a Duck look a little more away.
- **Sign-in requests** (10 minutes, polled by the CLI) live in memory too. A restart means starting sign-in again.
- **Tokens stay HMAC** under `SQUEAK_CLI_KEY` (no storage). Mail is only for invites. No Data Streams, Cache, Stratus or crons.
- **Guard rails.** At most 8 storage calls in flight; the 9th is refused at once with `503 busy` and `Retry-After: 2`, never
  queued and never retried inside the request. A missing table is `503 store_missing` with the real error in the log. The CLI
  retries `busy` three times with exponential backoff and jitter.

## What it costs

Idle Duck waiting: 1 request per at most 50 s, 0 storage calls (before: 12 requests a minute, dozens of storage calls).
A Room line, Task change or claim: 2 storage calls. Heartbeat: 0 (memory). Presence flush: 1 per active Pond per minute.
Membership changes (create, invite, join, remove) are 3 to 4 calls and rare. Cold start: 1 read per Pond and per person touched.

## What we gave up

A crash between the log insert and the state write leaves a log row the next write overwrites; a crash loses nothing the
state item already holds. A process restart loses pending sign-ins and up to a minute of presence. A Pond's state item holds
all its Tasks, so a Pond with a very long history will need old done Tasks moved out. One instance is a single point of
failure; a deploy or restart is a few seconds of 503 that the CLI backs off from.

## Before the first deploy (console steps, project `squeak-cli`)

1. NoSQL table `squeak_docs` in Development, partition key `pk` (string), sort key `doc` (string). NoSQL tables are per
   environment. `GET <api>/health` says `store_missing` until it exists.
2. Authentication (hosted login) enabled, with the providers wanted, and the web app's origin among the authorized domains
   (also what lets the browser call AppSail: the gateway answers CORS from that list; if it does not for AppSail, set
   `SQUEAK_CLI_CORS=1` on the service).
3. Mail: the sender address verified (Cloud Scale > Mail), for invite emails.
4. AppSail service `squeak-cli-api`: after the first deploy, set Instances to min 1, max 1 (Configuration), and confirm the URL
   in `cli/cloud/target.json` (`apiUrl`); if it differs, run `node cli/cloud/set-target.mjs ...`.
