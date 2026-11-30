# 27. Desk surfaces: menu bar popout, floating duck, Quick message

Owner request 2026-11-30. Phase 5, beside the item-tab composer (spec 25). Mock approved before any work.

## Today

- Menu bar popout (`MenuBarPanel.swift` + `Popup*.swift`, ~2,300 lines): built around the old chat list ("N chats"),
  session view, usage and controls; no Ponds, Ducks, Room, Needs you or Tasks.
- Floating duck (`FloatingDuck.swift`, ⌃⌥H): four still images (asleep, working, needs you, offline), no animation;
  clicking opens the menu bar popout at the top of the screen.
- Quick message (`QuickComposer.swift` + `QuickContext.swift`, ~1,200 lines; double-tap ⌃ or ⌥): smeared doubled
  placeholder; "To" shows the chat title, not the Duck, plus an agent tag; key hints float outside the panel; a yellow
  breathing glow (`QuickComposer.swift:462`) muddies the glass.

## Decisions

Popout content (one view, two anchors)

- Needs you first (questions, approvals, Ask-the-Owner requests; answer inline); Working now (Ducks working, grouped by
  Pond, working glyph, one-line status); Rooms (unread and mentions per Pond); a Quick message composer at the bottom.
  A row opens it in the app; usage and controls move into a small ⋯ menu.
- The menu bar icon opens it under the icon; clicking the floating duck opens the same content anchored to the duck,
  arrow on the side with room.

Look

- Real glass: Liquid Glass on macOS 26, system material before; soft depth, continuous corners, spring open motion.
  Popout and Quick message share it.

Floating duck

- Animated from `brand/mood-sprites/`: idle bob and blink; working paddle (matches the working glyph); needs you hops once
  and shows a count badge, gently again every 30 s until seen; offline dims and sleeps; hover leans toward the pointer;
  click squish; drag tilt and wobble on release; a happy flap when a Duck finishes. Reduce Motion: cross-fades only.
- Never takes focus; follows across Spaces; hides in full-screen apps unless something needs you; ⌃⌥H shows or hides.
- Dropping a file or image on the duck opens the popout composer with it attached.
- A reply arriving within a few seconds of a Quick message shows in the duck's bubble.

Quick message

- One composer: the same as the item-tab composer (spec 25) and the popout's, styled as a centred floating glass panel.
- "To Poppy · StuTalk": the Duck's name and avatar, Pond muted, no agent tag; ▾ lists your Ducks newest first, "The
  Room" per Pond, and "New Duck in…"; typing @ switches the target.
- Offers context as removable chips, never silently: selected text in any app, the front window's title or URL, a
  capture button for a screenshot.
- After send: one line "Sent to Poppy · working…", fades after 2 s; ⌘↩ sends and opens the Duck's chat.
- One accent ring, calm at rest, gently moving while dictating; hints inside the panel under the field; one crisp
  placeholder line.

## Modules

One `DeskGlance` view (Core data from the daemon's `/state`: needs you, working, rooms) drawn in both anchors; one
shared composer (spec 25's `ItemComposer`) with a floating style; `FloatingDuck` as a sprite animation driven by one
mood value from the daemon. Deleted: the old popup session and chat-list views, the Quick composer's own target and
context code.

## Tests

Glance data from a `/state` fixture; both anchors draw the same rows; duck mood table (state → animation) and Reduce
Motion path; drop on duck attaches; Quick message target shows the Duck's name and never an agent tag; no hint outside
the panel (layout test); context chips never attach without a click.

- A Needs you row opens the Duck's chat with the question pinned (Factory study).
