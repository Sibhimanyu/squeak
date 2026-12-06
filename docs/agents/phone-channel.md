# The phone channel

Threat model and design: `docs/remote-channel.md` — read it before touching `src/remote/` or the iPhone channel.

- **The Mac trusts a key, not a server.** `RemoteBridge.handleCommand` runs a
  reply only if a paired, unrevoked device's P-256 key signed the exact box,
  it has not expired (≤10 min), its nonce is new, it names the chat's
  _current_ turn, and it is a plain reply. Keep every check; add tests for
  any new one. A device of another account always waits for the human to approve on the Mac; your own
  account's devices join by signing in (below), with no code, QR or pairing screen on any surface. The daemon has no QR or code pairing at all (06.7a): no `startPairing`, no `pair` control route, no `pairingOpen` in `status()`; only the six-digit `pairingCode` a web account approval shows remains.
- **One gate, then a registry.** `handleCommand` calls `gatePhoneCommand` (`src/remote/phone-gate.ts`): signature, decryption,
  expiry (≤10 min), nonce; the first failure wins, a bad signature or an unopenable box gets no result at all, and the nonce
  is spent before any kind runs. Never re-check those in a handler. Core kinds are the `handlers` map in `remote-bridge.ts`
  (kind -> handler; `command-kinds.test.ts` reads it and `CORE_COMMAND_KINDS` must list each). Each handler is a function
  in `src/remote/commands/` (publishing, the watchers, the web account and history-in-the-cloud moved out the same way into `publish.ts`, `watchers.ts`, `web-account.ts`, `history-cloud-bridge.ts`; tests `publish.test.ts`, `watchers.test.ts`) (`chat-start`, `chat-ops`, `pond`, `reading`, `media`, `settings`) whose `this` is the bridge
  typed as `PhoneHost` (`commands/host.ts`, the whole surface a handler may use; a new need is a new line there). A plain
  reply (no kind, or `reply`) stays in `handleCommand`, and add-on kinds fall through to `handleAddonCommand`
  (`commands/media.ts`; it owns the 64,000-character cap, `withinAddonSize`). `phone-gate.test.ts` and
  `phone-commands.test.ts` (one verdict per kind on a bare Mac, golden in `src/remote/fixtures-view/`) pin the sentences.
- **The phone view is a pure function.** `RemoteBridge.phoneView()` only gathers a `PhoneViewInput` (settings and page
  states as `Opt` boxes, the fleet snapshot, ponds, one `PhoneSessionFacts` per listed chat, the clock) and calls
  `buildPhoneView` (`src/remote/phone-view.ts`, ponds in `phone-view-pond.ts`); the per-chat cached readers are
  `PhoneSessionReader` (`phone-view-facts.ts`). The builder reads nothing and has no clock: add a read to the gatherer
  and a field to the input, never a call inside the builder. Key order is part of the contract (the publish hash and the
  Swift fixtures read it); `phone-view.test.ts` pins the whole view against golden files in `src/remote/fixtures-view/`
  (`UPDATE_GOLDEN=1` only for a deliberate shape change, then regenerate the fixtures below). Note
  `scripts/make-mac-fixture.ts` currently fails on master (`pairingURL` was removed with pairing): fix that before
  relying on it to regenerate `mac-made.json`. `phone-gate.test.ts` pins every refusal sentence.
- **Seen nonces survive a restart.** `NonceLedger` (`src/remote/nonce-ledger.ts`) keeps them in `phone-nonces.json` beside
  `remote.json` (0600, atomic, damaged file = empty, pruned past expiry, at most 2,000, written 100 ms after a change and on
  `stop()`, never inside a message). A replayed nonce is refused across a restart.
- **One owner-chosen exception to "the Mac trusts a key, not a server":** a device signed in to the same Squeak account
  the Mac is linked to (relay `devreqs`, `userId` equal) is added without a code, because Catalyst vouches for the
  account. It is told at once (remote activity, a Telegram/Cliq card that is never muted, the Mac app's
  notification via `addedAutomatically`) and revocable. "Ask before adding my own devices" (`askOwnDevices`,
  `POST /control/remote/account/settings`) restores the code. Other accounts' requests are dropped, and pond
  guests always need the Mac's approval. Docs: `docs/remote-channel.md`, "Web accounts".
- **The channel can live in the Realtime Database** (`SQUEAK_REMOTE_DATABASE_URL`),
  streamed over Server-Sent Events instead of polled. A stream event only wakes
  a pass; never act on the event's data, read through the store so every check
  runs. A change that lands while a pass runs must schedule another (`dirty` in
  the bridge, `tickAgain` on the phone), or it is silently dropped until the
  60s safety poll. The database URL is accepted only for an https
  `*.firebasedatabase.app` / `*.firebaseio.com` host on both sides.
- **The Realtime Database speaks HTTP/1.1, and iOS allows four connections
  per host.** A held stream takes one for good, so the phone shares one
  stream per path (`StreamHub`) on its own `Channel.streamSession`; never open
  a stream per listener or per command, or requests queue behind them.
