# Squeak in Zoho Cliq

Squeak can post every push card to a Cliq bot, and — once the pieces below
are in place — take commands, button taps and replies back from it.

## How it works

Cliq cannot call the Mac: button taps, messages and forms run _handlers_
(Deluge scripts) on Zoho's servers, and the Mac sits behind NAT on loopback.
A managed Zoho org also refuses a personal Self Client (`oauth_app_blocked`,
seen on zohocorp), so the Mac cannot read a Cliq database with OAuth. Handlers
can still post _out_, so they write to Squeak's cloud relay and the Mac reads
it from there:

```
card ──► bot /message ──► you tap / reply / type
                               │
             bot handler (Deluge) signs the record, posts it
                               ▼
              Squeak's relay: channels/<relay id>/cliq
                               │
      Squeak streams it, verifies, deletes each record, then acts
```

### Setting up from the Mac app

Settings › Extensions › Zoho Cliq › Replies shows the three handlers as steps with a Copy button each, the place to paste
it, and a check that ticks when the first signed tap arrives. The daemon serves them on the token-gated
`GET /control/cliq/handlers` (`{ blocks, relayReady, lastTapAt?, inbox }`; the code holds the signing secret, so it
is never logged and carries no CORS header) and `POST /control/cliq/handlers/regenerate`, which does what
`--rotate` does except it keeps the write-only Cliq key, so no cloud deploy
is needed; `needsRelayDeploy` is true only when this run had to make the key. The daemon restarts afterwards to
verify with the new secret. `lastTapAt` is stored in `cliq-state.json` when a signed record from the owner is read.

### The relay

The handlers post to the Squeak relay, and Squeak reads
the relay through the daemon's cloud store:

```
bot handler (Deluge) ──PUT {doc:{box,sig,at}}, header x-squeak-cliq──►
   <relay>/doc?path=channels/<SQUEAK_CLIQ_RELAY_ID>/cliq/<64-hex id>
                               │  (answers 200 {"ok":true}; Data Streams notice)
      Squeak watches channels/<relay id>/cliq, lists, verifies, deletes
```

- `cliq` is a relay kind (`kinds.json`); the relay id (43 characters) is the
  channel id. The document id is a keyed hash over the record and the time.
  The relay has no sweeper: Squeak deletes every record it lists, bad ones
  unread.
- **On Squeak's hosted cloud each Mac has its own Cliq key and nothing is set on the relay.** The daemon makes a random
  ingest token and registers it with `POST /account/macs/cliq-token {channel, token}` (the Mac's own `x-squeak-mac-key`);
  the relay keeps only its SHA-256, bound to that relay id and the Mac's account. A handler's post to
  `channels/<id>/cliq` is accepted when `x-squeak-cliq` matches that channel's token (constant-time compare of the
  hashes), counted against the account's daily request and byte limits. The key is saved in `.env` as
  `SQUEAK_CLIQ_KEY` with `SQUEAK_CLIQ_KEY_FOR=<relay id>` (the id it was registered for); registration happens when
  the page opens, on Regenerate, and on Retry (`POST /control/cliq/handlers/retry`); the view's `automatic` is true and
  `registerError` carries a fixed sentence when it failed. The old shared `CLIQ_KEY` still works for handlers already
  pasted (TODO: remove 2027-03-01).
- **The handlers carry only a write-only Cliq key** (`x-squeak-cliq`), never
  the relay key. The relay accepts it for one thing: `PUT /doc` on
  `channels/<id>/cliq/<doc>`. Any other route, kind or method with that
  header is a bare 401, so a leaked handler can add junk Cliq records (each
  fails the HMAC and is deleted) but cannot read, list or delete anything.
  The Mac keeps using the full relay key.
- After moving an older install to the hosted relay, copy the new handlers from **Replies** and paste all three into Cliq.

- **Cards go out** through the bot's `/message` endpoint with the webhook
  token (`SQUEAK_CLIQ_WEBHOOK_URL`). Not `/incoming`: that runs the bot's
  incoming-webhook handler, and with none written it answers 200 with the
  subscriber list and shows nothing.
- **The relay is an untrusted pipe.** A handler can only create a `{box, sig, at}` record under a relay id of 32+
  random characters; Squeak reads and deletes it. Each `box` carries an HMAC-SHA256 from
  a secret that exists only in Squeak's `.env` and the three handlers; the
  Mac deletes anything unsigned, altered or already seen (`cliq_seen`, `CliqStore`)
  without reading it. Unlike the phone channel the text is not encrypted, so
  a command remains on the relay until Squeak deletes it.
- **Each card's message id is kept** (`cliq_card` in Squeak's state db, owned by `CliqStore`, `src/cliq/cliq-store.ts`,
  from `sync_message: true`) with the session it answers and a hash of the
  turn it was about. A tap or a reply names the card it came from, never a
  session guessed from loose text.
- **A record runs at most once.** It is deleted before it is acted on; one
  that cannot be deleted waits for the next poll.
- **Every action is checked** before anything is typed:
  the record's user id must be `SQUEAK_CLIQ_OWNER_ID`; it must be under ten
  minutes old; the card must be one Squeak posted; and the chat's newest turn
  must still be the one on the card — a tap on an old card cannot answer a
  newer question. Then the same replier as Telegram and the Mac window runs,
  with the same busy rules: a working or blocked Conductor chat is refused,
  a terminal agent is only typed into at an empty prompt.
- The Message handler refuses a message over 4000 characters in Cliq rather than cut it short. The Participation handler
  forwards the first 4000 and marks the record `truncated:true` (the relay's record size limit is not documented, so it
  is not raised).
