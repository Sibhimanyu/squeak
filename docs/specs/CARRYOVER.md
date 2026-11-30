# Carryover: everything outside the specs (2026-11-30)

So the planning survives a context reset. Read with `PLAN.md` (phases, slices) and `docs/architecture/README.md`
(maps, themes, decisions).

## Where the planning lives

- Specs 01-28: `docs/specs/NN-*.md` (each has its decisions, design, tests). Plan, phases and slice map: `PLAN.md`.
- ADRs 0007-0010 (new) and addenda to 0006 and 0009: `docs/adr/`. Glossary changes: Closed, Host Mac, Memory, Canvas,
  Pad, Pond policy (`GLOSSARY.md`).
- Area maps (9), themes and every decision list: `docs/architecture/`. Architecture reports (whole codebase, canvas):
  `docs/architecture/reports/*.html`. External studies: `qm-study.md`, `humanlayer-study.md`, `factory-study.md`.
- Mocks approved 2026-11-30: `docs/mocks/2026-11-30/{room,streams-and-images,popouts-and-memory,ask-the-owner}`. Still to
  make (phase 5 prep): Canvas (Pads, export sheet, page and live Pads, docked composer) and desk surfaces (spec 27).
- Tickets: one parent issue per phase plus slice sub-issues on `Sibhimanyu/squeak` (labels `phase:N`,
  `ready-for-agent`), created 2026-11-30: phase parents #147 (1), #148 (2), #149 (3), #151 (4), #152 (5), #153 (6), #154 (7); spec 28
  placeholder #150; slice id to issue number in `docs/specs/tickets.json`. Work had NOT started; the owner starts it.

## Waiting on the owner

- Restart the session host on the owner's Mac when no chat is working (`./scripts/ship.sh --restart-host`) so the
  compact fix (2.35.8) and live image cards (2.35.7) take effect locally.
- Real tests of Mac 2.35.6+: invite a second email, join on the web, messages both ways; set Pond permissions; Delete a
  test Pond. Then close #141-#144 (and #140) and review the older open tickets (#58, #93, #99, #101, #117-#134) against
  the new plan.

## Known gaps from earlier work (fold into the plan when touched)

- Room questions are not yet rewritten in plain words (spec E follow-up; RoomVoice for asks).
- The web People page delete still uses the old wording (spec 02/03 web parity).
- iPhone counts break until its next release (iPhone deferred; keep shapes compatible).
- `SQUEAK_SMOKE_*` secrets are not set (people-journey daily smoke, #134).

## Ideas raised but not decided

- Show Claude usage when it matters ("Claude limit 90% · resets 4:10 PM") in the Duck header and the popout, so a real
  pause is never confused with a stuck chat. Proposed 2026-11-30, owner did not answer.
- Video export for Canvas (deferred until asked). Public Canvas links (deferred; would need an expiring view-only link).
- Outside triggers (spec 28): grill before slicing.

## Rules the work must follow (from the owner, standing)

Every daemon fix ships to others only through a Mac release (the app embeds the daemon). Mac releases only through the
`mac-release` agent. No capture or demo windows on the owner's screen. Ask before major UI changes (mock first). Never
`npm run build` in the live checkout. One daemon only. Never read `~/squeak-sealed` or Conductor internals. Delegate code
to Sonnet agents, review as planner. Clean up merged worktrees. iPhone deferred.
