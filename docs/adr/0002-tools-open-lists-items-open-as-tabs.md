# Tools open lists; items open as tabs

Status: superseded by [ADR 0008](0008-tools-open-as-popouts-expand-to-a-tab.md), and its "items open as tabs" half by
[ADR 0014](0014-room-and-stage-by-default-tabs-are-opt-in-pins.md): an item opens in the Stage; a tab is an opt-in pin.

In the Mac's new layout every page (Dashboard, Room, Duck) has the same tool rail. A tool opens a one-shot list, and
the item you pick opens as a Pond-scoped tab in the centre; only the Terminal uses a side pane. We chose this over a
side work pane per tool (built in 2.34.x) because a pane squeezed the chat, stacked header rows, needed a pin to
survive Duck switches, and duplicated its own switcher. Tabs give one place where opened things live, and the round
Duck circles plus item pills keep the look Squeak's own.
