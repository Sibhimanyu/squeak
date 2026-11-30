# 18. Room polish

Owner request 2026-11-30: the Room should be improved beyond the post format (spec 17).

## Decisions

- The hover action bar floats at the top-right of the message, overlapping its top edge: a small pill (background,
  thin border, soft shadow). Showing it never moves rows. Order: Reply, Make task, Copy, ⋯ (Open Duck, Details,
  Delete on your own posts). Today it hangs under the row by an offset (`RoomFlatRows.swift:70`) and overlaps the next.
- Messages by one author within 5 minutes group: avatar and name once, tighter spacing.
- The time shows on hover at the row's right edge; the first message of a group always shows it, small and grey,
  beside the name.
- Duck headings use the Duck's name, never its chat title (follows ADR 0007: Closed keeps the name).
- Every code review finding below is in scope.

## Tests

Hover shows the bar without changing row frames (layout test on `RoomRowPlan`); grouping rule table test (author,
gap); first-of-group shows the time; heading uses the Duck name for an Open and a Closed Duck.

## Code review findings (2026-11-30, all accepted; order: 1, 2, 3, 5, 6, 8, 10, then the rest, then web parity)

Mac files under `macos/Sources/SqueakMac/` unless noted. Order of severity.

1. No loading or failed state: a loading or failed Room is blank (`PondRoomView.swift:347`); older pages fail silently.
   Fix: loading skeleton, "Couldn't load the Room" + Try again, spinner row for older pages.
2. Jargon in first-run and failure copy ("Update Squeak's host…", "pond", "Choose who this goes to"); empty state is one
   dense paragraph. Fix: plain copy, "<Owner>'s Mac", headline + two short lines.
3. Own messages and people hard to tell apart: grey initials for every person, all names one colour, own marked by a faint
   2 pt line. Fix: stable per-person tint; clear "You" treatment.
4. Mention picker: no "No one called …" state; choosing removes the typed text and only sets a "To X" chip. Fix: empty
   state, inline mention chip in the field.
5. Sending: pending and "Not sent" are 11 pt; a Member's message while the Owner's Mac is off stays "Sending…" forever.
   Fix: proper failed row with Retry; "Waiting for <Owner>'s Mac" under the message.
6. Jump-to-latest only appears when something new arrived; no count. Fix: always a ↓ button off the bottom; "3 new
   messages".
7. Unread divider drawn on the left only, low contrast. Fix: line both sides or a pill; checked contrast.
8. Clicking anywhere on a row opens a Duck's chat (`RoomFlatRows.swift:57`); a person's avatar opens "the Duck it went
   to". Fix: only name, avatar and an explicit Open chat act; person avatars do nothing.
9. Hover bar unreachable by keyboard; VoiceOver lacks Copy and times. Fix: focusable rows reveal the bar; full actions.
10. Light mode: hard-coded white tints on ask options and offers. Fix: `Theme` tokens, same hover on both.
11. Inline cards have five widths and two left insets; working row shows avatar and glyph. Fix: one card width, one
    inset; one working signal.
12. Centred system lines mixed with left-aligned rows; quiet line not a real button. Fix: one alignment, real Button.
13. Task card: uppercase "WAITING/BLOCKED/DROPPED", machine-sounding routing line, Drop without confirm or undo. Fix:
    sentence case, "Pixel is on it", undo for Drop.
14. Place chip and new-Stream flow speak git ("→ on feature/x", "Branch name", "isn't a name git accepts"). Fix: plain
    words for where the work happens.
15. Ask card: no "Answer sent", failed answer leaves it dimmed forever. Fix: show the choice and "Sent to Pixel";
    restore with an error on failure.
16. Broken images stay grey tiles; long person messages offer "Open in Pixel's chat". Fix: retry tile; inline Show more.
17. Times forced to 24 h `en_US_POSIX`; comment "Sent" never resets. Fix: locale time style; reset.
18. No person presence or typing (covered by Q91).
19. Web diverges (no mentions, attachments, reply, unread, jump; raw "Task: working"). Fix: shared wording tables, then
    parity (Q97).
20. Type sizes below the scale (9-11 pt) and raw radii. Fix: DESIGN.md §4.2 scale and `Radius` tokens; 12 pt minimum for
    readable or pressable text.
