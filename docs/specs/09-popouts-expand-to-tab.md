# 09. Tools open as popouts; Expand makes a tab

Owner request 2026-11-30, ADR 0008 (supersedes ADR 0002).

## Today

`WorkPaneRail.swift`: Changes, Files, Artifacts and Tasks open a one-shot popover list and picking an item opens it as a
Pond tab; Notebook opens straight as a tab; Terminal is a side pane (`WorkPanePane.swift`).

## Design

- One `RailTool` presentation: `.popout` always. A popout shows the tool's list; picking an item previews it inside the
  popout (it grows to list + preview). An Expand button in the popout header turns the tool, with its selected item,
  into a Pond tab (the tab shows list + item, more room). A popout closes on an outside click; no collapse from a tab.
- Terminal: popout; its shell session is owned by a store, not the view, so closing the popout keeps it running and
  reopening or Expand shows the same session. The side pane goes.
- Notebook: popout with Expand, same as the rest (its own redesign is spec 10).
- Tasks: picking a Task previews it; its "Open Duck" action still opens the Duck.
- One `ToolHost` view draws a tool's content in either container (popout or tab) so the two never drift; tools provide
  content, not containers.

## Tests

Each tool opens as a popout; Expand produces a tab with the same selection; outside click closes the popout; Terminal
session survives close and Expand (same process); no tool still opens a side pane; source scan: no tool view chooses its
container.
