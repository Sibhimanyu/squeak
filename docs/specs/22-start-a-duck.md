# 22. Start a Duck: one module decides, the Mac opens what it says

Owner report 2026-11-30: "Start a duck" on a new folder Pond (StuTalk: empty plain folder, no git, local, Owner) does
nothing. Not fixed now; done with the specs. The owner asked for this to go through an architecture review
(`improve-codebase-architecture`); findings and the chosen design are added below.

## What is known

Several Mac modules each decide whether and where a new Duck starts: `PondStartThread.offer` (asks for a Git remote,
`PondLogic.swift:373`), `PondThreadEntry.resolve` (`StartThreadStreams.swift`), `NewThreadTarget.resolve` ("a plain
folder starts only in a stream that exists", `NewPages.swift:108`, contradicting ADR 0003), `PondDashboard.startThread`
(`PondDashboard.swift:349`), and a refusal note (`ponds.note`) that is not visibly shown. The daemon adds
`canStartHere` (`src/flotilla/mount.ts:106`).

## Decisions so far

- The daemon answers "may this person start a Duck here, where, and if not why"; the Mac opens what it says.
- A folder Pond always starts in its folder (ADR 0003); Streams are never required.
- A refusal always shows its reason under the button (and Ask the Owner, spec 13, when askable).

## Tests

The StuTalk case end to end (empty folder Pond → New Duck page → Duck runs in the folder); every entry point opens the
same decision.

## Trace (2026-11-30, code only, not run)

- Dashboard button: `PondStartThread.offer` falls back to "needs a Git remote" when `canStartHere` is missing and refuses
  with a sentence that is false for an owner's folder Pond (`PondLogic.swift:329,380`); the refusal goes to `ponds.note`,
  a muted footnote that `.onAppear` clears (`PondDashboard.swift:92,133,358`). If `ponds.native(key:)` is nil it falls to
  global ⌘N logic instead.
- Sidebar "+", New duck, Main row, ⌘N in a Pond: `openNewMainThread` → `NewThreadTarget.resolve` applies "a plain folder
  starts only in a Stream that exists" and silently redirects to New pond or another Pond's New branch
  (`NewPages.swift:127-146`). A test pins this wrong rule (`NewPagesTests.swift:306`).
- The daemon accepts a folder start (`startInProject`, `ChatStarter` run in the folder); the Mac vetoes it first.
- Other entry points: Room decider and Tasks (`modelFor` fails on a brand-new Pond: "no chat to take a model from");
  `start_chat` bypasses `decide("start-thread")`; Member requests repeat the remote rule (`mount.ts:~390`); the Planner
  has its own folder rule (`server.ts:~289`).
- Folder kind is tested in about 15 places; refusals go through three channels (`ponds.note`, `native.note`, composer
  `error`); "Viewer" refusal has three phrasings. ~3,400 Mac lines and ~1,700 daemon lines on the path.

## Design

One daemon module, built on `ChatStarter` (it already resolves folder / Main / Stream), owns: may this person start;
which Mac runs it (here, the Owner's Mac by signed request); where (Pond-wide in the folder by default, a Stream or Main
only when named, never required); agent, model and mode defaults (with a default when the Pond has no chat yet); and the
refusal as one sentence plus a reason. `/state` carries the answer per Pond; every entry point (dashboard, sidebar +,
⌘N, Room decider, Tasks, @mention, `start_chat`, Member requests, Planner) calls it. Deleted: `NewThreadTarget`'s stream
rule, `PondThreadEntry`, `PondStartThread.offer`/`places`, `NewChatIn` place logic in ducks mode, `startInProject`, the
second front door (`openNewMainThread` vs `startThread`), `ponds.note`/`native.note` for starts.

## Tests (added)

A shared fixture of Pond kinds (git, folder, remote, no remote, shared, Viewer) with the expected answer, used by daemon
and Swift tests; each entry point opens the same answer; `start_chat` refused under policy; a brand-new Pond gets a
default model; the refusal shows next to the control.

## Decisions (2026-11-30)

- The deep module is `ChatStarter`, deepened; every entry point calls it and `/state` carries its answer per Pond.
- A brand-new Pond's default model: the person's default from Settings, else the newest Claude.

## Second report (2026-11-30, 12:11)

Starting a Duck in StuTalk from the New duck page showed "This pond is only on this Mac until you invite someone." with
Try again, yet the Duck (Poppy) started and answered; the Pond row then showed a warning mark. That sentence is
`LOCAL_ONLY` (`src/flotilla/service.ts:193`), thrown by cloud-only steps (`changeRole`, `rotateKey`, `setPresence`, a
profile update) when the Pond is local: one of them runs as part of or after the start and its refusal is reported as
the start's failure.

Decided: a start is one operation with one result. It reports failure only when the Duck did not start; steps that only
matter for a shared Pond are skipped for a local one (never thrown); any later step's failure is shown on its own
control, not as "couldn't start". Test: StuTalk case shows no error and no warning mark, and the Duck runs in the folder.

## Duck roles (owner, 2026-11-30, Factory study)

Roles are plain files in the Pond (name, short description, model and effort, allowed tool kinds), e.g. Reviewer,
Designer, Tester; Pond files override personal ones. Pick a role when starting a Duck; the decider may use them. A
brand-new or unavailable model falls back to a named second model; light steps use a small model.