- **Swift and Node must agree byte-for-byte.** Change a shape on one side and
  regenerate the fixtures (`swift run -c release squeak-fixtures
../../src/remote/fixtures/swift-command.json` in `ios/SqueakCore`; the Mac
  fixture with `npx tsx scripts/make-mac-fixture.ts`, from a real
  `RemoteBridge.phoneView()`), then run both test suites and
  `npx tsx scripts/e2e-remote.ts`. New fields are optional on the phone, so a
  phone updated before its Mac keeps decoding. The e2e runs the prebuilt
  `.build/release/squeak-e2e`: run `swift build -c release --product
squeak-e2e` first, or it tests yesterday's phone. A format an older phone
  cannot read (compression, the split recent list) is written only for a
  phone whose presence `caps` names it.
- **The Mac's pond fixtures are deterministic, by the script alone** (`scripts/make-pond-fixtures.ts` swaps `node:crypto`'s randomBytes, randomUUID and EC key generation, and `Date`, for a seeded source and a pinned clock during its run; no production file has a randomness hook). `npx tsx scripts/make-pond-fixtures.ts --check` (and its vitest, `scripts/make-pond-fixtures.test.ts`) fails naming any stale file; regenerate with no flag, never by hand, then run `macos/scripts/test.sh`. A new random draw in `src/` must still go through `node:crypto`'s `randomBytes`/`randomUUID`/`generateKeyPairSync` (or the fixtures stop being stable).
- **Phone rows carry `hostSessionId` beside `conductorSessionId`** (same value, null for a Squeak chat; 06.1c, `phoneSession`). The old key stays because the iPhone decodes only it until its next release; drop it after that release ships and the oldest supported phone reads `hostSessionId`. Phone commands address a chat by `key`/`sessionId`, never by this id.
- **The phone counts needs-you by ChatStatus** (`needsYouAt`; `duck.blockedCount`, pond `counts`, stream and pond rollups): unseen failures under 24 h and stalls count; the wire has no reason field, so `plan` (a `question` for the phone) needs no code; no new fields.
- **The Room on the phone is a sealed `live` document too** (`pond-room.ts`, `docs/ponds.md` "The Room on iPhone"): written
  only while presence names the pond's Room (`room`) and caps name `pondroom`, rows already decided on the Mac, actions are
  `pond` ops `room-post`/`room-task`/`room-drop` with strict keys. Never let the phone decide a Task state, a routing line or
  who may post.
- **Task thread count (19.2, flag `roomPostThreads`):** the Members' `rtasks` document may carry `replyCount` (integer above 0) and `lastReply {at, by}`; both optional and additive, a bad `lastReply` drops only itself. The phone's Room row does not carry them yet.
- **Task documents (19.12, flag `roomPostThreads`):** the `rtasks` document may carry `documents` `[{kind: plan|notes|pad|changes, id, title, updatedAt}]`, newest first, at most 20, no bodies; optional and additive, a wrong entry drops only itself. Swift decoders ignore the unknown key; no fixture changes. Today the daemon fills `plan` and `pad` only (`native/room-task-documents.ts`).
- **A stopped Task is still `working` on every wire** (08.5): `stopped {by, at}` is an optional field on the Task, the Members' `rtasks` document and the phone's Room row (`stopped {by}`, `stateLabel` "Stopped by …"). Never add a state for it; surfaces draw `stopped`, the daemon decides (`continue` and `drop` are `act` actions).
- **The phone gets less of a working turn than the Mac window**: the newest
  six steps, each clipped to 200 characters, no timestamps, and only while
  the session works — what leaves the Mac is only what the phone renders.
  The one exception is verbose ("Show thinking live" on the phone, on by
  default): the whole turn of the one session open on screen (active, or a
  Conductor chat from the phone's Recent list, which gets history and queue but
  no steps), plus that chat's Conductor queue, deleted from the database when the phone leaves it
  (`live-turn.ts`). Keep it that narrow; `SQUEAK_REMOTE_VERBOSE=off` refuses
  it on the Mac.
- **Live turn in parts** (cap `liveparts`, `live-turn.ts`): closed 10-step pages as `<handle>-p<turnTag>-<k>` docs,
  head keeps the open page plus `parts`; no cap, same bytes as before (docs/remote-channel.md, "Live turn in parts").
- **History in the cloud is sealed and Mac-written** (docs/remote-channel.md, "History cache" Layer 2): kind `hist` under
  `channels/<id>/hist/` (`idx` + `<handle>-<first entry id>` pages, `src/remote/history-cloud.ts`), hosted relays only. Devices
  read by id with the channel key; only the Mac, with its own write token (`x-squeak-hist`, hash registered at
  `/account/macs/hist-token`, never in a pairing grant), may write or delete, capped 50 MB / 4000 documents per account. The
  setting `keepHistoryInCloud` (Account settings, default on when hosted) off deletes it. A phone reads it only when the Mac is
  silent or the chat is not held, then Layer 1's delta catches up; never let a cloud page overwrite a newer held entry.
