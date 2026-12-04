# Room as a channel

Mockup only. Open `index.html` directly: it is self-contained, makes no network requests, and embeds the approved duck from `brand/logo/png/squeak-duck-full-color-64.png` unchanged. No Swift implementation, host behavior or navigation changes are part of this deliverable.

The room is a conversation first: a persistent channel identity, compact chronological messages, a composer aligned to the channel edges, and replies beside the conversation. The sidebar is context for the mock; its labels do not specify a replacement for Navigator or pond navigation.

## Preview files

- `wide-1440.png`: 1440 × 1100, conversation with the thread beside it.
- `narrow-900.png`: 900 × 1100, conversation using the available width; thread starts closed.
- `empty-1440.png`, `empty-900.png`: a room before its first message.
- `loading-1440.png`, `loading-900.png`: initial read, matching message skeletons, a small Tide placeholder and disabled send.

Use the top-right **Preview** controls to switch states, or open `index.html?state=empty` / `index.html?state=loading`. These controls are for reviewing the mock and are not product chrome.

Members opens the member list. Search filters the fixture messages. Reply / Threads opens the thread; the close button returns the space to messages. At widths below 1150px, the thread overlays the right edge instead of squeezing the main column. The composer can append an escaped local sample message; nothing leaves the page. Attachment, task, full-update and navigation controls explain their intended destinations with a local notice. Reaction and copy buttons are visual placeholders, not working persistence or clipboard flows.

## Tokens, spacing and type

Uses the Mac warm opaque scale from `DESIGN.md` §3.2: `bg #13100C`, `sidebar/surface #1C1915`, `surface-raised/selected #26221E`, `selected-strong #312D29`, `ink #ECE7E2`, `muted #AFAAA5`, `subtle #7B7772`, white 10% / 20% borders. The brand yellow `#FFDA1A` is reserved for Send. No external fonts: system UI, with system mono for task identifiers. Icons are inline SVG at 1.5px stroke. Avatars use the real brand duck; people use neutral initials.

| Element | Metric |
| --- | --- |
| Context sidebar | 218px wide; 180px at 900px |
| Channel header / message tabs | 68px / 39px |
| Channel side inset | 24px wide; 20px at 900px |
| Message avatar / avatar-to-text gap | 34px / 12px |
| Message text | 14px / 22px, regular |
| Sender name | 14px / 20px, semibold |
| Metadata and actions | 12px, tabular times |
| New sender | 9px lead + 7px row padding |
| Consecutive message | 3px row padding, no repeated name/avatar |
| Message measure | Up to 920px; no centered feed-width cap |
| Inline update / task | Up to 630px / 640px, left-aligned to message text |
| Task card | 8px radius, 12px inner inset, 1px border |
| Composer | Full channel width minus side insets; 10px radius |
| Reply panel | 320px beside the feed; 330px overlay below 1150px |

Messages themselves have no bubble, fill, border or card padding. The Duck update uses a quiet 2px rule and metadata. A task keeps a bounded surface because it contains an object with checklist and destination. Neither becomes a full-width dashboard tile. The channel, row highlight and composer take the available width, while long text has a readable measure. The member list and thread never take space from the outer sidebar.

## Grouping and hover

Group adjacent messages from the same stable author when they are within five minutes. A different sender, day divider, unread divider or system event starts a new group. Only its first message shows the avatar, name and full timestamp. Continuations keep the same text column, exposing a compact time in the avatar gutter on hover. The fixture demonstrates Mithu at 5:21 and 5:24 under one identity; source data must supply stable ids, author, time and message order.

Hover or keyboard focus reveals Reply, reaction, copy and more actions. The toolbar floats over the upper trailing edge, uses no layout space and never changes row dimensions. One toolbar is intentionally held visible in the conversation preview to show its design. Production removes that demonstration class. Actions retain accessible labels and visible keyboard focus. Reduced Motion holds the loading pixels still.

## Changes against today's PondRoomView

1. Replace the narrow centered feed with a left-anchored channel whose hover rows, dividers and composer span its width.
2. Add a channel subheader with pond identity, member entry point and visible search. Keep the existing shared pond switch/navigation above it; do not introduce another navigation owner.
3. Render ordinary Duck posts as unboxed messages. Keep structured updates compact, put status beside their metadata, and preserve full detail access.
4. Preserve sender grouping, unread/date dividers, attachments, failure/retry and the existing draft/send paths. Do not truncate every post into a large headline tile.
5. Keep task objects inline beneath the message, with a compact checklist, owner and Open Duck destination.
6. Keep threads in the room's own panel; the main composer remains aligned with the main conversation, and the thread has its own reply draft.
7. Match empty and loading states to this channel geometry rather than a centered report card.

Implementation handoff: retain the incoming `RoomItemsCache` and its feed revision/stamp; do not move feed building/folding back into the SwiftUI body. Render the host's computed fields and permissions rather than deriving new status or task rules in the view. The HTML fixtures illustrate presentation only.

References: [Slack channel tabs](https://slack.com/help/articles/32562841868307-Add-and-manage-tabs-in-channels-and-direct-messages), [Slack threads](https://slack.com/help/articles/115000769927-Use-threads-to-organize-discussions), [Cliq threads](https://help.zoho.com/portal/en/kb/zoho-cliq/user-guides/conversations/threads/articles/threads-in-cliq). The three-part channel/conversation/thread arrangement also follows the familiar Discord channel model; no third-party artwork or stylesheet is copied.

## Validation and rendering

Rendered in headless Chrome at both widths, without opening windows. Checked all six screenshots, no horizontal page overflow or JavaScript page errors, plus member open/close, narrow thread open/close, search filtering, local sample compose, empty-state switching and disabled loading composer. Browser work is isolated from the real app and daemon.

To reproduce a PNG on this Mac (use a fresh temporary Chrome profile and change the width/state/output as needed):

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless --disable-gpu --hide-scrollbars --no-first-run \
  --user-data-dir="$(mktemp -d /tmp/squeak-room-mock.XXXXXX)" \
  --window-size=1440,1100 \
  --screenshot="$PWD/wide-1440.png" \
  "file://$PWD/index.html"
```

The reference Swift commit `6754ea38` and `/tmp/squeak-room-channel` branch are not approved implementation and must not be merged as this mock's deliverable.
