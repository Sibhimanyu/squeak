# Room threads and Duck tabs replace the zoom

Supersedes the zoom half of [ADR 0014](0014-room-and-stage-by-default-tabs-are-opt-in-pins.md) ("a Duck zooms in its Pond's
Room, the work card grown") and the Room v3 rule "a Duck click in the Room always zooms".

The Room is the chat experience. A click on a Duck, its card or its message in the Room, or Reply on a message, opens a thread
with that Duck in a temporary panel on the right of the Room, like a Slack thread with a person; Esc or ✕ closes it and the
Room stays visible beside it. The daemon decides which messages belong to the thread (the person's messages to the Duck, the
Duck's replies, Room messages addressed to it, its questions and approvals, a tool burst as one line); the Mac only draws it.
What the person writes in the thread goes straight to that Duck's chat, quoting the message they replied to.

The Duck tab is the high-control experience: the full chat (tool and skill calls, steps, every message), the Duck tab chat as
it was before the zoom, on today's shared chat state. A click on a Duck anywhere outside the Room (the Dashboard, the sidebar,
Search, a notification, a deep link) and the thread's "Open Duck" button open it directly. The zoom card (`RoomZoom`,
`RoomZoomLayer`, `DuckChatCard`) is deleted.

The Stage's prompt box is the Room composer: it posts to the Room with the open work attached as context and the Room's router
picks the Duck; the Mac no longer guesses one.

The owner decided this on 2026-12-06: the zoom tried to be both the quick conversation and the full control surface and was
neither; a thread keeps the Room in view, and the tab gives back full control.