- **The direct path is one more untrusted pipe, not a second brain.** `MirrorStore` wraps the bridge's store:
  every write also lands in the in-memory `DocTree` the `LocalChannelServer` serves, and a phone's local presence and
  commands are merged into what the bridge reads, so a local command runs through `handleCommand` with every check
  unchanged. Never give the local server a code path of its own for what the Mac says or does. It serves only the
  channel's `state`/`results`/`live`/`commands` (never pairing, never media), with the channel id left out of every
  path, an HMAC on every request (`local-auth.ts`: HKDF `squeak-local-v1`, 60 s, nonce, constant-time) and one on every
  response that binds the request's nonce. A refusal is a bare 401. Streams carry "changed", never data. A handled
  command's id is remembered 15 min so the other transport's copy cannot run or overwrite its result. On the phone
  (`LocalRoute.swift`) a command goes out on exactly one transport: local failure that proves nothing was sent goes to
  the cloud; an ambiguous one is taken back from the Mac first, and if that cannot be confirmed it is not sent again.
  `local-auth.json` pins Node and Swift byte for byte (`scripts/make-local-fixture.ts`);
  `SQUEAK_E2E_LOCAL=1 npx tsx scripts/e2e-remote.ts` runs the whole thing with the prebuilt `squeak-e2e`.
- **The iPhone app is standalone.** `SqueakRootView` (module `SqueakUI`) is
  the whole UI in one view and `ios/Squeak` is a window around it. The app
  owns the `squeak://` scheme; Telegram's "Open in Squeak" goes through
  `https://<project>.web.app/open/#s=<id>`, which redirects to
  `squeak://open?s=<id>` (`SqueakLink` parses it, `SqueakRouter` opens it).
  Launch flags are `-squeak-*` (demo screenshots only).
- The iPhone app is released with `ios/scripts/release.sh "notes"`; bump
  `MARKETING_VERSION` in `ios/project.yml` or SideStore never offers it. The
  file is served as `.zip` because Spark refuses `.ipa` on new projects.
- Signing in (hosted relay) turns the channel on; `SQUEAK_REMOTE_PROJECT` in Squeak's `.env` is only a gate on an old Firebase setup. The
  channel secret lives only in `~/Library/Application Support/squeak/remote.json`
  (0600) and in paired phones' Keychains.

## Who handles a chat, and the reply-turn rule (05.15b)

The phone bridge asks `routeOf(session, replier)` (`src/channels/chat-route.ts`) for a chat's handle (`handleOf`), source
badge (`sourceOf`), whether a command's id names it (`namesSession`) and its action list (`actionsFor` only gathers which
capabilities the Mac has wired). A reply, a stop and the PR prompt check the turn with `replyMatchesTurn(..., "id")`:
the phone's stamp is the newest turn's id, `answersTurn` null meaning "none". Wire shapes and every refusal sentence are
unchanged; `conductorSessionId` is still emitted for old phones (phone-view.ts) and `routeOf` is the only core code that
treats a host-session-only chat as Conductor's. The phone's reply gate is stricter for non-host chats than the chat apps'
(`canReply()` vs `canAnswer()`); that difference is pinned by `chat-route.characterisation.test.ts`.

- Command kinds `withdraw`, `edit-queued`, `steer-queued` (21.12b, `queuedId`, `text` for edit) act on a Duck's waiting messages; strict reader, additive (the Swift side ignores them), fixtures unchanged.

- Member Room parity (all optional, additive, in the Owner-only `rtasks` kind; no relay change, older readers ignore them; code in
  `src/shared/room-card-documents.ts`): `RoomTaskDoc.card` is the Task's work card projected for a Member by `memberCardOf` (chat
  ids blanked, artifact `openPath` dropped, `thumb` only `data:`/`https:`); `RoomTaskDoc.refusals` is why the Owner's Mac refused a
  Member's card decision (`{ key, by, action, reason, at }`, last 20, one per key, persisted on the Task, `RoomTasks.recordRefusal`);
  the document id `_shelf` is `{ v: 1, items }` (the Shelf, at most 40; not a Task, listings skip it). The Member's page gains
  `shelf?` and `decisions?` (`MemberDecision`, states `pending|applied|refused|failed`, kept 24 h in
  `<supportDir>/flotilla/member-decisions.json`), the decision POST's 202 body gains `decision`, the room stream emits
  `event: decision`, and a stream notice from the cloud makes an open Member Room re-read at once (`notice` event of the service).
  `AwayItem` gains `requestId?` and `action?` ("answer"/"allow"). An applied decision is a stamp by this account in `card.decisions`
  (or the moment's `answered`/`shipped`) at or after the decision's `at`. A card's ambient steps now change the document, so a
  working Task republishes about once a second.
- 19.5b: a Member's `react`, `editPost`, `deletePost` and thread reply travel as queued `rposts` acts; the Owner's Mac applies them (`StartQueue.applyRoomAct`) and republishes the post's `room` document, which also carries `reactions` now (no shape change).
