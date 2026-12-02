# 05. Big modules split along their seams

Theme 5. Decided 2026-11-30. Every split is a pure move (no behaviour change, `npm run ci` green before and after); the
people journey (`people-journey.relay.e2e.test.ts`) is the gate for Pond code.

## Splits

- `FlotillaService` (5,215): `PondRegistry` (local Ponds, `ponds.json`, snapshot), `Membership`, `Invites`, `Sync`,
  `ThreadHub`, `StartQueue`, behind a facade for `mount.ts`; the prototype monkey-patching at `service.ts:5190-5215`
  becomes explicit wrapping. After 02 and 03.
- `MemoInbox` (1,839; done 05.23: `call-in-*.ts`, `memo-inbox.ts` is a facade) into a `CallInSession` with directory, intake, confirm, hold and new-chat parts, after a `Prompts`
  catalog owns every spoken line (`SAYS`, `TALK_SAYS`, `mac-says`) and computes the prewarm list (no hand list in
  `fixedPhrases()`). Pick-by-voice (`voice-pick.ts`) and talk mode (`talk-flow.ts`) are dropped first.
- Voice: one `SipLine` replacing `baresip-line.ts` + `sip-phone.ts` (direct mode kept, frozen); `NaturalVoice` into
  engine runtime, sentence cache, call audio; phone-call readiness ("N steps left") computed by the daemon
  (`GET /control/voice` `setup`), `PhoneCallsChecklist.swift` draws it. All four voices stay.
- `SqueakApp` (2,935): composition root only; voice wiring to `src/voice/voice-host.ts`, channels to their folders;
  `addonConfigFor` once.
- `store.ts` (146 methods): one schema module, no public `db` (`planner.ts`, `pond-notebook.ts` get methods), the read
  query the fleet observer needs exported from the store instead of its own SQL.
- `host.ts`: list-row projection and compaction policy out. `room-tasks.ts` and `agent-tools.ts` split; tools are thin
  adapters over Room and Tasks (the Room's `agentPost` owns rate limit and writing check; the tool only reports).
- One model-writer port for title, decider, finish and summaries (on-device first, Haiku fallback kept).
- Rename `job` to `task` in code (no wire or database change).
- Mac: `AppModel` (2,744 + 12 extensions) into feature models injected by environment; view-embedded stores
  (`PondRoomStore`, `ArtifactsStore`, `HistoryModel`) move to Core; settings views split by section.
- One **ChatFeed** view over a Core `FeedSource` for the chat, Pond thread, Room and popup (popup a compact style).
- One **Words** module (Core and `src/shared`): counts, plurals, relative time, status lines; the Mac's wording wins
  where surfaces differ.
- Telegram and Cliq each in their own folder over a shared chat-app command layer (`radar`, `snooze`, `unmute`,
  `usage`, `hooks`, `help` from one list). `/snooze` mutes everything, the card button snoozes one chat. The shared
  reply rule ("must name the chat's current turn") lives once, with a "who handles this chat" model used by phone,
  Telegram and Cliq. The Cliq card tables leave `FleetStore`.
- Keep-awake, lid, heat, hotspot and power to `src/machine/`; usage to `src/usage/`; `native-phone.ts` to `src/remote/`.
- `FleetMonitor` stages declared with their ordering.

## Tests

Each split moves its tests with it. New where a seam appears: `Prompts` (every line used by a flow is prewarmed),
`ChatFeed` (same rows for the same source in each style), `Words` table test, command layer (same help from one list).

## Decisions (2026-11-30, architecture review)

- The native store's database is private; every reader (including the fleet observer) asks through named methods.
- `FlotillaService` splits into Pond registry, Membership, Invites, Sync and Duck threads behind a thin front for the
  routes, only after specs 02 and 03, as pure moves.
- Mac `AppModel` splits into feature models (Ponds, Chats, Room, Settings, Updates, Voice) passed by environment; no view
  reaches `AppModel.shared`. Ponds first.
- `SqueakApp` only wires modules: voice wiring to the voice module; phone commands to one gate plus a handler per kind.
- One model writer for titles, decider, finish lines, summaries, Room cards and trace lines (on-device, then Haiku,
  checked by RoomVoice where it writes for people).
- Voice call-in and the Prompts catalog come last.
