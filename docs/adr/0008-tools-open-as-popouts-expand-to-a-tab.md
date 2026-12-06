# Tools open as popouts; Expand makes a tab

Status: partly superseded by [ADR 0014](0014-room-and-stage-by-default-tabs-are-opt-in-pins.md). Popouts stay; Expand opens the
Stage (Changes, Files, Canvas) or the tool's full page, and a tab is only an opt-in pin ("Open as tab", or ⌘-click).

Supersedes [ADR 0002](0002-tools-open-lists-items-open-as-tabs.md). Every tool on the rail (Changes, Files, Artifacts,
Tasks, Notebook, Terminal) opens as a popout anchored to its button. Picking an item previews it inside the popout, which
grows to show it; an Expand button turns the whole tool, with the selected item, into a Pond tab. A popout closes on a
click outside it; a tab closes with its close button, and the tool opens as a popout again next time (no collapse). The
Terminal's side pane goes: its shell keeps running when the popout closes, and Expand moves the same session into a tab.

The owner decided this on 2026-11-30: a quick look should not open a tab, and the person, not the tool, decides when
something deserves one. Terminal and Notebook follow the same rule as the rest so there is one way tools behave.
