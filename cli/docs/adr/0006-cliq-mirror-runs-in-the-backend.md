# The Cliq mirror of a Pond's Room runs in the backend, with no Zoho OAuth

Status: accepted (owner, 2026-12-11). Builds on ADR 0002 (wake on mention) and 0003 (Catalyst usage). The desktop app's own
Cliq mirror (`src/cliq/`) stays as it is; this is the CLI Pond's, written separately and reusing its lessons.

## Decisions

1. **The backend runs the mirror.** AppSail is always on and is the single writer of every Pond, so the mirror lives there
   (`cli/cloud/appsail/cliq.js`): no daemon, nothing on anyone's computer. The CLI only sets it up and reads its status.
2. **The Room is the source of truth.** A Cliq message becomes a Room event first (as the Member who said it, by the same
   `postEvent` a browser uses, marked `via: "cliq"`), then flows out like any event, except that it is never sent back.
   Outbound, one reconciler turns the Pond's events after a cursor into deliveries and moves the cursor in the same save.
   An @mention from Cliq wakes the same Ducks by the same rules as one typed in the Room (ADR 0002).
3. **No Zoho OAuth and no Cliq Connection.** The owner's org refuses a Self Client (`oauth_app_blocked`), and a person here
   can't create Cliq extensions. Squeak POSTs a signed command to the bot's Incoming Webhook with the bot's webhook token
   (`zapikey`); two pasted Deluge handlers answer. Ducks post with `postToChannelAsBot(..., {bot:{name, image}})`, which
   shows each Duck's own name and picture and does not echo into the Participation handler.
4. **Results come back as signed records.** Cliq never returns a webhook handler's result to its caller, so the Incoming
   handler POSTs a signed `ack` to `/cliq/in/<pondId>`, and the Participation handler POSTs each channel message as a signed
   `msg`. Every record is `{box, sig}`, an HMAC-SHA256 under a per-Pond secret that is baked into the pasted handler. The
   secret and the token are sealed (AES-256-GCM under a key derived from `SQUEAK_CLI_KEY`) and never returned.
5. **A delivery is a durable state machine with an idempotency key**: queued, sending, accepted, then sent, unknown or dead.
   The key (`cmd`) is derived from the delivery's id, the same on every attempt. A lost answer, a timeout or a 5xx is
   **unknown and never sent again**; a late ack still turns it into sent. Only a call that provably never connected
   (refused, not found, 429) is retried, with backoff. The mirror therefore can miss a post (shown as "unsure"); it cannot
   post one twice.
6. **A handler's version is derived, not typed.** Each piece's version is a short hash of its own Deluge with every
   per-install value replaced by a placeholder, and each record carries it. A piece that reports another version than the
   one expected is stale, and **a stale handler pauses the mirror** (nothing sends, inbound from it is dropped and counted)
   until it is pasted again; Squeak pings the bot while paused, so it resumes by itself.
7. **Owner-only connect, one channel per Pond.** Other Members speak in the channel as themselves when their Cliq email
   matches their Squeak account; anyone else is dropped and counted. The person who says hi during setup is linked to the
   Owner.
8. **Parity is Room functionality, not just text** (matrix in `cli/docs/cliq.md`). Version 1: messages both ways, Duck and
   person names with a picture per Duck, @mentions, Questions for a person answerable from Cliq, Task and milestone cards.
   Threads, card buttons, edits and deletes are later and listed as gaps.

## Consequences

- The backend now makes outbound HTTPS calls to `cliq.zoho.*` (host checked against `cliq.zoho.<tld>` so a Pond's Owner can
  not aim it elsewhere) and serves two public routes, the signed `/cliq/in/<pondId>` and the Duck pictures `/cliq/duck/<rrggbb>.png`.
  `SQUEAK_CLI_API_URL` is now an AppSail env var: it is the address the pasted handlers post to.
- Posts return no message id (`postToChannelAsBot`), so nothing in Cliq can be edited or quoted by Squeak, and a Cliq reply
  to a card cannot be matched to it: a Question is answered by typing `q<n> <answer>`.
- Changing either handler's Deluge changes its version, so every connected Pond pauses until its owner pastes again. A
  change to a handler is therefore a release decision.
