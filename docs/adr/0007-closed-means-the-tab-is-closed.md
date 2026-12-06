# Closed means the Duck's tab is closed

Status: amended by [ADR 0014](0014-room-and-stage-by-default-tabs-are-opt-in-pins.md). The Duck's Open flag is still the daemon's one
flag, but it is no longer "its tab is open": a Duck has no tab by default, and a pin neither opens nor closes it.

A Duck is Open when its tab is open and Closed when its tab is closed; nothing else. The daemon keeps the one flag per
Duck (Pond-wide), the Mac's tab bar draws the Open Ducks, and closing or opening a tab is the only way the flag changes,
apart from a Closed Duck being given work, which opens its tab. Nothing closes on a timer: the 1-hour idle close
(`retireIdleDucks`) and the Mac-only tab list go. A Closed Duck keeps its name, stays on the Room's roster (dimmed), and
the decider and other Ducks may still give it work. A Closed Duck that asks something does not open its tab; the question
shows in the Room and in Needs you. Only the Owner's tabs set the flag; Members reaching a Duck directly open its chat as
a page without changing it.

The owner decided this on 2026-11-30: two separate ideas of "open" (the Duck's state and the Mac's tabs) confused people,
and Closed quietly changing a Duck's name and whether it can get work made it feel like the Duck had gone away.
