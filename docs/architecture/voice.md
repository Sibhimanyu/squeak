# Architecture map: src/voice/

Mapped 2026-11-30 from the code as it is. 80 test files sit beside 74 source files (about 18,000 lines of source).

## 1. Purpose

Voice is Squeak's phone: it rings the owner when a Duck's chat waits on them (call out), and lets the owner ring in to
pick a chat, ask about it and send it a message (call in). It owns the call voice (TTS engines), speech to text
(Whisper), the SIP line, and the Home Assistant gateway add-on that places and answers calls through the relay.
The GLOSSARY has no voice terms at all (`GLOSSARY.md` only lists Pond and Pond memory); "memo", "call", "gateway",
"line" and "clip" are used only here.

There is no "meeting audio" code in `src/voice/`. The word appears only in a comment about being in a meeting
(`voice-channel.ts:24`) and one about a pairing code "meeting" the relay (`gateway-main.ts:216`).

Three processes share this folder: the Mac daemon (`src/squeak/app.ts` wires it), the Home Assistant add-on
(`gateway-entry.ts` bundled by `scripts/build-voice-addon.sh:11`, so those files must not import fleet code), and the
two Python TTS workers run as children of the daemon.

## 2. Modules

### Call out (the Mac decides to ring)

- **VoiceChannel** (`voice-channel.ts`, 550). Owns "should this card ring a phone, and what happens after": cooldown,
  away timer, at-Mac hold, busy wait, callback retries, result routed back through the replier.
  Interface: `class VoiceChannel` with `VoiceChannelDependencies` (`:37`), constants `AWAY_AFTER_S`, `BUSY_WAIT_MS`.
  Caller: `app.ts:2764` `createVoice`. Medium depth: the dependency object is wide (about 20 fields) but the class is
  used by one caller and carries the real rules. Imports fleet (`radar`, `reply-router`, `fleet-controller`) and
  `cliq/channel` (`turnStamp`, `:7`).
- **Script** (`script.ts` 215, `dialog.ts` 170, `call-summary.ts`, `missed-call.ts`, `callbacks.ts`, `policy.ts`).
  `composeScript` / `composeCallbackScript` / `shouldCall` build what a call says and which keys mean what;
  `CallDialog` is the keypad state machine (PIN tries, options). Deep, pure, well tested. `CallPolicy` is the rate gate
  (min gap, quiet hours).
- **Line** (`relay-line.ts` 353, `direct-line.ts` 21, `baresip-line.ts` 194). `VoiceLine` is the one interface
  `VoiceChannel` places calls through; `relayLineFor` implements it over the sealed relay (gateway), `DirectLine`
  over `BaresipLine` (Mac registers with the PBX). Good seam: both satisfy the same `call()`.
- **Gateway (add-on side)** (`gateway-main.ts` 716, `gateway.ts` 365, `sip-phone.ts` 728, `sip-line.ts` 283, `gateway-claim.ts`,
  `addon-*.ts`, `pairing-window.ts`, `pair-protocol.ts`, `claim-protocol.ts`). Runs inside Home Assistant: claims
  requests from the Realtime Database, places the call, plays clips, answers incoming calls. `gateway-main.ts` is a
  god file (config, pairing, SIP, inbound, status, updates in one 716-line function body).
  Callers: `squeak voice-gateway` (`cli.ts:339`).

### Call in (the phone asks the Mac)

- **MemoInbox** (`memo-inbox.ts`, now a facade over `CallInSession`, split in 05.23 into `call-in-*.ts`; line numbers below are from before the split). The Mac's half of calling in: publishes the chat directory as audio and
  numbers, takes recorded memos in pieces, transcribes, reads back, confirms, sends, answers questions, starts new
  chats, holds the line while a chat works, picks by voice, and persists call state across restarts.
  Interface: `class MemoInbox` with `start/stop/publish/pass/registerCall/busy` (`:464-1009`) plus a
  `MemoInboxDependencies` of about 40 optional fields (`:86-258`). It is the widest module in the folder: interface
  nearly as big as the implementation (shallow by dependency surface), and one class holding at least 8 concerns
  (see leaks). Caller: `app.ts:1463` (`createMemoInbox`, 268 lines of wiring).
