# 23. UI polish (small visual fixes)

Collected from owner reports, 2026-11-30 onward. Each item: what is wrong, cause, fix, test.

## 1. The Pond wash at the top

- Wrong: the Pond-colour gradient at the top does not feel fluent: visible banding, a visible end, hard edges at the
  sidebar, the right rail and the title bar.
- Cause: `WorkbenchCentre.swift:161` draws a two-stop linear gradient (colour → clear) of fixed height
  (`Metrics.header + Metrics.tabStrip`), only behind the centre column, starting below the title bar.
- Fix: an eased multi-stop fade (smoothstep curve, no visible end), about twice as tall, starting at the window's very
  top under the unified title bar, continuing under the right rail as one surface; the sidebar keeps its own material.
  The Duck page's top surface (`duckTop` in `PondWash.swift`) uses the same curve so every page matches.
- Test: `PondWash` stop table test (monotonic, eased, ends at 0); layout test that the wash spans centre plus rail.

## 2. Collapsed sidebar: the Dashboard | Room switch overlaps the back and forward arrows

- Wrong: with the sidebar collapsed, the sidebar toggle and back/forward arrows sit in the title bar and the
  Dashboard | Room switch is drawn on top of them.
- Cause: the space kept free for the toggle and arrows is computed separately in at least six places with different
  formulas: some add `WorkbenchNavigation.reserve` (the arrows) and subtract `Space.l` (`ArtifactViewer.swift:185`,
  `WorkbenchCentre.swift:138,313`, `CanvasViewer.swift:46`), others leave the arrows out (`WorkbenchCentre.swift:76`,
  `PondHome.swift:30`), so Pond pages reserve too little.
- Fix: one `TitleBarInset` value (traffic lights in or out of full screen, toggle, arrows, gap) computed once and read
  by every page's top bar; delete the six local formulas (fix bottom-up, audit siblings).
- Test: `TitleBarInset` table (windowed, full screen with lights revealed or hidden, sidebar shown or hidden); source
  scan that no view adds `PaneToggle.clearance` itself.

## 3. "Powered by Flotilla"

- Sharing is powered by Flotilla (the owner's multiplayer layer, `src/flotilla/`); the feature itself is never called
  Flotilla.
- A small one-colour Flotilla logo plus "Powered by Flotilla" (muted; accent on hover; opens the Flotilla site) on
  shared-Pond surfaces only: the footer of Pond settings → Sharing and People, the Invite sheet footer, the footer of a
  shared Pond on the web, and the Members' own-Ducks Beta panel (spec 26). Not in the Room, sidebar or chat.
- The existing "Powered by <Mac> · Flotilla" line (`PondRoles.swift:3`, `PondOwnThreads.swift:28`) becomes "on Asha's
  Mac" (spec 26); Flotilla appears only in the powered-by marks.
- Logo: taken from the Flotilla project's source (its `brand-logo-sting` branch or site), added to `brand/logo/` as an
  SVG with a provenance note; drawn single-colour.
- Test: the mark appears on exactly those surfaces (source scan for the one `PoweredByFlotilla` view); no "· Flotilla"
  suffix left.

## 4. "Can Ducks check their work here?"

The Pond Dashboard shows "Ducks can check their work here" when tests, lint or a run script are found, else "No tests
found" (daemon decides; Dashboard draws).

## 5. Duckling rows show live progress

- Wrong: a Duckling row shows only its title and a dot, so long runs look frozen; the composer says "Claude reads it…".
- Fix: the row shows the current step updating in place ("Comparing class dropdowns…"), a step count, and "last update
  4s ago" that turns amber after 60 s without one; expanding lists the steps. Clicking opens the Duckling's steps as a
  read-only popout with Stop for that Duckling. The composer reads "Message Roti — reads it when the Duckling reports
  back" (the Duck's name, never the agent).
- Test: progress rows from a fixture render in order and update in place; amber after 60 s; placeholder uses the Duck's
  name.

## 6. Waits are not Ducklings

A Duck waiting on its own timer shows "Waiting until 3:40 · Cancel" in the composer strip, never "1 duckling running";
the placeholder names the Duck ("Tell Roti what to do next"), never "Claude". Test: a timer-only background task renders
as a wait with Cancel.
