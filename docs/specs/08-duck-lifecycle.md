# 08. Duck lifecycle: Closed means the tab is closed

Decided 2026-11-30, ADR 0007.

## Problem

Ducks close on a 1-hour idle timer (`room.ts:1041` `retireIdleDucks`) and by hand (`AppModel+Ducks.swift:105`); a
one-time migration also closed Ducks idle over 24 hours. Closed releases the Duck's name (`store.ts:1987`), hides it from
the roster, stops the decider choosing it (`placement.ts:162`) and blocks hand-offs (`agent-tools.ts:940`). The Mac's
tabs are a separate, Mac-only list, so tab and Duck disagree.

## Design

- The daemon's per-Duck `open` flag is the tab: the Mac tab bar draws the Open Ducks of the Pond; closing a tab sends
  `open: false`, opening sends `open: true`. The Mac-only tab list goes (tabs for non-Duck items such as files keep
  their own list per ADR 0002).
- No timer: `retireIdleDucks` and its scheduler go.
- Closed keeps the name (no release to the pool), stays on the Room roster dimmed, and may be chosen by the decider
  and given hand-offs; being given work opens its tab.
- A Closed Duck that asks something does not open its tab; the ask shows in the Room and Needs you.
- Only the Host Mac sets the flag; a Member reaching a Duck directly opens its chat as a page.

## Tests

Closing a tab closes the Duck and the reverse; an idle Duck stays Open; a Closed Duck keeps its name; the decider can
choose a Closed Duck and doing so opens it; a Closed Duck's question appears in Needs you without opening.

## Stop (owner, 2026-11-30)

Stop ends the Duck's current turn and its Ducklings (part of that turn). A Task it holds stays held, marked "Stopped by
Sibhi", until someone continues or drops it.