- **Inbound flow (add-on side)** (`inbound-flow.ts` 1,237, `talk-flow.ts`, `phone.ts`, `up-stream.ts`, `uplink.ts`,
  `recording-upload.ts`, `read-back-parts.ts`, `answer-audio.ts`). `handleIncoming` and `followUpFlow` drive the
  call over `PhoneCall` (`phone.ts`, a fake-able seam); `Uplink` (`uplink.ts:28`) is the seam to the Mac
  (`RelayUplink` is the only real adapter). The file also holds every spoken prompt string (`SAYS`, `:94`).
- **Protocols** (`memo-protocol.ts` 694, `relay-protocol.ts` 428). The sealed wire shapes: kinds `voice`, `voiceresult`,
  `voiceup`, `voicedown`, `voicedir`; `sealBody/openBody`. Shared by both sides, so Swift/Node-style byte
  agreement does not apply here but both processes must be built from the same file. Deep and stable. Also imported
  by `cloud/move.ts:17`.
- **Picking and reading** (`voice-pick.ts` 264, `chat-brief.ts` 415, `spoken-labels.ts` 139, `transcript-quality.ts`,
  `favorites.ts`, `last-chat.ts`, `directory-cache.ts`). Deterministic matching of what was said to what the menu
  offered (`matchPick`, `:132`), read-only chat status (`chat-brief.ts` `spokenAnswer`), spoken names.

### Speech output (TTS)

- **NaturalVoice** (`natural-voice.ts` 743, `natural-engine.ts` 326, `call-audio.ts` 237, `natural-cache.ts` 326, `natural-worker.ts`, `natural-worker-mlx.ts` 323,
  `voice-engines.ts` 237, `voice-mood.ts`, `time-stretch.ts`, `qwen3-designed-voices.ts`, `voice-pick.ts` unrelated).
  Python worker processes, render queue (urgent vs background), sentence cache, speed, mood, line-format conversion.
  Split in 05.24a into: `natural-engine.ts` (`WorkerProc` and its queue, `NaturalPaths`, `RtfTracker`), `natural-cache.ts`
  (`SentenceCache`, sentence splitting, `engineTag`), `call-audio.ts` (`PromptClipCache`, `ReadBackClips`, `callPrompts`,
  `renderCallClips`, line conversion), and `natural-voice.ts` (the `NaturalVoice` facade composing them,
  `NaturalSettingsStore`, `NaturalSpeaker`; it re-exports every name it exported before).
- **Setup** (`natural-setup.ts` 772). `NaturalInstaller` (venv, model download, reference clips); same code behind
  `squeak voice-tts-setup` and `POST /control/voice/natural/setup`.
- **Speaker** (`tts.ts` 452). `Speaker` interface (`:94`) with `MacSpeaker` (`say`), `EspeakSpeaker`, `PiperSpeaker`,
  `CachedSpeaker`. Real seam, four adapters.
- **Fillers and Mac phrases** (`fillers.ts` 254, `mac-says.ts` 94). Wait/still lines and refusal wording.
- **Clips** (`clips.ts` 136, `clip-store.ts` 70). mu-law clip type and codec shared with the add-on; the add-on keeps
  the Mac's recordings on disk.

### Transcription

- **Transcriber** (`transcribe.ts` 154). `Transcriber` interface, `WhisperTranscriber` (shells out to whisper, ffmpeg-free
  PCM path), `findWhisper`. Small, deep enough. Caller: `app.ts` only.

### Settings and status the apps read

- **Settings** (`settings.ts` 428). `VoiceSettingsStore` (`voice-settings.json`): callee extension, hold timings, persona,
  quiet hours, min gap. Also holds `DEFAULT_HOLD`, `EXTENSION`, `isTerse`, `personaInstruction`.
- **PinKeeper** (`pin-keeper.ts` 181, `voice-pin.json`), **PhoneVoice** (`phone-voice.ts` 91, the `calls` page and cap),
  **CallHistory** (`call-history.ts`), **CallTrace** (`call-trace.ts` 228), **VoiceReadinessTracker**
  (`voice-readiness.ts` 129), **GatewayStatus/Log readers**, **AddonVersionCheck/Update**. Each small and single
  purpose. These are what `/control/voice` and the phone's `calls` capability serialize.

## 3. Data and state

Persisted on the Mac (all 0600, temp file plus rename; 13 separate `renameSync` sites):

