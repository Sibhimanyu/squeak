# 25. Canvas: one model with artboards, any export, web pages

Owner decisions 2026-11-30 (before the architecture review):

- One canvas model for everything: a canvas holds artboards of any size. No use-case kinds (slide, poster, logo
  sheet, social post) in code, prompts or tool schemas; a Duck never asks "what kind of canvas" to pick a size.
- Proper export to whatever the person wants, per artboard or the whole canvas.
- The canvas also builds and previews web pages.

Architecture review in progress; findings, candidates and the chosen design are added below.

## Today (review 2026-11-30)

- A canvas is a folder `canvases/<slug>.canvas/` in the Pond (`canvas.json` + one self-contained HTML file per artboard +
  `assets/`), written by agent tools (`canvas_create/add/update/open`) and the Mac editor through daemon routes
  (`server.ts:1508-1553`); artboards render in WebKit with page JS off (offscreen snapshot pool, `CanvasRender.swift`;
  editor `CanvasEditor.swift` + `canvas-edit.js`); a watcher pushes changes (`canvases.ts:593`).
- Kinds are hard-coded in both daemon (`CanvasKind`, `KIND_SIZES`, `templateFor`, `canvases.ts:11-72,164-198`) and Mac
  (`Canvases.swift:9-34`, `CanvasEdit.presets`, "+ New canvas" menu, copy), in the `canvas_create` schema and in every
  thread prompt (`CANVAS_LINE`, `thread-context.ts:82-83`). That prompt is why a Duck asks "What kind of canvas?".
- Export is Mac-only: PDF of all artboards, PNG 1x/2x (`CanvasRender.swift:146-183`, `CanvasModel.swift:277-295`). No
  JPG, SVG, PPTX, HTML, ZIP or video; Ducks and the web cannot export.
- Web pages: `show` opens an HTML file in a page viewer with JS on (`ArtifactWebPage`); no dev server, no multi-file
  page, no localhost preview. Artboards are single static HTML with JS off.
- Members get a view-only `.canvasbundle`; the web only names canvases ("Open on your Mac").
- Candidates: canvas format module in the daemon (source of truth, no kinds); one export module callable from Mac,
  Duck and web; an artboard source module (inline HTML, multi-file page, live URL); fold `canvas_open` into `show`;
  Room card projection without `kind`; split `CanvasEdit.swift`.

## Decisions (2026-11-30)

Format and kinds

- The daemon owns the canvas format: a title plus artboards of any size; no kinds anywhere (code, Mac, tool schemas,
  prompts, Room cards, tests, `docs/ponds.md`). "+ New canvas" makes a blank canvas with one artboard; size presets are
  only shortcuts. The Duck's instructions say "make artboards at whatever size the work needs".

Editing

- No hand editing in the canvas. The editor toolbar (select, text, shape, image, undo, redo) and the visual editor go:
  `CanvasEditor.swift`, `Resources/canvas-edit.js`, the edit history and `EditMerge` in `CanvasEdit.swift`, the
  whole-HTML save route. People change a canvas by asking a Duck (composer below, pins). Kept for the person: view,
  zoom, select artboards, rename/reorder/delete artboards from a menu, export, pin comments.

Artboard sources

- Each artboard has a source: **design** (one HTML file, scripts off), **page** (a multi-file site in the canvas folder,
  scripts on, artboard size = viewport, e.g. desktop, tablet and phone side by side) or **live** (a localhost dev
  server a Duck in this Pond started, at one or more viewport sizes).
- Safety: live loads only `localhost` from servers a Duck in this Pond started and is never relayed; page artboards
  read only their canvas folder; Members on the web see snapshots.

Export

- Formats: PNG, JPG, WebP; PDF (a page per artboard); SVG (from the render); HTML (standalone folder or ZIP); PPTX
  (each artboard a full-slide picture, its text as notes). One artboard, a selection or all; 1x to 4x. No video for now.
- Export runs in the daemon (headless WebKit) so the Mac, a Duck (new `export` tool) and the web get the same files;
  results land in the Pond as artifacts.

Prompting while viewing (applies to every item tab: canvas, file, image, changes, expanded tools)

