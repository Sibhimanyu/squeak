# Other gotchas

Telegram, the single fleet process, lint, ask-format, call voices.

- **Telegram needs `parse_mode`.** Without it markdown arrives as literal `##`
  and `**`. Everything goes out as HTML via `markdownToTelegramHtml`, with a
  plain-text retry if Telegram rejects the markup.
- **Messages cap at 4096 characters.** Use `splitMarkdown`, never truncate.

- **Only one process may run the fleet.** Two would bind the same hook port
  and send every notification twice. `createFleetRuntime` belongs to the
  daemon alone.
- **Lint configs resolve `files` patterns against the directory eslint runs
  from**, so they must be repo-relative — a config whose patterns match nothing
  passes everything, which is worse than no linter.
- **Conflict-marker pre-commit hook:** symlink `scripts/check-conflict-markers.sh` as `.git/hooks/pre-commit` (`ln -sf "$PWD/scripts/check-conflict-markers.sh" "$(git rev-parse --git-path hooks)/pre-commit"`); run under that name it checks only staged files and passes empty, amend-only and delete-only commits (`check-conflict-markers.test.ts`).

- **Agents are told how to ask, so a closing question becomes buttons.** The text lives in
  `src/fleet/ask-format.ts` (`ASK_FORMAT_TEXT`; its examples are run through `parseChoices` in
  `ask-format.test.ts`, so change the parser and the text together). The question goes _above_ the lettered
  options (`A) ...`, `(recommended)` marks one), because that is what the parser reads. `squeak install-hooks`
  writes `<support dir>/ask-format.sh` (a static script printing a `SessionStart` `additionalContext`, no
  network, exits 0) and a `SessionStart` entry in `~/.claude/settings.json`, plus a delimited block
  (`<!-- squeak:ask-format:start/end -->`) in `$CODEX_HOME/AGENTS.md` (`~/.codex`); both back up first and
  `uninstall-hooks` removes only these. `SQUEAK_ASK_FORMAT=off` then `install-hooks` removes it.

- **The voice JSON stores (`src/voice/` call-state, settings, favorites, callbacks, clip-store, ...) write through
  `src/utils/json-file.ts`**; only `natural-setup`/`natural-cache` rename files themselves (`atomic-write.test.ts`).
- **Voice constants (PIN format and tries, the memo activity window, menu size, audio rates) live in `src/voice/voice-constants.ts`**;
  it imports nothing, so the Home Assistant gateway bundle stays free of fleet and Cliq code.
- **Every spoken line is written in `src/voice/prompts.ts`** (call-in `SAYS` and menus, the Mac's refusals and outcomes, call-out
  scripts, waiting lines, status readouts), never as a literal where it is said. It imports only `voice-constants` and types
  (the gateway bundle pulls it in). It also computes the lists made ahead: `callInTiers` (the uploaded set; `inboundPromptTiers`,
  `inboundPrompts` and `uploadPrompts` in `inbound-flow.ts` only delegate and cut to the audio budget), `macSays` (what
  `prepareMacSays` records) and `fixedPhrases` (idle prewarm). A new `SAYS` key needs a `SAYS_GROUP` entry (it does not compile
  without), and a new export needs a `ROUTES` entry saying how it is prepared (`upload`, `mac`, `idle`, `readback`,
  `directory`, or `live` with a reason). `prompts-scan.test.ts` fails on a sentence written anywhere else in `src/voice/` (its
  allow-lists carry reasons) and on an export with no route; `prompts-pin.test.ts` pins every line and prewarm list to
  `prompts-pin.fixture.json`, so change wording on purpose and regenerate with `PIN_WRITE=1`, never to make a move pass.
- **Talk mode and pick by voice are gone (05.21).** No `talk-flow.ts`, `voice-pick.ts`, `talk`/`pick` wire messages or
  `pickByVoice`/`talk` directory flags; menus are the keypad's and a call is read, not talked through. Do not add a voice
  loop back without a new spec. What stayed and why: `docs/voice.md` "Cut: talk mode and pick by voice".

- **Call voices were chosen by a measured bake-off; read it before changing one.** `docs/voice-tts-bakeoff.md`
  (2026-10-31, 22 variants of 11 local TTS models on the M5 Pro: Whisper WER on the 8 kHz phone copy, seconds per
  line, memory, what each emotion control does) and the rerunnable harness `scripts/tts-bakeoff/` (`CONTRACT.md` is
  the brief for adding a model; `envs/`, `out/` stay out of git). WER says the words survive the line, never that the
  emotion is right: that needs ears. Qwen3 VoiceDesign re-invents its voice every render; CustomVoice's
  Chinese-native speakers garbled "Squeak".

- **Room moments on Telegram and Cliq** (`src/fleet/room-moments.ts`, host side `src/native/room-moments.ts`, route
  `GET /native/projects/<id>/room/moments?since=<seq>`): exactly three moments leave a Pond's Room, each one short card
  (Pond, Duck or Member, one line) and sent once (`room-moments.json`). A Duck asking a person (a `needs` post, or a
  Duck's @mention of a person who has posted or is a Member; never a Duck-to-Duck mention, a hand-off or the `agents`
  level), a Task becoming `blocked`, and a Member's Task waiting for the Owner's approval, which carries Approve and Drop
  that run the host's own Task actions (`fleet:room:<a|d>:<handle>` on Telegram, `room:<approve|drop>:<handle>` on Cliq;
  Cliq buttons need the two-way relay). They ride the existing rules via `shouldPushRoomMomentTo`: a mute stops all; ask
  is the `question` switch and blocked is the `stalled` switch, both held in quiet hours; approval is the `approval`
  switch and quiet hours do not hold it. Everything else in the Room (status posts, messages, other Task states) sends
  nothing; keep it that way. A Pond's first look only sets its cursor, so history is never announced.
- **Edit and delete Room posts** (19.4, flag `roomPostThreads`; `Room.editPost`/`deletePost`, routes `PATCH`/`DELETE
/native/projects/<id>/room/posts/<postId>`, `src/native/room-edit.test.ts`): only the author edits (a Duck's new text is
  voice-checked); the Owner may also delete any post in their Pond. A delete keeps the row as a tombstone (served with
  empty text and `deletedAt`; "Message deleted" is the client's wording). An edit reaches a Duck only if the new text
  @mentions it (open Ducks only, never reopens). `room-sync` rewrites a post whose editedAt/deletedAt changed.

Cliq's tables (`cliq_card`, `cliq_pending`, `cliq_seen`) are `CliqStore`'s (`src/cliq/cliq-store.ts`, 05.16), not `FleetStore`'s.

## Telegram, Cliq and voice share one reply rule (05.15b)

`src/channels/chat-route.ts` holds `FleetReplier`, `canReplyFromCard`, `canTakeMessageNow`, `deliveredText` and the
reply-turn rule. Each surface keeps its own stamp format and refusal words: Telegram `turnStamp(replier, target,
"text-or-id")`, Cliq and voice `"text"` (`textStamp` for a message already in hand), the phone `"id"`. Do not
re-implement the comparison in a channel; call `replyMatchesTurn`.