- `voice-settings.json` (`settings.ts:339`), writer `VoiceSettingsStore`, readers app.ts, VoiceChannel, hold in MemoInbox.
- `voice-natural.json` (`NaturalSettingsStore`, `natural-voice.ts:166`), `voice-favorites.json` (`favorites.ts:99`),
  `voice-last-chat.json` (`last-chat.ts:32`), `voice-pin.json` (`pin-keeper.ts:127`), `voice-calls.json`
  (`call-history.ts:113`), `voice-callbacks` (`callbacks.ts:134`), `voice-call-events.json` and
  `voice-gateway-events.json` (`call-trace.ts:78`), `voice-call-state.json` (`call-state.ts:69`, calls in flight, read
  back by `MemoInbox.restore` `:485`), fillers saved list (`fillers.ts:246`).
- Engine folders under the support dir (`voice-tts*/`: venv, worker.py, model/, refs/) written by
  `natural-setup.ts:436,553`; worker script rewritten at start if it changed (`natural-voice.ts:124`).
- Sentence cache of rendered WAVs (`natural-cache.ts:259`).
  On the add-on: `/data/options.json`, `/data/pairing.json`, `/data/pairing-tried.json` (`gateway-main.ts:51-55`), clip
  store (`clip-store.ts`), `voice-pin.json` (`gateway-main.ts:511`). The PIN is held in two places by design: Mac
  `PinKeeper` is the owner, the add-on keeps the copy it checks.

In-memory: MemoInbox pending maps and part cache (`memo-inbox.ts:259-340`), `DirectoryCache`, WorkerProc queue, RTF
estimates (`natural-voice.ts:517`). Sources of truth: settings files for config; the daemon's fleet snapshot for
which chats exist. The directory doc published to the add-on is a copy that goes stale between publishes
(`REPUBLISH_MS` 30 min, `:298`).

## 4. Seams

- **HTTP**: `GET/POST /control/voice`, `/control/voice/preview`, `/control/voice/natural` and `/setup`,
  `/control/voice/gateway/check` declared in `fleet/hook-ingress.ts:212-219` and implemented in `app.ts`
  (`voiceView` `:2041`, `voicePinState` `:2153`, `voicePolicyView` `:2160`, pin action `:2188`). The daemon decides;
  the Mac app only draws, except `PhoneCallsChecklist.swift` (see leaks).
- **Phone channel**: `remote/remote-bridge.ts:986-1005` declares the `voice?` block (`calls`, `pinAction`, `preview`,
  gateway update); imports `PHONE_CALLS_CAP`, `isEngineId`, `parsePinAction` from voice (`:3-5`).
- **Relay (RTDB)**: kinds `voice`, `voiceresult`, `voiceup`, `voicedown`, `voicedir`, `voicegw`, claim and pair
  kinds, via `cloud/store.ts` `CloudStore`. Sealed with the channel key; AES-GCM plus HMAC (`relay-protocol.ts`).
  Mac decides who is rung, what is sent, and what a memo means; the add-on only plays, records and relays keys.
- **Fleet**: `VoiceChannel` reads `FleetMonitor` snapshots and sends through `FleetReplier`; `MemoInbox.send` is
  injected and ends in the same replier. Fleet never imports voice except `hook-ingress.ts:8-9` (engine and speed
  validators) and `native/*` (word match only, not imports).
- **Config**: `squeak/config.ts:5` reads voice env; `cloud/move.ts:17` reuses `sealBody/openBody`.
- **Add-on boundary**: the add-on bundle must import only cloud, remote, utils (`claim-protocol.ts:` imports `../remote`,
  `gateway-main.ts` imports `../remote`). `src/` never imports `addons/` here (grep: 0 hits).

## 5. Leaks

1. **`memo-inbox.ts` is a god class (1,839 lines, about 40 optional dependency hooks).** It mixes: directory publishing
   (`publish` `:568`), memo receive and part assembly (`takePart` `:882`), transcription (`transcribeUp` `:977`),
   yes/no/goodbye parsing (`YES`/`NO`/`GOODBYE` regexes `:360-362`), send confirmation, new-chat flow
   (`PendingNewChat` `:267`), hold loop (`HOLD_*` `:353-355`), pick by voice, callbacks, call-state persistence, and
   audio document caching. `cleanup.md:30` already lists it.
