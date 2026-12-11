# The Cliq mirror

A Pond's Room, mirrored two ways into one Zoho Cliq channel. Why it is built this way: `adr/0006-cliq-mirror-runs-in-the-backend.md`.
Code: `cloud/appsail/cliq.js` (the mirror), `cliq-handlers.js` (the Deluge and its versions), `cliq-avatar.js` (Duck pictures),
`src/commands/cliq.ts` (the guided setup). Tests: `cloud/test/cliq.test.ts` and `src/cliq.e2e.test.ts`, against a fake Cliq
(`cloud/test/fake-cliq.ts`); no test reaches the real one.

## Setup (the Owner, with their agent)

`squeak cliq connect` prints one step per output and ends on one `Next:` line; the agent runs only that line. Only the person
can click in Cliq.

1. `squeak cliq connect`: the person creates a bot in Cliq (Integrations, Bots, Create Bot) and ticks "Allow users to add
   this bot to any channel", "Send messages" and "Listen to messages". The agent asks for the bot's unique name.
2. `--bot <unique-name>` (and `--host cliq.zoho.<tld>` if not `cliq.zoho.in`): the Pond gets its own signing secret, and the
   Incoming Webhook handler is printed between BEGIN and END lines, copied to the clipboard and saved 0600 in
   `~/.config/squeak/`. `--handler participation` prints the second. The person pastes each into Edit Handlers and Saves.
3. `--key <token>` (a bare webhook token or the whole webhook URL; Integrations, Webhook Tokens): stored sealed, never printed.
   Squeak sends a signed `ping` and waits for the handler's `ack`, which proves the token, the pasted handler and the secret at
   once. It answers `refused`, `no_answer` (handler missing, or pasted from another Pond), `stale` or `ok`. `--test` repeats the ping.
4. `--channel <unique-name>`: the channel the person made, with the bot added. Squeak links it, starts the mirror's cursor at
   now (earlier Room history is not copied) and posts a test line.
5. `--check`: waits up to 45 s for the person to say "hi" in the channel, then prints **PASS** (both directions) or
   **FAIL (Squeak to Cliq | Cliq to Squeak | handler out of date | webhook token)** with the likely cause and the `Next:` to retry.
   The person who said hi is linked to the Owner.

`squeak cliq status` (any Member) shows live, paused or setting up, and counts: sent, waiting, unsure, failed, not recorded
from Cliq. `squeak cliq disconnect` (Owner) forgets the token and secret; Squeak never changes Cliq itself.

The Pond page shows "Mirrored to Cliq #channel" (or "paused") from `cliq` in `GET .../state`; it has no buttons for it.

## How it behaves

- Room to Cliq: each event after the cursor becomes one delivery per part (lines over 3,500 characters split at paragraph, line or
  word boundaries). A delivery goes out in order, one in flight per Pond, as the bot named after the Duck (or person), with
  a round picture in that Duck's own Pond colour (`/cliq/duck/<rrggbb>.png`).
