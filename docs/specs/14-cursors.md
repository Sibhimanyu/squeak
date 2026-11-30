# 14. Cursors: one rule, on by default

Owner report 2026-11-30: links in chat text (and many other clickable things) show the arrow, not the hand.

## Cause

The hand is opt-in: `pointerHand()` (`macos/Sources/SqueakMac/PointerHand.swift`) is used about 50 times against about
840 buttons and tap handlers. Text links are runs in an NSTextView (`SelectableText.swift`, SqueakMarkup) assumed to
show the hand itself; hosted in SwiftUI scroll views its cursor rects do not apply, so links show the arrow.

## Decisions

- One rule: the hand over anything that opens or acts; the I-beam over selectable or editable text; resize arrows on
  dividers; the arrow elsewhere. System controls (menus, the window toolbar, standard sheet buttons) keep the Mac's arrow.
- The hand comes from the shared styles: every custom `ButtonStyle`, the tappable-row, pill and chip modifiers apply
  it, so no view adds it by hand.
- The chat text view sets the cursor itself from tracking (hand over a link run, I-beam over text): links in replies,
  file paths, inline chips, bare URLs.

## Known cases (owner reports)

- Links in chat text show the arrow.
- Room author names and avatars (underline on hover, open the Duck) show the arrow.

## Tests

Source scan: no `onTapGesture` or custom button outside the shared clickable styles; unit test of the text view's
cursor-for-point (link run → hand, text → I-beam). Checked on the worktree debug build, not by capture windows.
