# Room and Stage by default; tabs are opt-in pins

Supersedes the "items open as tabs" half of [ADR 0002](0002-tools-open-lists-items-open-as-tabs.md) and the "Expand makes a
tab" half of [ADR 0008](0008-tools-open-as-popouts-expand-to-a-tab.md); amends [ADR 0007](0007-closed-means-the-tab-is-closed.md).

A plain click never opens a tab. A Duck zooms in its Pond's Room (the work card grown); a Canvas, artifact, diff or file opens
in the Stage; a rail tool's Expand goes to the Stage (Changes, Files, Canvas) or the tool's own full page. A tab is a pin: the
person asks for one with "Open as tab" (a context menu on the item, the ⋯ in the zoom header or the Stage header) or by
⌘-clicking the item, the Duck, the card or the toolbar icon. Anything can be pinned: a Duck's chat, Terminal, Memory, a Canvas
or artifact, a diff, a file. The strip shows only pins, and with no pins there is no strip at all. ⌃Tab and ⇧⌃Tab cycle the
pins, ⌘W closes the current one (the page underneath resumes), and pins are kept per Pond and restored after a relaunch.

A pinned Duck chat draws the same `DuckChatCard` as the zoom, full height: one view, two hosts. It never draws the old chat
page or the retired Duck subheader. This brings the Duck tab back (removed in 2.44) through the new view only.

Amendment to ADR 0007: a Duck is Open or Closed by its flag, which the daemon owns, and only the Open/Closed actions (Close,
Bring back, a Closed Duck given work) change it. It is not tied to a tab, because a Duck has no tab unless the person pinned
it. Pinning does not change a Duck's flag, and unpinning or closing the pin does not close the Duck. Where ADR 0007 and a pin
conflict (a Closed Duck can be pinned and read), the pin wins: it is only a view of the chat. The zoom header's Close still
sets the flag, and also closes the pin when the pin was the surface.

The owner decided this on 2026-12-06: the Room and the Stage are where work happens, and tabs were doing a second job for
the same things. Keeping them as an opt-in makes the default calm while leaving a way to keep a few things at hand.

Amendment 2026-12-06 ([ADR 0015](0015-room-threads-and-duck-tabs-replace-the-zoom.md)): there is no zoom. A Duck click in the
Room opens a thread panel; a Duck click anywhere else opens the Duck's tab directly, so a Duck tab is no longer only a pin. The
Duck tab draws the full Duck chat, not `DuckChatCard` (deleted). Every expanded view carries a visible "Open as tab" button.
