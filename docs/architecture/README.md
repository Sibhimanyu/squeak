# Architecture maps

One map per area, written 2026-11-30 from the code as it was (read-only survey). Each has: purpose, modules, data,
seams, leaks, ranked deepening candidates, owner questions. Vocabulary: deep module, interface, seam, leak
(mattpocock `codebase-design`).

- `native.md`: session host (`src/native/`)
- `fleet.md`: daemon core, `/state`, hook ingress (`src/fleet/`, `core`, `shared`, `utils`, `adapters`)
- `flotilla.md`: Ponds, members, invites, policy, cloud sync (`src/flotilla/`, `src/cloud/`)
- `channels.md`: phone bridge, app wiring, Telegram, Cliq, the add-on boundary
- `voice.md`: memos, calls, TTS, SIP (`src/voice/`)
- `relay.md`: Catalyst relay (`cloud/catalyst-relay/`)
- `mac-core.md`, `mac-views.md`: Squeak for Mac
- `web-and-phone.md`: web app; iPhone boundary only (iPhone deferred)

## Themes across the maps

The same rule is written in several places; each theme is one deep module that owns it, in the daemon, with surfaces
drawing what `/state` sends.

1. **Chat status.** Busy / needs-you / activity / rollup precedence / "recent" window exist in about five daemon copies
   (`host.ts`, `placement.ts`, `workspaces.ts`, `fleet/types.ts` vs `fleet/needs-you.ts`, `attention.ts`) and again in
   Swift (`NeedsYou.swift`, `StatusRollup`, `ChatMark`, ~91 raw state checks in 27 view files), web and iPhone. They have
   drifted (`stalled` missing on Mac, `answer`/`plan` vs `question`).
2. **Pond standing and membership.** Role checks outside `decide`: 59 in `service.ts`, 7 Mac files, web `parts.tsx`/`Pond.tsx`;
   the Mac defaults an unknown role to Owner in 8 places; the web ignores per-person overrides in `needsYouOf`. The relay
   keeps membership in five stores reconciled by hand.
3. **Shared wire shapes.** Web room/duck readers are comment-linked twins of `src/flotilla`; kind lists, id/email regexes,
   `InviteState` declared several times; `relay/fake.ts` has no contract test.
4. **Route tables.** `hook-ingress.ts` (2,569), `native/server.ts` `route()` (1,090 lines), relay `handler.js` (2,315),
   `remote-bridge.ts` (6,463), `NativeHostClient.swift` (1,464): if-ladders where a table with per-route auth belongs.
5. **God objects split along seams.** `FlotillaService` (5,215), `MemoInbox` (1,839), `SqueakApp` (2,935), Mac `AppModel`
   (2,744 + 12 extensions), `store.ts` (146 methods, public `db`), `room-tasks.ts`, `agent-tools.ts`.
6. **Residue.** `conductor*` names in the core model (~150 in `fleet/`, 67 `conductorSessionId`), Firebase branches in
   Ponds/cloud, ~177 "older daemon" fallbacks in Swift, relay legacy aliases, add-on-only helpers in core.
7. **Small shared pieces.** ~30 hand-written atomic JSON writers, four rate limiters, five relative-time formatters, ten git
   wrappers, duplicated constants (voice timings, invite TTL).
8. **Duck lifecycle (owner, 2026-11-30).** Closed is set by a 1-hour idle timer as well as by hand, and changes name,
   roster, routing and hand-offs; Mac tabs are a separate Mac-only list. Proposed: Closed means the tab is closed.

## Decisions (owner, 2026-11-30)

- Closed means the tab is closed: one daemon flag, no idle timer, Closed keeps name and can get work (ADR 0007).
- The themes above are the plan's backbone, in order 1 to 5; 6 and 7 run alongside as independent quick wins.
- The Mac drops every "older daemon" fallback: the app ships its own daemon.
- `conductor*` names leave the core model (`hostSessionId` etc.); the phone wire keeps the old names as aliases until
  the iPhone's next release.
- Firebase leaves Ponds and cloud code; the phone channel and Cliq stay on Realtime Database for now.
- One spec per theme in `docs/specs/`; the owner's change list is folded into the themes.
- Chat status decisions: see `docs/specs/01-chat-status.md`.
- Pond standing decisions: see `docs/specs/02-pond-standing.md`.
- Specs 03 to 08 in `docs/specs/` cover the rest; product calls made 2026-11-30: one ChatFeed, one Words module (Mac
  wording), Telegram and Cliq kept but isolated, machine and usage kept as their own areas, QR pairing deleted,
  pick-by-voice and talk mode dropped, `job` renamed `task`, phone nonces persisted.
- Toolbar tools: popouts with Expand to a tab (ADR 0008, spec 09).
- Notebook becomes Memory with a list interface (spec 10).
- Pond expands to Streams; duck_streams the one record (spec 11).
- `/` list from the daemon with built-in /compact (spec 12).
- Ask the Owner for access (spec 13).
- Cursor rule on by default (spec 14).
- Images open as tabs with hover preview (spec 15).
- The Room is the shared record (ADR 0009, spec 16).
- Room posts as cards (spec 17).
- Room polish (spec 18).
- Collaborative Room: threads, reactions, presence, unread (spec 19).
- Heresay update applied with the go (spec 20).
- Thread and Duck chat are one conversation (ADR 0010, spec 21).
- Start a Duck (spec 22, architecture review in progress).

## Architecture review (2026-11-30)

Report: `$TMPDIR/architecture-review-20261130-1203.html` (14 candidates). Mapping: 1 → spec 01; 2, 7 → 02; 3 → 22;
4 → 21; 5 → 04; 6, 10-14 → 05; 8 → 03; 9 → 11. Order: 01; then 02 with 22; then 03, 21, 04; then 05's splits; voice last.

- UI polish list (spec 23).
- Acceptance checklist of the owner's real cases (spec 24).
- Canvas (spec 25, review in progress).
- Build plan: `docs/specs/PLAN.md`.
- Members run their own Ducks, Beta (spec 26).
- Desk surfaces: popout, floating duck, Quick message (spec 27).
