# 15. Images in chats open as a tab, with a hover preview

Owner report 2026-11-30: clicking an image in a prompt opens Apple's Quick Look panel.

## Cause

The inline image chip calls `QuickLookPanel.shared.show(url)` (`macos/Sources/SqueakMac/InlineChips.swift:51`)
instead of Squeak's own viewer (`ArtifactViewer`, used for artifact tabs).

## Decisions

- Clicking an image (in a sent prompt, in the composer before sending, or one a Duck shows) opens it in Squeak's viewer
  as a new Pond tab; if that image is already open, its tab is selected. Quick Look is not used for images.
- Hover shows a small preview popover after about 300 ms: about 240 pt wide, aspect kept, file name and pixel size;
  hides when the pointer leaves.
- A composer image not yet sent opens from its pending file the same way.
- Other files (PDF, documents) keep Quick Look for now; they move to Squeak's viewer with spec 09's popouts.

## Design

One `ImageChip` used by the composer, transcript and shown-image cards: `open()` → `openPondItem(.image(path))`
(dedupe by path), `.imageHoverPreview(path)` modifier shared with spec 14's clickable style (hand cursor).

## Tests

Click opens a tab and a second click selects it; pending image opens; hover preview appears after the delay and hides on
exit; no `QuickLookPanel` call for image types (source scan).