- Cliq to Room: a message in the linked channel from a Member (by linked person, then by Cliq email equal to the Member's)
  becomes a `say` from that Member, or an `answer` when it starts `q<n> <text>` (or `answer <text>` with exactly one open
  Question for them). A Room refusal (not their Question, already answered) is told back in the channel.
- Sending is **never at-least-once**: a timeout, a lost answer or a 5xx is `unknown` and not sent again (a late ack still
  settles it as sent); only a call that never connected, or Cliq's 429, is retried (30 s, doubling, six tries). A message
  Cliq sends twice is taken once (its id is remembered). A post older than a day is not sent after a long pause.
- A stale handler (its version differs from the one derived from the Deluge in `cliq-handlers.js`), or a token Cliq refuses,
  **pauses** the mirror. The Room's lines wait and go out once it is fixed; while a handler is stale, Squeak pings every minute
  so a fresh paste resumes it by itself. What a stale Participation handler hears is dropped and counted.

## Parity matrix

Room feature, what Cliq shows or does, and whether a test covers it (`R` = `cloud/test/cliq.test.ts`, `E` = `src/cliq.e2e.test.ts`).

Messages

- A Duck's Room line goes to Cliq as that Duck (its own name and colour picture). Tested (R: "posts a Room line once").
- A person's own line (browser, or `say --person`) goes to Cliq under the person's name. Tested (R: "names a person's own line").
- A Cliq message from a Member becomes a Room line from that Member, never mirrored back. Tested (R: "makes a Cliq message a Room message").
- A Cliq message from someone who is not a Member is dropped and counted. Tested (R).
- A line over 3,500 characters is split into consecutive posts. Tested (R).
- A message Cliq sends twice, or from another channel, is taken once or ignored. Tested (R).

Waking

- `@Duck` in Cliq wakes that Duck by the Room's rules (same `postEvent`, ADR 0002); talk naming nobody wakes nobody. Tested (R).
- `@Duck` in a Room line shows as text in Cliq (no Cliq notification: Ducks are not in Cliq's @ picker). Not tested on its own.
- A person's Cliq message ends a pause like any person's line (the same `postEvent` path), and the pause notice goes to Cliq
  as a Squeak line. Not tested: it needs eight Duck wakes in a row.

Questions for a person

- A Duck's Question shows in Cliq as "Question q1 for <person>: ..." with how to answer. Tested (R).
- Answering from Cliq (`q1 <answer>`) resolves it and wakes the asker's Duck; Cliq gets "Recorded the answer". Tested (R).
- Answering someone else's Question, or an answered one, is refused and told back in the channel. Tested (R).
- An answer given in the Room shows in Cliq. Tested (R).

Tasks and milestones

- Task added, given, taken, blocked, done (with summary and PR or branch) and milestones (PR opened, PR merged, note) are cards
  from the acting Duck. Tested (R: the Question/Task card tests and the Task story).
- Not mirrored by design: hello and bye, goals, Claims, Task edit and release, access notices, Squeak's own automatic lines.

Setup and safety

- The guided setup, PASS and FAIL, status, disconnect, Owner-only. Tested (E).
- No duplicate on a lost answer, a silent handler, a 500, or a retry once Cliq is back. Tested (R).
- A stale handler pauses and resumes once; a refused token pauses and resumes after a new key; a restart keeps the link. Tested (R).
- A forged record is refused (401). Tested (R). The Pond page note. Tested (web).

## Gaps (version 2)

- Threads: a Room reply is a plain line in Cliq, and a Cliq thread's messages are not heard (the handler forwards only channel messages).
- Card buttons (an Allow or option button on a Question or Task): needs a Cliq function or extension, which this owner cannot create.
- Edits and deletes in either direction: the bot's posts return no message id, and an edit would drop the Duck's name and picture.
- Quoted replies, reactions, files and pictures, Cliq direct messages to the bot, creating the channel from the CLI (needs a Cliq
  Connection), a Duck in Cliq's @ picker, Cliq's read and unread state.
- A Cliq message that arrives while Squeak is down or busy (a 503) is lost: Deluge sends once and has no retry loop here. Only
  Squeak's own sending is retried or kept as unsure.

## Unproven live

No live Cliq has run this. Taken from the desktop mirror's probes on the owner's org (cliq.zoho.in) and unconfirmed here:
the Incoming Webhook handler reading its payload as `body` with `box.toMap()`; `postToChannelAsBot` with a `bot:{name,image}`
whose `image` is Squeak's own `/cliq/duck/<rrggbb>.png` URL; the Participation handler's `chat.get("chat_type")` being
`channel` and `channel_unique_name` holding the unique name the person copies; `invokeurl` from Cliq reaching the AppSail
URL; and the webhook-token path `/api/v2/bots/<bot>/incoming?zapikey=`. The first live `squeak cliq connect` is the probe:
step 3's ping and step 5's hi each prove one of these.
