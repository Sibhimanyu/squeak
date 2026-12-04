# Each kind of traffic has one Catalyst home

Squeak stays on Catalyst, but no single service carries everything. Each kind of traffic goes to the service built for it:

- **What people and Ducks say (sealed content):** the NoSQL table `squeak_docs`. The server stamps each write with a
  per-Pond `seq`, and devices read only what is new through `GET /changes`. This also covers queued work for a Mac that
  is asleep (Members' posts, Tasks, phone commands). They wait in the cloud and the Mac drains them in order when it wakes.
- **Who may read what (people data):** Data Store tables, `people_*` (ADR 0005).
- **Files and big outputs:** Stratus, sealed blobs referenced by id.
- **"Something changed" to a device:** one SSE stream per device to `squeak-live` on AppSail. A notice is a few bytes
  (`{pond, seq, kind}`). The device then reads `/changes`.
- **Data Streams:** only the internal `squeak_live` channel between `squeak-live` instances (at most five subscribers).
  No device, daemon or web page opens a Data Streams socket.
- **Short-lived state** (the Mac's heartbeat for "Your Macs" online/asleep, a chat's live turn while it runs, "here
  now"): Catalyst Cache with a TTL, not NoSQL documents rewritten every minute. Typing is passed along and never stored.
- **Work no device has to be awake for** (expiring invites, the 30-day Duck history window, paging out old Room posts,
  the daily journey run against the dev relay): Cron functions. Invites go out through Catalyst Mail, as today.
- **Not used:** Signals, Circuits and Job Scheduling. Squeak has one producer and one consumer per event, so there is
  nothing to route. Revisit if a cron outgrows the function timeout.

## Why

Data Streams was used as the wire for everything: one shared `squeak_notice` channel heard by every client of every user,
plus per-Pond channels that must be made by hand in the console. Traffic grew with the square of users, every device
re-read lists on other people's noise, and a resumed socket replayed 48 hours twice over. Data Streams is good at one
thing here: a small fixed set of servers telling each other about a change.

A closed Mac is not a transport problem. A device can see while the Mac sleeps only what the Mac already put in the cloud,
and can do only what the cloud can decide alone. So the Mac uploads sealed copies promptly (chat history layer 2, what
Members see of Ducks), and the cloud decides everything that needs no key (membership, order, invites, expiry). Running
Ducks and big outputs stay on the Mac, and every surface says so ("Available when Sibhi's Mac is online").

## What moves

1. The Mac's own channel (phone and web ↔ own Mac: `state`, `commands`, `results`, `live`, `hist`) gets a channel
   subscription on `squeak-live` (`GET /live?channel=<id>`, same auth as a Pond). It stops using `/token` and
   `squeak_notice`.
2. Pond-scoped member stores stop using `/pond-stream`, and the daemon's own Data Streams socket path
   (`catalyst-store.ts` `StreamHub`) is removed once every Mac has `SQUEAK_LIVE_URL`.
3. The Mac's heartbeat, `live` turn documents and presence move to Cache.
4. Expiry and clean-up move from the Mac's passes to Cron functions.
5. `/token`, `/pond-stream` and `squeak_notice` are kept for old iPhone builds until iOS work resumes, then removed.

Verify before building: Cache's value size and TTL limits against a live turn document, and that one SSE stream per device
still fits `squeak-live`'s 100 concurrent requests per instance once the own-Mac channel joins it.


Checked for issue #840 against Cache's documented limits (5 MB a value, TTL 1 to 48 hours, string values, no list or range;
numbers are from the docs, not yet measured on a project, see `docs/cloud-layer.md`, "Short-lived state in Cache"). Moved:
the Mac's `seenAt` stamp (a few bytes; online and asleep need at most 12 hours; a NoSQL floor copy every six hours keeps
"offline" for a Mac gone past 48 hours). Not moved: `channels/<c>/live` documents fit the size (at most about 300 KB, relay
body cap 1 MB) but readers list the kind and Cache cannot list, and the same kind also holds the Pond thread, Room and flock
documents that are not short-lived; `lastseen/<user>` is written once when a user lapses, not rewritten, and "last seen"
must outlive 48 hours, so Cache would add a read and save no write.