- A composer stays docked at the bottom of the tab, addressed to the Duck that made or opened the item ("To Upma ▾",
  switchable to any open Duck or New Duck; with none, the last Duck you talked to in this Pond).
- The message carries what you are looking at as a removable chip: canvas + selected artboards or element, file +
  selected lines, the image.
- You stay on the tab: a compact strip above the composer shows "Upma is working…", its short reply and Open chat;
  the item updates live; detail stays in the Duck's chat (spec 21).
- Click a point on an artboard to drop a pin; the message refers to it and the pin stays as a comment until the Duck
  resolves it.

Tools and Room

- `canvas_open` folds into `show`; Room canvas cards drop the kind.

## Modules (architecture review, report `$TMPDIR/architecture-review-canvas-20261130.html`)

1. Canvas format module in the daemon (source of truth; Mac draws `/native/canvases` detail).
2. Export module in the daemon (one entry for Mac, Duck tool, web).
3. Artboard source module (design, page, live; JS policy, read root, reload) designed with 1.
4. `show` as the one way a Duck opens something.
5. Room canvas card projection without kind.
6. `CanvasEdit.swift` mostly deleted with the editor; what stays (artboard management, bundle) split by concern.
   Order: 1 with 3, then 2, then 4-6. The docked composer is shared with every item tab (`ItemComposer` over spec 21's
   Conversation).

## Tests

No kind in any schema, prompt or card (scan); a Duck asked for a canvas makes one without asking a kind; export golden
files per format from a fixture canvas; a page artboard renders at three viewports; a live artboard refuses a
non-localhost URL; the docked composer sends with the context chip and the strip shows progress; a pin round-trips to
the Duck and resolves.

## Names (owner, 2026-11-30)

- The feature is **Canvas**, labelled **Beta** everywhere people see it (tab title, rail popout, "+ New" menu, Room
  cards, Export sheet, web): "Canvas · Beta".
- An artboard is a **Pad** in short UI ("Add a Pad", "3 Pads", "Export this Pad"); its icon is a lily pad, and the full
  name **Lily Pad** appears in longer places. Hovering a Pad's lily-pad icon is a small easter egg:
  a playful line picked at random from a short set (about 12, e.g. "Ducks hop from pad to pad.", "Every great idea
  starts on a lily pad.", "Quack. This pad holds one frame of your Canvas."), never the same twice in a row, only on the
  icon (never on controls that act). Hidden extra: clicking the icon three times makes a tiny duck hop across the Pad
  (reduced-motion: a ripple instead). The lines live in one list with the Words module (spec 05).
- Code keeps `canvas` and `artboard`; only words people see change.

## Canvases for Members and Viewers (owner, 2026-11-30)

- The Host Mac renders each Pad to a snapshot image and uploads it sealed to the Pond's blob store whenever it changes
  (debounced). Members on Mac and web see the same Canvas viewer drawn from snapshots, with "Updated 2 min ago"; when the
  Owner's Mac is offline the last snapshots stay.
- Page Pads: an "Interact" button loads the sealed page bundle in a sandboxed frame, scripts on, no network (strict
  CSP). Live Pads are snapshot-only remotely (localhost is not reachable).
- Members: view, zoom, pin comments, and prompt through the docked composer following the Pond policy (`reachDucks:
room` → the Canvas's thread, the Duck picks it up per spec 21; `direct` → the Duck). Export runs on the Host Mac; when
  offline, PNG and PDF are made from snapshots and other formats wait.
- Viewers: view and zoom, plus PNG or PDF export from snapshots; no pins, no prompts.
- Every Canvas in a shared Pond is visible to its Members, except Canvases made by a Private Duck.
- No public links for now (sealed-content rule); revisit as an expiring view-only link only if asked.
- Storage: snapshots at 2x, at most 5 MB each; past 500 MB per Pond the oldest are removed, keeping each Pad's latest.
  The `.canvasbundle` to Members goes.
- Tests: a Pad change re-uploads its sealed snapshot; web and Mac Member viewers draw the same fixture; Interact frame
  cannot reach the network; Viewer cannot pin or prompt; Private Duck canvases never upload; quota pruning keeps latest.

## Resolved comments (owner, 2026-11-30)

Pins and comments on Pads go to the Duck, which marks each resolved; the Canvas and its Task card show "3 of 5
resolved".