2. **Hold timing duplicated.** `HOLD_START_MS`, `HOLD_MAX_MS`, `HOLD_REASSURE_MS` in `memo-inbox.ts:353-355` while the
   owner-editable hold lives in `settings.ts:45` (`DEFAULT_HOLD`) and in `voice-channel.ts:23-29` (aliases of
   `DEFAULT_HOLD`). Two sets of hold numbers for different holds, with near-identical names.
3. **Same constants copied across the add-on/Mac split.** `SPEECH_CHARS_PER_SECOND = 14` in `inbound-flow.ts:304` and
   `SPEECH_CHARS_PER_SEC = 14` in `natural-cache.ts:112`; PIN tries `PIN_TRIES = 2` in `inbound-flow.ts:338` and
   `MAX_PIN_TRIES = 2` in `dialog.ts:40`; `MAX_PIN_LENGTH 12` in `dialog.ts:41`. A change to one silently desyncs.
4. **Spoken-label helpers in two files.** `spokenLabel` (60 char cut, `memo-inbox.ts:395`) and `spokenModelLabel` (`:390`) live in
   the inbox while the rest of spoken naming is in `spoken-labels.ts` (`cutAtWord` does the same cut); `MAX_SPOKEN_LABEL`
   `:344`.
5. **Prompt text split across three files.** `SAYS` and prompts in `inbound-flow.ts:94-300`, `TALK_SAYS` in
   `talk-flow.ts`, Mac-spoken phrases in `mac-says.ts`, and `fixedPhrases()` in `natural-voice.ts:989` must manually
   list them (`inboundPrompts(null, true/false)` `:999-1000`). A new prompt that is not added to that list is spoken
   by the plain add-on voice: no test fails. `mac-says.ts:3` documents this coupling in prose.
6. **TTS logic inside call logic.** (Half fixed in 05.24a: the call-script import now lives only in `call-audio.ts`; the
   engine and sentence cache do not know `CallScript`.) Before, `natural-voice.ts` imported `inbound-flow.ts` (`:9`) and `dialog.ts` for
   `callPrompts`/`renderCallClips`, so the voice engine depends on the call script, and `inbound-flow.ts` depends on
   `answer-audio`/`fillers`. Direction should be call flow -> speech, not both.
7. **Two SIP implementations (done in slice 05.24b: both now sit on `sip-line.ts`).** `baresip-line.ts` (345, outbound only, used by `app.ts:2851`) and `sip-phone.ts`
   (780, used by `gateway-main.ts:478`) both spawn baresip, write the `accounts` file (`baresip-line.ts:191`,
   `sip-phone.ts:563`) and read `ctrl_tcp` events; `sip-phone.ts` imports helpers from `baresip-line.ts`
   (`accountsFile`, `netstring`). Direct mode and gateway mode do the same job through different code, and they
   behave differently (the direct mode has no call-in).
8. **Surface decides readiness.** `macos/Sources/SqueakMacCore/Channels/PhoneCallsChecklist.swift` holds the rules for
   "ready / 2 steps left" (docs/voice.md says "the rules live in PhoneCallsChecklist"), although
   `voice-readiness.ts` exists in the daemon for voice-change readiness. AGENTS.md: surfaces decide nothing.
9. **Wide atomic-write copy.** 13 hand-written temp-file-then-rename blocks (`grep -c renameSync`), each with its own
   mode, `v` field and parse-defence; `call-history.ts`, `callbacks.ts`, `call-trace.ts`, `favorites.ts`,
   `last-chat.ts`, `pin-keeper.ts`, `settings.ts`, `fillers.ts`, `call-state.ts` are the same pattern.
10. **Imports out of the feature's scope.** `voice-channel.ts:7` imports `turnStamp` from `cliq/channel.js`; `relay-setup.ts:3`
    imports `cliq/setup`; `claim-protocol.ts` and `relay-protocol.ts` import `../remote`. The relay/Cliq plumbing is
    shared but lives under Cliq, so voice depends on a messaging surface.
11. **app.ts carries voice wiring.** 2,935 lines; voice is 25 import lines (`app.ts:92-164`), `createMemoInbox` (268
    lines, `:1455-1730`), `createVoice` (`:2764`), plus `voiceView`/`pin`/gateway handlers (`:2028-2200`). The daemon
    root knows voice's internals.
12. **Dead or unclear.** `qwen3-designed-voices.ts` plus `designed-voices.json` handling is in both the worker string
    (`natural-worker-mlx.ts:128`) and TS; not verified whether still reachable. `voice-test.ts`/`test-script.ts` are CLI only.

