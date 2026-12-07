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
- A handler forwards up to 4000 characters; a longer message is refused in
  Cliq rather than cut short.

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

## Room mirror (owner-only, off until bound)

A Pond's Room can be mirrored two ways into a private Cliq channel. The core is `src/mirror/`; the Cliq side is
`src/cliq/cliq-bridge.ts`, `cliq-mirror-adapter.ts`, `cliq-mirror.ts` and `cliq-mirror-cli.ts`. The mirror runs in the
session host (that is where the Room lives), started by `src/squeak/room-mirrors.ts` only when a Pond is bound. With no
binding nothing is built and nothing follows the Room. Only the Owner (`SQUEAK_CLIQ_OWNER_ID`) is heard from Cliq; anyone
else is not linked, and one line is logged.

How it works, in short:

- The Mac cannot run Deluge and has no OAuth. It POSTs a signed command (`{box, sig}`, the same HMAC as the other
  handlers) to the bot's Incoming Webhook (`.../bots/<bot>/incoming?zapikey=`, made from the one-way webhook URL). The
  handler does the Cliq work: post a Duck line as the bot with the Duck's name and picture (`postToChannelAsBot`, no
  echo), post a card as the bot, edit a card, create the private channel, and read the channel's last five messages
  through a Cliq connection so the Mac can learn the new message's id.
- A Duck's chat line is sent once and never edited, because an edit drops the custom sender. A milestone card goes out as
  the bot ("Squeak", the Duck's name on its first line) and is edited in place.
- The Participation handler forwards each channel message as a signed `room` record to the relay. The daemon's inbox
  verifies it and passes it to the host (`POST /native/mirror/inbound`), which finds the Pond by the channel's chat id.
  Message ids are kept in one form (`1796628054042_22806560652`; `%20`, space and underscore are the same id).

Setting it up (the owner does this once):

1. Have two-way Cliq working (steps above) and `SQUEAK_CLIQ_WEBHOOK_URL` and `SQUEAK_CLIQ_OWNER_ID` set.
2. In the bot's settings allow it in channels: "Allow users to add this bot to any channel", Send messages, Listen to
   messages.
3. In Cliq make a connection: Integrations, Connections, Create, Default Services, Zoho Cliq, name `squeakmirror`, scopes
   Channels.CREATE, Channels.READ, Channels.UPDATE, Messages.READ, Messages.UPDATE. Connect it with your own account.
   Another name goes in `SQUEAK_CLIQ_MIRROR_CONNECTION`.
4. Run `squeak cliq-mirror handlers`. It writes `cliq-mirror-handlers.txt` (0600, next to `cliq-handlers.txt`) with two
   handlers. Paste handler 1 into Edit Handlers, Incoming Webhook handler, and handler 2 into Participation handler.
5. Run `squeak cliq-mirror bind <pondId>`. It makes the private channel through the bot and stores the binding. Add the
   bot to that channel in Cliq (bot profile, add to channel).
6. Restart the session host. `squeak cliq-mirror status` lists what is mirrored.

Optional: `SQUEAK_CLIQ_MIRROR_IMAGE` is a public https picture for Duck lines that carry none.

Not probed, so unverified until the first live try:

- Whether the Incoming Webhook handler's `return` reaches the HTTP caller. The Mac reads it from the HTTP body
  (`DirectResponseTransport`). If the bind or the first post says Cliq gave no result, run
  `squeak cliq-mirror handlers --relay` and set `SQUEAK_CLIQ_MIRROR_RESULT=relay`: the handler then also posts each
  result to the relay and the Mac waits for it (`RelayResultTransport`). Both sit behind `BridgeTransport`.
- The Incoming Webhook handler's variable names (the generated text reads the payload as `body`) and `toMap()`. If Cliq
  names the payload differently, fix the first lines of handler 1. Every other Deluge form is one the 2026-12-07 probe
  ran (see `.context/room-mirror/probe-results.md`).
- An edit's failure is invisible: Cliq answers it with an empty body, so a refused edit reads as done.

## Limits

- The relay streams changes and polls once a minute as a safety net.
- A card's buttons stay visible after use (a message posted through the API
  cannot be edited from here); the turn check is what stops a second tap.
- More than three lettered options do not fit as buttons (Cliq's five-button
  limit, less Reply and Full message); reply with the letter instead.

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
