# 01. Chat status: one rule in the daemon, surfaces draw it

Theme 1 of `docs/architecture/README.md`. Decided with the owner 2026-11-30.

## Problem

"What is this chat doing" is decided in about five daemon places (`native/host.ts:251`, `native/placement.ts:586`,
`native/workspaces.ts:71`, `fleet/types.ts:54` `needsYou()`, `fleet/needs-you.ts` `needsYouReason()`, `fleet/attention.ts`,
`native/room.ts` `threadState`/`activityOf`, `native/server.ts:588`) and again on every surface: Mac `NeedsYou.swift`,
`StatusRollup`, `StreamGlyphState`, `ChatMark`, `SessionOrdering`, `ClaudeActivity.swift`, ~91 raw state checks in 27 view
files; web `needsYouOf`; iPhone `NeedsYou.swift`. They have drifted: the phone flag and Telegram ignore failures while the
Pond count includes them; the Mac has no `stalled` and splits `answer`/`plan` where the daemon says `question`; "recent" is
four constants with different comparisons; notifications are detected on the Mac.

## Decisions

- Needs you reasons, one list: `approval`, `question`, `plan`, `looping`, `stalled`, `failed`. `plan` is its own reason
  (its buttons differ). Stalled reads "Stopped responding".
- Failures and stalls count everywhere. A failure counts until the person opens or dismisses it, or 24 hours. Telegram
  pushes stay limited to questions and approvals.
- "Recent" is one fixed 24-hour window decided by the daemon, sent as a flag; no setting.
- Notifications are decided by the daemon; the Mac only shows them and stays quiet when the daemon is down.
- Pin to top is dropped (no flow); lists stay newest first.
- The Mac keeps an optimistic overlay only for what it just did (Send shows working at once) until the daemon's next
  update; it never derives status.

## Design

One daemon module, **ChatStatus** (`src/shared/chat-status.ts`, pure, no Node imports so the web can import it for
tests): `classify(row, ctx: { helpers, asks, looping, stalled, errorSeenAt, now }) → { busy, activity, needsYou?: { reason,
text, since }, recent, notify?: { kind, title, body } }`, plus `rollup(statuses[]) → { word, counts }` for a Stream, Duck
and Pond. Every daemon caller uses it (host list rows, placement, workspaces, Room, fleet observers, radar, phone bridge,
Telegram, Cliq). `/state` and `/native/sessions` send the result on each row and the rollup on each Stream, Duck and Pond.

Mac: one `ChatStatus` struct decoded from the row; delete `NeedsYou.reason`, `StatusRollup.of`, `StreamGlyphState.of`,
`SessionOrdering`, `ClaudeActivity`, `NotificationPolicy.detect`, `HostStatusMerge` and the raw state checks in views
(views read `status.working`, `status.needsYou`). Web: `needsYouOf` reads the Duck documents' status as written by the
Owner's Mac with the same reasons. iPhone: untouched until it resumes; the phone wire keeps its fields.

## Tests

- One table test of `classify` (state x asks x helpers x looping x stalled x error age x seen) replacing the scattered
  ones; one for `rollup` precedence.
- Swift decodes fixtures produced by the daemon tests (no mirrored Swift rule tests); a source-scan test that no view
  compares a session state or role for these answers.
- Notification: daemon emits one notice per needs-you transition; none when the chat is open on the Mac.

## Depends on / unlocks

Independent. Unlocks theme 4 (route tables carry the new fields) and theme 5 (`host.ts` row projection out).

## Stalled means really stalled (owner, 2026-11-30)

Owner report: a chat looked stuck ("1 duckling working · 3m") while its Duckling logged 30 progress steps in 4 minutes
(`system/task_progress` rows, latest seconds old). A Duck or Duckling is `stalled` only after 3 minutes with no event of
any kind (progress, output, tool result); then "No progress for 3 min · Stop / Keep waiting", counted as "Stopped
responding" in Needs you. While events arrive it never reads as stuck. Test: a stream of progress events keeps the
status working; 3 minutes of silence flips it to stalled.