## 6. Deepening candidates (ranked)

1. **DONE (05.23, flat `src/voice/call-in-*.ts`).** **Split MemoInbox into a CallIn module with named sub-modules.** New deep module `CallInSession`
   (`memo-inbox.ts` -> `call-in/`): `Directory` (publish, versions), `MemoIntake` (parts, transcribe), `Confirm`
   (yes/no/proposal state machine, pure), `Hold` (loop), `NewChat`. Interface sketch:
   `intake.take(doc): Transcript`, `confirm.next(state, heard): Step`, `directory.publish(snapshot)`. Deletes the
   YES/NO/GOODBYE regex block and hold constants from the inbox; makes yes/no and hold unit-testable without a
   fake store. Risk: moderate, the 40-field dependency object must be regrouped; do after candidate 4.
2. **One `VoiceFiles` persistence module.** `readJson/writeJsonAtomic(file, schema, mode)` used by the 9 stores
   (leak 9). Deletes about 9 copies of rename/parse code; tests the failure modes (corrupt file, concurrent writer)
   once. Low risk, independent.
3. **Merge SIP into one `SipLine` with outbound and inbound.** (Done, slice 05.24b, for the process half: `SipLine` in
   `sip-line.ts` owns the baresip child, the `accounts`/`config` files and the `ctrl_tcp` reader; `BaresipLine` and
   `SipPhone` keep their call logic on top. The `LiveCall`/`PhoneCall` side was not moved.) A single class that spawns baresip, owns `accounts`
   and `ctrl_tcp`, and exposes `PhoneCall` (already in `phone.ts`); `BaresipLine.call` becomes a thin dialog runner
   over it. Deletes about 300 lines of duplicate setup (leak 7); lets the direct mode answer calls. Risk: high
   (real SIP behaviour; needs a test PBX), keep the `PhoneCall` fake as the test seam.
4. **`Prompts` catalog.** One module owning every spoken line (`SAYS`, `TALK_SAYS`, `mac-says`), exporting
   `allPrompts(directory, pin): string[]` computed from the same table the flows use. Removes the manual
   `fixedPhrases` list and the prose coupling (leak 5); a test asserts every prompt a flow speaks is in the list.
   Low risk. Enables candidate 1 and 5.
5. **`NaturalVoice` into three modules. DONE (05.24a).** `engine-runtime` (WorkerProc, queue, RTF), `SentenceCache`, `CallAudio`
   (`PromptClipCache`, `ReadBackClips`, `renderCallClips`, line conversion). The call-script import (leak 6) moves into
   `CallAudio` only, so the engine no longer knows `CallScript`. Medium risk.
6. **Move readiness into the daemon.** `GET /control/voice` returns `setup: { ready, stepsLeft, steps[] }`; delete
   `PhoneCallsChecklist` rules (leak 8). Swift keeps drawing only. Needs a Mac release (daemon change). Medium, low user risk.
7. **Shared `voice-constants.ts`** for values the add-on and Mac must agree on (speech rate, PIN tries/length, hold
   defaults) with a test that imports both users. Trivial; fixes leaks 2 and 3.
8. **Add-on bundle boundary check.** A test that bundles `gateway-entry.ts` and fails if fleet/cliq code gets pulled
   in (today `voice-channel.ts` and `relay-setup.ts` pull cliq, safe only by file placement). Cheap guard.

## 7. Open questions for the owner

- Should call-in need the Mac to be the only transcriber and decider, as now, or may the add-on handle yes/no on its
  own to cut latency? Recommend: keep the Mac as the decider (security rule: add-on never supplies text).
- Is direct mode (Mac registers with the PBX) still wanted, given the gateway wins when both exist? Recommend: keep
  it for now but freeze features; decide after candidate 3 shows its cost.
- Should the voice vocabulary (memo, call, gateway, line, clip, Duck, Pond) go into `GLOSSARY.md`? Recommend yes, so
  "memo" vs "message" vs "voicemail" stops drifting.
- Four TTS engines (Kokoro, Qwen3, Ming, Chatterbox) with separate venvs: keep all? Recommend keep Kokoro plus the
  one expressive engine picked in `docs/voice-tts-bakeoff.md`; drop the rest to cut the engine code.
- Is the "pick by voice" and "talk" mode used? If not, drop `voice-pick.ts` (264) and `talk-flow.ts` (146) before the split.