- Handler version 5 (not yet pasted): a `delete` op, `DELETE /chats/<chat>/messages/<encodeUrl(id)>` through the
  connection (scope `Messages.DELETE`; the owner must reconnect the connection for it). **Untested live**: no live delete
  probe has run, and whether the connection may delete the bot's own messages is unknown. The Participation handler also
  forwards any operation other than added, message_sent, message_edited and message_deleted as a signed
  `{kind:"op-seen", operation}` record (no text, no ids); the daemon logs each name once (a probe for reaction events); the channel handles it quietly (no warning, no dead letter).
  A message the handler cut (`truncated:true`) is posted to the Room with " … (cut in Cliq)" after its text.
  The quote-reply id is `message.replied_message.id`, sent as `replytoid`.
- A Room post over 4000 characters goes to Cliq as consecutive posts (same sender, same thread) cut at paragraph and line
  boundaries. The first id addresses the post, and continuation ids are recorded for edits and deletes. @mentions use the Squeak directory (the Owner by the Room's name and
  Cliq id) plus people heard in the channel, kept in squeak.db (`cliq_people`) across restarts. A Member's post is named
  "<Squeak name> · via Squeak" with their Squeak picture when the host supplies a public https one.

What Cliq can do:

- Tap **A**, **B** or **C** to answer with that letter.
- Use **Reply** or reply to the card to send text. **Full message** shows the agent's full last message.
- Ask a question in plain words. To send an instruction, type “tell <chat> to …” and confirm the card.
- Type `radar` to see what is running, `snooze` or `unmute` to manage alerts, or `hooks` and `help` for wiring and help. These words run the same code as Telegram's slash commands (`src/channels/commands.ts`); a leading slash is optional here.

### Chatting

Anything that is not a quick command goes to `fleet/assistant.ts`, which
asks the Mac's own `claude` (Haiku, the user's login, no API key) with a
summary of every active session: state, what it is doing now, its last
message clipped to 1500 characters, what changed on disk. About six seconds
an answer. The CLI runs with no tools, no MCP servers, no settings files (so
no hooks fire — including Squeak's own), and no saved session, so it can
only write an answer and never appears on the radar itself.

It never types into an agent. When you ask it to tell one something, it
proposes the session and the text; Squeak decides whether that session can
take a message now (`canTakeMessageNow`: not working, not on an approval,
not a Conductor chat holding its own question) and if so posts a card with
**Send** / **Cancel**. The text waits in `cliq_pending` and is taken — read
and deleted in one step — by the first Send, which then passes every check
a card's button does, including the turn check against the moment it was
proposed. Session content is fenced off as data in the prompt; the worst a
message planted in an agent's output can do is get a wrong proposal shown to
you, which you do not send.

Cards for sessions that cannot be answered (a blocked Conductor chat, an
agent waiting on an approval) carry no buttons, same as Telegram.

## Setup

Replace `cliq.zoho.in` / `accounts.zoho.in` / `api-console.zoho.in` with your
own data centre's hosts (`.com`, `.eu`, …) throughout.

### 1. The bot and its webhook token (one-way)

1. Cliq → **Integrations → Bots → Create Bot**, access level _Personal_.
   Subscribe to it.
2. **Integrations → Webhook Tokens → Generate New Token.**
3. In Squeak's `.env`:
   ```
   SQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/<bot-unique-name>/message?zapikey=<token>
   ```
   The bot's unique name is in its **API Endpoint**.

That alone gives you cards. The rest makes them answerable.

### 2. The relay

Answerable Cliq commands and replies need the Mac signed in to Squeak (Settings › You › Account): the hosted relay is
what the handlers post to. One-way cards work without it.

Open Settings › Extensions › Zoho Cliq › Replies. The daemon makes the relay id, signing secret and this Mac's own Cliq key and
fills them into the three handlers. Copy them from this page after the key is registered. The terminal command
`squeak cliq-relay` can write handlers to `Application Support/squeak/cliq-handlers.txt` (0600). Open the Mac app's
Zoho Cliq page to register a key generated that way.

Add who may act, to `.env`:

```
SQUEAK_CLIQ_OWNER_ID=<your Zoho user id>
SQUEAK_CLIQ_OWNER_EMAIL=<your Cliq login email>
```

Your user id is the number the bot's `/message` call returns in `user_ids`.

### 3. The three handlers

Paste each block where its heading says (the app shows the same three):

- **Bots → Squeak → Edit Handlers → Message handler** — replace the sample
  code Cliq starts every bot with (the "Messaging me for the first time?"
  replies).
- **Integrations → Functions → Create**, name `squeakbutton`, type
  **Button** — every card button runs it; Reply opens a form.
- **Integrations → Functions → Create**, name `squeakreply`, type **Form** —
  the Reply form's Send.

Each builds a record, signs it with `zoho.encryption.hmacsha256(secret,
box, "hex")`, and posts it with `invokeurl`. No Cliq connection is needed:
the relay accepts the post, and the signature is what Squeak verifies.

### 4. Restart Squeak

The app restarts the daemon for you after Regenerate. From a terminal, run
`launchctl kickstart -k gui/$(id -u)/com.squeak.daemon`. Type `radar` to the bot: the relay usually
answers within a second. `grep -i cliq ~/Library/Logs/squeak/squeak.log` shows any failure.

## Setup wizard (Settings > Extensions > Zoho Cliq)

One guided flow, one task per screen, replaces the separate Owner, Bot logo, Replies and Room in Cliq cards. Nine steps in a
fixed order: Welcome, Your Cliq (data centre), Create the bot, Bot settings (the two ticks), Webhook token, Connection,
Handlers (five pieces, one per sub-step: message, incoming, participation, button, reply), Is this you?, Done. The daemon
owns all of it (`src/cliq/wizard.ts`): `GET /control/cliq/wizard` is the one view (`step` = the first step not done, `piece` =
the first piece to do, `steps`, pieces with their code, real `lines` and copy, `connection`, who said hi, `status` rows for
Done) and POST actions under `/control/cliq/wizard/` (`start`, `host`, `bot`, `bot-settings`, `token`, `connection`, `owner`,
`disconnect`, `check`; `pond/link`, `pond/unlink` and `ponds/skip` stay for old clients, `ponds/skip` is a no-op) each answer
the new view. The Mac keeps its own place (Back, Continue) but never goes past the daemon's `step`. Ponds are linked from
the Pond's side-rail Cliq tool (`/control/cliq/pond/*`), not here; the Done screen says so. The Mac's fixtures are real views,
written by `src/cliq/wizard.test.ts` into `macos/Tests/SqueakMacCoreTests/Fixtures/cliq-wizard/`.

- The connection step is verified for real: a signed `ping` through the Incoming webhook handler (op `ping` answers
  `connection: true` when the squeakmirror connection works; the result comes back by the relay). It needs no owner, runs
  only once the handler has been heard, at most every 10 s while the connection or code step is open (60 s on Done), and
  never two at once. Before the handler is pasted the view says `connection.waitingForCode`; Continue then posts
  `connection {later: true}` so the order does not deadlock, and the first ping that succeeds later marks it verified.
- Remove in Settings > Extensions goes through `POST /control/cliq/wizard/disconnect` (webhook, owner and Pond links go; the
  relay id and secret stay, so handlers already pasted stay valid on a re-setup), after a confirm dialog.
- The webhook address is built by the daemon from the data centre and the bot's unique name; the person pastes only the
  token. State (data centre, bot name, which piece was heard when, who said hi) is `cliq-wizard.json` (0600). An install
  made before the wizard gets a state of "everything done" the first time the view is read.
- Each piece says who it is: every record the generated Deluge posts carries `src` (`message`, `participation`,
  `squeakbutton`, `squeakreply`, `incoming`). A record from a handler pasted before `src` existed counts by its kind. The
  Incoming Webhook handler also answers a signed `hello` (no Cliq connection needed): over the HTTP return, and as a signed
  `result` record with `src: incoming`, so it ticks even when the return does not reach the caller (docs above).
- Before an owner is confirmed the daemon still reads the relay (`cliqRelay` in the config: relay id and secret alone), and
  every record goes to the wizard first (`CliqChannel.setup.onSeen`): it ticks the piece, remembers who said hi, and keeps
  the record away from the card paths. The Message handler carries the sender's email and surname; the Yes button saves
  `SQUEAK_CLIQ_OWNER_ID` from the signed record's id (never from the request, never from the email alone) and restarts.
- The Button and Reply functions tick from a setup test card (a webhook post with two buttons, `setup-test` and Reply) the
  daemon sends once the Message handler is heard, at most every 90 s. The Participation handler ticks when the bot is
  added to a channel or hears one; Cliq has no earlier event for it, so it does not gate the handlers (the person may skip it forward).
- Handler version 5: an Owner as-you `send` that starts a thread puts `thread_message_id` (it posted top level before); if Cliq
  refuses the as-you thread post, the handler retries once as the bot in the SAME thread and answers `fallback:true`, and
  refuses if that fails too (never top level). New `history` op: `chat` (CT\_...), `fromtime` (epoch ms), optional `totime`, optional `limit`
  (default and cap 100) -> `GET /chats/<chat>/messages?fromtime=&limit=`, answered as `history` rows (`parseHistory`,
  `HISTORY_OP` in `cliq-bridge.ts`, with `reply_to_id` and `truncated`), plus `discover` (unique channel name) ->
  `GET /chats/<chat>/threads` (falling back to `GET /channels/<id>/threads`, scope `ZohoCliq.Chats.READ`), answered as
  `history_threads` (`chat_id`, `thread_message_id`) and `history_next_token`. `edit` URL-encodes the message id (`encodeUrl`; Cliq's raw id has a space). The
  squeakbutton and squeakreply records carry an explicit `v`, so the wizard shows every piece stale at v4 until re-pasted.
- Handler version 5 also puts `v` and `cmdid` (the command id) in every result body, and `repair` reads the channel's
  thread mode back (`GET /channels/<id>`, `config.reply_mode`, UNCONFIRMED live) as `threads_on`. A wait is matched by
  command id only. Fix answers in order: "Cliq refused: <error>", "out of date (v<n>)", "missing <field>"; it logs the
  answer's key names and `v`. An as-you post sends the Owner's `name`/`image` too: the Deluge ignores them on the as-you
  path and uses them only for the thread fallback.
- `create-channel` and `repair` (handler version 3) add the bot to the channel and turn threads on, and report `bot_added`
  and `threads` (shown per linked Pond; the Pond popout's Fix button sends `repair`). Both are from Cliq's REST v2 docs,
  not yet run live (verify on the first real create): `POST /api/v2/bots/<bot>/associate {channel_unique_name}`
  (`Channels.UPDATE`, 204) and `PUT /api/v2/channels/<channel id> {config:{reply_mode:"threads"}}` (`Channels.UPDATE`).
  v2 names the key `config` (v3 says `configurations`, which v2 ignores: why threads stayed off). The channel id (`P...`)
  is read from the create answer, else found in `GET /api/v2/channels?limit=100` by unique name. No new scope.
- The host's mirror follows Cliq's settings without a host restart (`manageRoomMirrors`, src/squeak/room-mirrors.ts): it
  re-reads the env file on `{kind:"reload"}` (sent by the daemon at start and after a Pond is linked), on a status ask
  and before each inbound message, starting, restarting (changed secret/owner) or stopping the mirror.
- Fix in this change: the generated Incoming Webhook handler had a stray duplicate of the `line`/`card` block after its
  closing brace (a Deluge syntax error); it is gone.

## Room mirror (owner-only; a Pond is mirrored only once linked)

A Pond's Room can be mirrored two ways into a private Cliq channel. The core is `src/mirror/`; the Cliq side is
`src/cliq/cliq-bridge.ts`, `cliq-mirror-adapter.ts`, `cliq-mirror.ts` and `cliq-mirror-cli.ts`. The mirror runs in the
session host (that is where the Room lives), started by `src/squeak/room-mirrors.ts` when Cliq's two-way settings are
present. It reads bindings per post, so a Pond linked later needs no restart; a Pond with no binding is never mirrored,
and an install with no Cliq settings builds nothing. Only the Owner (`SQUEAK_CLIQ_OWNER_ID`) is heard from Cliq; anyone
else is not linked, and one line is logged.

How it works, in short:

- The Mac cannot run Deluge and has no OAuth. It POSTs a signed command (`{box, sig}`, the same HMAC as the other
  handlers) to the bot's Incoming Webhook (`.../bots/<bot>/incoming?zapikey=`, made from the one-way webhook URL). The
  handler does the Cliq work: post a line or card through Cliq's REST message API (`op: "send"`, through the connection,
  scope `Webhooks.CREATE`; with `sync_message` Cliq returns the message's id, so no read-back), edit a card, create the
  private channel (with `config.reply_mode: "threads"`, retried without it if Cliq refuses), and read the
  channel's last five messages only for a post that gave no id. A handler pasted before `send` existed answers a bare
  ok; the Mac then sends the old `line`/`card` op, so an old paste keeps working without threads or ids.
- Threads (probe, `.context/room-mirror/probe-results.md`): a Room reply goes under its root's Cliq message
  (`thread_message_id` on the channel post; the bot then owns the thread). Once a thread's own chat is known
  (`CT_<channel>-T-<n>`) posts go to `chats/<thread chat>/message`. The chat is learned from the first message inside the
  thread that the Participation handler reports (`chattype: "thread"`, `parentchatid` = the channel's chat, `title` =
  the text of the message it opened on). A thread started in Cliq is told by the id of the message it was opened on (`parentmessageid` on the
  Participation record, `parent_message_id` in history rows), looked up in `mirror_thread` and `mirror_message`; only when
  Cliq gives no parent id is it matched by that title against the Pond's newest
  sixty mirrored posts (`mirror_thread` in the state db); no match posts the message as a main-Room line. The channel
  needs threads on: new channels ask for it, an older one needs "use only threads" turned on in its settings.
- A Duck's or Member's chat line is sent once and never edited, because an edit drops the custom sender. When the Room
  edits one, the new text goes as a reply in that line's thread, "Edited: <text>", from the same sender, once per edit
  version (an Owner line, posted through the connection, is edited in place). A line the Room deletes is deleted in Cliq
  (the `delete` op, queued in the same lane). A milestone card goes out as the bot ("Squeak", the Duck's name on its first
  line) and is edited in place. A post Cliq refuses for good (a 4xx other than 401/403/404/408/429, or `bot_not_member`,
  `channel_not_exists`, `extra_param_found`, or the handler's "Cliq refused the ... post") goes to the dead letters; a
  transport failure, a 5xx, 408 and 429 are retried.
- The Participation handler forwards each channel message as a signed `room` record to the relay. The daemon's inbox
  verifies it and passes it to the host (`POST /native/mirror/inbound`), which finds the Pond by the channel's chat id.
  Message ids are kept in one form (`1796628054042_22806560652`; `%20`, space and underscore are the same id).
- Offline catch-up. A Mac that was off or offline hears what was said meanwhile when it reconnects. `room` records (new,
  edited, deleted, thread) are accepted up to 7 days old (`ROOM_MAX_AGE_MS`, `cliq-mirror.ts`), applied oldest first (the
  inbox sorts by the record's Cliq time; a message comes before its own edit), and each Room post keeps the Cliq time as
  its `at` (the Room's own post time field; no marker text). Taps, card replies and the Connect answer keep the
  10-minute limit. Replays: the signature is remembered 8 days, and the post id comes from the Cliq message id.
- Outbound posts and edits wait in the durable `mirror_outbox` and go out per Pond in order. A waiting edit merges into
  its queued post or updates the same delivery after the first send. A retry waits 30 s, doubling to 30 min. After
  seven days the send moves to the dead letters with a reason. Each delivered part keeps the text and buttons sent so
  reconcile can compare what Cliq's history exposes. Cliq's not-found answer to an edit causes the part to be re-posted.
- An outbound Room quote sends Cliq's documented [`reply_to` field](https://www.zoho.com/cliq/help/restapi/v2/messages/)
  with the quoted post's mapped id. If Cliq refuses the quote in a threaded conversation, the reply goes into the
  quoted post's thread. Not yet verified against live Cliq.
- Task progress uses one Squeak card per Task in the channel, updated at most once every 30 seconds from the work-card
  projection. It shows the current step, Ducklings and files as available. A blocked Need also gets its own line.
- The refreshed version-5 Incoming Webhook handler carries buttons on bridge posts and edits, and returns a refusal
  code when Cliq provides one. Install that handler again to pick up the changes.

Setting it up from the Mac app (Settings, Extensions, Zoho Cliq, Room in Cliq). The daemon computes the steps and the
text to copy (`src/cliq/mirror-setup.ts`, `GET /control/cliq/mirror`); the screen only draws them, each with a Copy
button. The owner does this once:

1. The bot's webhook and your Zoho user id are saved (the cards setup above). The step ticks by itself.
2. In Cliq open Bots, Squeak, Edit Bot and tick "Allow users to add this bot to any channel", Send messages, Listen to
   messages and Auto-follow threads. Cliq cannot be asked whether this was done, so the step ticks when the bot first
   hears a channel (a message, or being added to one).
3. In Cliq make a connection: Integrations, Connections, Create, Default Services, Zoho Cliq, named `squeakmirror`
   (another name goes in `SQUEAK_CLIQ_MIRROR_CONNECTION`), scopes Channels.CREATE, Channels.READ, Channels.UPDATE,
   Chats.READ (`ZohoCliq.Chats.READ`, new in v5: thread discovery in `history`; reconnect the connection to add it),
   Messages.READ, Messages.UPDATE, Messages.DELETE (new in v5: the `delete` op; reconnect the connection to add it), Webhooks.CREATE (new: posts with ids and threads; add it to an existing connection and
   reconnect it, then paste handler 1 again). Connect it with your own account. The step ticks when Check finds it working.
4. Paste handler 1 into Bots, Squeak, Edit Handlers, Incoming Webhook Handler, and handler 2 into the Participation
   Handler (both replace everything). Press Check: the app sends a signed `ping`, the handler answers, and the step
   ticks. The answer also says whether one call through the connection worked (`GET /api/v2/channels?limit=1`).
5. Pick a Pond under Link a Pond. Squeak makes a private channel for it ("Channel <name> created") and records the
   link and adds the bot (if Cliq refuses, add it from the bot's profile, Add to channel; the popout's Fix retries). The row says "The bot is in the
   channel" once the Participation handler reports it. Unlink stops mirroring and drops the link; it does not delete the
   Cliq channel.

The same by command line: `squeak cliq-mirror handlers` writes `cliq-mirror-handlers.txt` (0600), `squeak cliq-mirror
bind <pondId>` links a Pond, `squeak cliq-mirror status` lists them.

The routes are token-gated with no CORS header: `GET /control/cliq/mirror` (steps with their copy texts, the connection
name and scopes, linked Ponds newest first, the Ponds that can be linked, the last Check, whether the host's mirror is
running), `POST .../check`, `POST .../bind` and `POST .../unbind` with `{pondId}`. The handler code holds the signing
secret and is never logged. State the Cliq side cannot be asked for (the bot was heard, the last Check) is kept in
`cliq-mirror-state.json` in the support folder.

Optional: `SQUEAK_CLIQ_MIRROR_IMAGE` is a public https picture for Duck lines that carry none.

Proven live 2026-12-08: the Incoming Webhook endpoint never returns the handler's `return` to the HTTP caller (always
200 `{"user_ids":[..]}`). Every command's result therefore comes back as a signed `kind:"result"` relay record that the
Mac waits for by command id (`RelayResultTransport`; the inbox is woken to poll at once). The handler stamps each record
with `v`, and every other piece stamps its own: see "The handler contract" below.

### The handler contract, the batch and the probe

- One module owns handler versions: `src/cliq/handler-contract.ts`. A piece's version is the first 12 hex of the sha256
  of its Deluge template (per-install values replaced by placeholders, both relay shapes hashed), so editing a template
  changes its version and no integer is bumped by hand. Every record a piece sends carries it as `v`. An older integer
  reads as `legacy-<n>` and never equals the expected one, so a handler pasted before this change reads stale until it
  is pasted again. The five pieces are message, incoming, participation, button and reply.
- What each piece last reported is `cliq-handler-contract.json` in the support dir: the daemon (which hears the relay
  records) writes it, the session host reads it by stat. The wizard, the Room mirror and the probe all ask it; nobody
  keeps a copy. A piece going current or stale logs one line.
- The gate: while the Incoming Webhook handler is not current, the Room mirror's Cliq lanes do not send (`ready()` is
  false). The durable outbox keeps everything. Hearing a current Incoming record resumes the lanes and reconciles; while
  stale the mirror sends a `hello` every 60 s so a fresh paste is noticed.
- One transport: every Cliq write is a signed command to the Incoming Webhook handler. The `line`, `card` and `recent`
  ops, the handler's `postToChannelAsBot` fallback and the adapter's read-back guessing (`findPosted`, `resolveId`,
  `pickMessageId`) are gone. A refused post is refused for good (dead letter). A post whose answer is lost (timeout, no id
  in the answer, a 5xx) is recorded as sent without an id and never posted twice: the delivery check reads the
  channel's history, adopts a message whose text matches and that the mirror has no id for, and posts again only once
  the history covers the post's time, 60 s have passed and it is still missing.
- The `batch` op: `ops` is a JSON string of up to 8 sub-commands (`send`, `edit`, `delete`, each with the single
  command's string fields; `buttons` stays a JSON string). The handler runs them in order, stops at the first refusal
  and answers `results:[{ok, message_id | error, fallback}]` in one relay result. The core batches only first sends of
  single-part posts, in queue order, and ends a batch before a post whose thread root or quote is another post of it. The
  adapter trims a batch to 24,000 characters of command. **The caps (`MAX_BATCH_OPS` 8, `MAX_BATCH_BOX_CHARS` 24,000) are
  guesses until `squeak cliq probe` has run; write the measured ones here.**
- The history op also reports `has_buttons` per message (informational).
- `squeak cliq probe` (Squeak must be running; it asks the daemon, never Cliq itself): lists each piece's contract state,
  posts a 3-post batch into a "Squeak probe" channel (the middle post a card with a button), reports the batch's accepted
  and result times, reads the history back, and waits up to 60 s for the owner to tap the button. Pass is the tap coming
  back; the exit code is 1 on failure.

Not probed, so unverified until the first live try:

- The Incoming Webhook handler's variable names (the generated text reads the payload as `body`) and `toMap()`. If Cliq
  names the payload differently, fix the first lines of handler 1. Every other Deluge form is one the 2026-12-07 probe
  ran (see `.context/room-mirror/probe-results.md`).
- The `ping` the Check sends is new and has not run against Cliq: whether a failed connection call is recognised by the
  absence of a `code` key in the answer (Cliq's error bodies carry `code` and `message`) is a guess. If Check says the
  connection does not work while it does, look at the `ping` branch of handler 1.
- The Participation handler's `added` operation (the bot added to a channel) was seen in the probe's sample, but its
  signed `joined` record has not been seen arriving; the step also ticks from the first message the bot hears.
- The REST post's answer (`message_id`, `sync_message`) and the thread posts match the 2026-12-08 probe; the create
  call's `configurations.reply_mode` is from the v3 channel docs and not run against v2. The handler's fallback (a
  refused post is refused for good and dead-lettered, never posted another way); a thread post with no scope is refused
  loudly too.
- An edit's empty response is treated as success. An error body with a code is reported to the mirror by the refreshed
  handler. Button changes through the refreshed handler have yet to be verified on live Cliq.

### Linking people ("Connect Squeak") and who posts as whom

Only the Owner is heard from Cliq without a link. Anyone else becomes one Squeak account like this, with no code to type:

1. The bot DMs a card (never in a channel) with a Connect button, to a Cliq user whose message in a mirrored channel
   came from someone not linked (once a person per day), or to anyone who types `connect` / `/squeak connect` to the
   bot. The daemon asks the relay for a ticket (`POST /account/cliq/ticket`, this Mac's key, for the channel it
   registered a Cliq token for): a single-use record valid five minutes naming the Cliq user, org, data centre and
   name. The button opens `<account origin>/cliq/connect?t=<ticket>`.
2. The page uses Catalyst sign-in and always shows a confirm screen leading with the Cliq name and organisation in large
   type and "Only continue if this is your own Cliq account." The Link press carries a CSRF token bound to the
   signed-in session and the ticket; it spends the ticket and makes a pending link.
3. The daemon sees the pending link (it polls the ticket's status while one is open) and asks in the same DM "Did you
   just connect Squeak as <email>? Yes / No". Only the same Cliq user's Yes within five minutes activates it (the relay
   checks the Cliq user id again); No or silence deletes it.
4. A message from a Cliq user is looked up on the relay (`POST /account/cliq/lookup`, cached a minute) and answered only
   for links made through this Mac's account. The host then reads the Pond's Member documents for that account id
   (`FlotillaService.memberForAccount`, never email) and `decide("post-room")` applies, so a Viewer or a person who left is
   refused. The Owner stays the fast path.
5. `unlink` or `/squeak unlink-me` to the bot removes the link from the Cliq side; Settings, Account, Linked accounts
   (`GET /control/cliq/links`, `POST /control/cliq/links/unlink {id}`) lists them with how each was verified, a
   history, and an Unlink for each. Re-linking a Cliq user to another account replaces the old link and both accounts'
   history says so.

The optional identity-only "Sign in with Zoho" check (a zuid match, for orgs that allow Zoho OAuth) is not built: zohocorp
blocks it, and every link says it was verified by "Signed in to Squeak, then confirmed in Cliq". The relay's records are in
`cloud/catalyst-relay/functions/squeak_relay/cliq-links.js` (partitions `cliq-link-nonces`, `cliq-links-pending`,
`cliq-links`, `cliq-user-links`, `cliq-audit`; the two short-lived ones are swept by `upkeep.js`). The message handler now
also writes the sender's `orgid` and `name`; an older pasted handler gets "ask the owner to paste the newer handlers".

Edits, deletes and mentions from Cliq: the Participation handler also forwards `message_edited` and `message_deleted`
(a `room` record with `action: "edited" | "deleted"`; a delete carries no text). Only a message that Squeak first heard
from Cliq (its Room post id starts `mx:cliq:`) is changed, only by its own author through the same account and
membership check as a post (a Viewer or an unlinked person changes nothing), and through the Room's own edit and delete
(`Room.editPost` / `deletePost`: the author only; a delete leaves a tombstone so replies keep their parent). A Cliq
`{@<user id>}` mention becomes the Room's `@Name` when Squeak has heard that person (else `@someone`); `@Duck` text is
unchanged. Unverified live: the exact fields Cliq sends for an edit and a delete (the handler reads the same
`data.message` as a new message), and the mention markup.

Who a Room post appears as in Cliq:

- The Owner's own messages: their real Cliq identity (the connection posts with no bot, `asUser`). That post is heard
  back by the Participation handler, so the adapter registers the expected echo before it sends and the service drops it
  (`EchoGuard`, spent once, two minutes). If the connection cannot post as the user, the bot posts under their name.
- A linked Member's messages: the bot, named "<Name> · via Squeak". A photo goes with it only when the host supplies a
  public https URL (`personAvatarUrl`; the relay's avatars are not public, so none is wired yet). A Cliq reply to that
  message lands in that person's Room thread, never on a Duck.
- `@Name` of a person heard in the channel becomes Cliq's `{@<user id>}` markup (from Cliq's docs, not yet seen working
  live); an unknown name stays plain.
- Extension point, not built: a later opt-in "Post as me in Cliq" for a Member through their own shared connection
  (`MirrorSender.self`).

## Limits

- The relay streams changes and polls once a minute as a safety net.
- A card's buttons stay visible after use (a message posted through the API
  cannot be edited from here); the turn check is what stops a second tap.
- More than three lettered options do not fit as buttons (Cliq's five-button
  limit, less Reply and Full message); reply with the letter instead.

## What Cliq can't mirror

The [Cliq parity matrix](cliq-parity.md) lists what works in each direction, remaining gaps and Cliq's platform limits.

- **Editing a Duck's or Member's line in place.** Cliq drops a message's custom sender (name and picture) when it is
  edited. The new text goes as an "Edited: …" reply in that line's thread, from the same sender. The Owner's own lines
  and Squeak's cards edit in place.
- **Read, unread and attention.** Cliq gives a bot no read state and lets no app set it, in either direction. Mentions
  and the Needs-you cards are how Cliq gets someone's attention.
- **Ducks in Cliq's @ picker.** Cliq's mention picker lists only Cliq users. "@Puddle" typed as text still reaches the
  Duck.
- **A "Make task" item on a message's menu.** Cliq has no message actions for this bot (no extensions). Saying "make it a
  task" in the channel or the thread does it.
- **More than four options on a question.** Cliq allows five buttons on a message; one is Reply. The rest stay in the
  Duck's line, and replying with the option's words picks it.
- **The Stage and a post's context** (the open file, artifact or diff). Cliq has no Stage; the post's words go through.
- **A file sent as a Duck.** Cliq's file upload refuses a custom sender. The file goes as the bot, with a Duck line
  beside it ("Puddle shared hi.txt").

## Notification settings

Which cards and quota alerts reach Cliq (and, separately, Telegram) is set in `notify-settings.json`, edited from the Mac app and the phone: mute, approvals, questions, stalls, quota, finishes (Conductor / all / off) and quiet hours. The filter is applied in `CliqChannel` itself, after the monitor's own rules, so a muted card still shows on the radar. See `docs/remote-channel.md`, "Notification settings".

## The bot's logo

Squeak cannot set it: the org blocks Zoho OAuth (`oauth_app_blocked`) and the bot has only a webhook, so there is no
API to call. Set it by hand:

1. In Cliq open **Bots & Tools** (the grid icon, or Profile > Bots & Tools) > **Bots**.
2. Hover the `squeak` bot and choose **Edit** (the pencil).
3. Click the bot's picture, upload the logo, crop to the circle, and **Save**.

Use `brand/logo/png/squeak-bot-avatar-640.jpg` from the repo (the same file is bundled at
`Squeak.app/Contents/Resources/daemon/brand/logo/png/squeak-bot-avatar-640.jpg`): the duck on Ink, already
centred so a circle crop keeps all of it.

## Per-Pond controls: the Pond rail's Cliq icon

All of Cliq's per-Pond controls live in one place: the Cliq popout on a Pond's side rail (and the tab it expands to).
Settings keeps only the one-time setup wizard. Nothing else in the app links, pauses or removes a Pond's channel.

- `/state.railAddons`: `[{ id, title, ready, ponds? }]`, the add-ons with a rail icon (`src/fleet/rail-addons.ts`: each
  module reports itself through a source, core hardcodes none). `ponds` absent means every Pond. Cliq appears once a bot
  webhook is saved (`cliqModule().railAddon()`); `ready` is true when the webhook, the owner's Zoho id and the relay secret
  are all saved. The Mac (`RailTool.cliq`, after the built-in tools, Pond pages only) draws one icon per entry it knows.
- `GET /control/cliq/pond?pondId=` (`src/cliq/pond-view.ts`): `{ pondId, setupDone, linked, paused, channelName, openUrl,
botInChannel, threadsOn, lastSyncAt, waitingToSend, people, status[{id,label,ok,fix}], error }`. `status` is worded by the
  daemon; `people` is empty until Squeak can tell cheaply; `openUrl` is `https://<cliq host>/channels/<unique name>`
  (not checked against a real org: Cliq's own deep link may need the org id). Actions, each answering the new view:
  `POST /control/cliq/pond/link {pondId}` (the wizard's `CliqMirrorSetup.bind`), `/pause {pondId, paused}` (the binding's
  `enabled` flag, which the Room mirror honours) and `/unlink {pondId}` (`CliqMirrorSetup.unbind`; the channel stays in
  Cliq). A failure's plain sentence stays in `error` until the next action. Token-gated, no CORS.
- Fixtures for the Mac: `macos/Tests/SqueakMacCoreTests/Fixtures/cliq-pond/*.json`, written by `pond-view.test.ts`
  (`UPDATE_FIXTURES=1`).

## Room cards and their buttons

A Suggested Task shows in the bound channel as one Squeak-sender card (title, "Carries N messages from A and B",
"Goes to: <Duck>" or "a new Duck") with Go, New Duck and Drop. The card is drawn from the daemon's live Suggestion
(`taskCards.suggestion`, from RoomTasks), never from a Room post. A new version posts a new card and edits the old one
to "Replaced"; the names are always real names, the Mac alone says "You" (`carries.from[].kind`).

Every Room-card button id is `rc:<family>:<action>:<taskId>:<ref>` (under 100 characters; `ref` is the Suggestion's
version). A tap travels: `squeakbutton` -> relay record -> `CliqChannel` (`isCardKey`, no owner check, no ten-minute
window) -> `mirrorHooks.onRoomCard` (adds the linked account) -> the host's `RoomCardTaps` (`src/mirror/room-card-taps.ts`):
dedupe by record id, who tapped (owner, or a linked Member under the Pond policy), then the card family acts through
RoomTasks and Squeak replies in the card's thread (or quoting the title when threads are off). A card whose version is no
longer live answers "This changed; use the newer card." and changes nothing. New card kinds add a `CardFamily`.

The button function now sends `orgid` and `name`: paste it again (the wizard shows when the Button piece is stale). Without it only the owner can tap.

A Suggested card whose Suggestion leaves without a Cliq tap (taken up or dropped on the Mac, covered by another Task) is
edited, once, from the same WorkState change feed to "Started by <name>", "Dropped" or "Covered by <title>", buttons off.

**Questions and permission requests** (family `q`, `src/mirror/ask-card.ts`, `ask-port.ts`). When a Task's Duck waits on a
person, its own line ("Needs you: ...") stays a plain Duck line, never edited, and ONE Squeak card goes under it in the Task's
thread: a button per option (four at most; the Duck's line lists them all) and Reply for a question, Allow and Deny for a
permission request. `ref` is the request id, so a tap on a request that was answered or replaced answers "This changed". A
tap decides through `RoomTasks.act` (answer, allow, deny) as the tapper: the Owner, or a linked Member whose stamp names them;
a Viewer is refused by the Pond policy, and RoomTasks' own refusals ("Already answered by Ravi") are passed on. Reply opens
the same `squeakreply` form (the button function opens it for `rc:q:r:` keys as well as `reply`); the form's record now carries
`orgid` and `name` (still handler version 4), and the daemon forwards a reply on a message that is no push card as
`kind: "card-reply"` (`mirrorHooks.onRoomReply`). The host finds the card by its message id (`MirrorStore.cardOfMessage`) and
answers the request with the typed text. When the request ends the card is edited to "Answered / Allowed / Denied by <name>",
buttons off ("Answered" or "Resolved" alone when nobody was stamped, named later if the Task stamps it).

## Inbound durability and reconcile (ADR 0017)

An inbound Cliq record is never lost and never silently dropped (`src/cliq/cliq-inbound.ts`, `cliq-reconcile.ts`).

- **Process, then delete.** The daemon writes each verified relay record to `cliq_journal` (squeak.db) before it deletes it
  from the relay. The entry leaves the journal only when the session host answers ok, or answers ignored with a reason. A
  host error or a 404 keeps it and retries with backoff (5 s doubling to 1 h) for seven days, then it is a dead letter. A
  restart replays what is left.
- **No silent drops.** Each ignore or drop is one log line (kind and reason, never text or ids) and a row in
  `cliq_dead_letter` (the newest 200). The Pond popout's status list shows "N Cliq messages not shown · why", worded by the
  daemon (`pond-view.ts`). A bad signature, an unreadable record, a record from someone who is not the owner, and a Room
  refusal (not linked, not a member, too old, channel not mirrored) are dead letters. Squeak's own post coming back is only
  logged. Replays are only logged.
- **Echo by id.** The Owner's as-user post returns its message id; that id (canonical form) is the echo, never the text.
  While an Owner post is still going out, an Owner message that is not yet known is held (the host answers `retry`, the
  journal asks again), so the echo that beats the answer is dropped by id and identical words are never eaten.
- **Quote-reply.** Cliq's hover Reply arrives top-level with the replied-to id. When that id is a mirrored message the
  message is a reply in that post's Room thread; when it is a Duck-thread entry (`dt:<item>`, resolved through the
  persistent `cliq_duck_entry` index or the projection; legacy entries beyond both dead-letter with a reason) it goes to
  that Duck thread; when it is a Squeak card (`task:`, `suggest:`, `ctl:`, `ask:`) it goes to that card's Task thread;
  otherwise it is a normal post.
- **Reconcile from history.** The host reads each bound channel's history through the bridge (`history` op) at start, when the
  daemon hears a Deluge piece change version (`{kind: "reconcile"}`), and every 10 minutes (retrying sooner, with backoff,
  after a failure). A per-chat reconcile cursor (`cliq_reconcile_cursor`), capped at 7 days (`RECONCILE_LOOKBACK_MS`),
  tracks what has been covered; each pass discovers threads via `history` `discover` (`/chats/<id>/threads` or
  `/channels/<id>/threads`), resolves linked Members from the Pond member directory (`POST /account/cliq/lookup {dc, pondId}`),
  and imports every person message with no `mirror_message` row through the
  same `CliqMirrorService.receive` a live message uses, so running it twice imports nothing new. The bot's messages, our own
  posts and messages younger than a minute are left alone. `CliqReconciler.onReconcile(hook)` is where outbound reconcile
  hangs off the same triggers. Thread replies live in the thread's own chat: each known or discovered thread chat is read
  the same way.
- **Owner edit or delete.** An Owner's edit or delete in Cliq of a message the Room sent as them is applied to that Room post
  through the Room's own edit and delete; if the Room refuses, it is a dead letter with the Room's reason.
- **A Duck's thread (ADR 0010).** The Mac's Duck-thread panel and a Cliq thread are one conversation. The mirror's second
  feed (`mirror/duck-thread-mirror.ts`) reads the same `duckThread()` projection the panel draws (`native/duck-thread-view.ts`)
  and sends its `person` and `duck` items (not tool runs; not what the Room already carries) as `dt:<item id>` lines through
  the same outbox. Root: the Room message the thread hangs from when it is mirrored, else ONE line from the Duck, "Thread
  with You" (Owner) or "Thread with <Name>" (Member), kept in `mirror_duck_thread`. Senders: the Owner as-user, a Member
  "Name · via Squeak", the Duck as the Duck. An ask in the thread is an ask card (`dt_<duck id>` as its Task id). A reply
  typed in that Cliq thread is awaited single-flight before mapping (`origin: thread`, gated by `message-duck`), never a
  Room post; a refusal is a dead letter with its reason, and a transient failure keeps the journal entry to retry. Parity:
  a Duck's thread, both ways; tool runs are not mirrored (no equivalent).
