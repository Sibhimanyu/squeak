# 26. Members run their own Ducks (Beta)

Owner 2026-11-30: turn on "phase 2" as a Beta feature. Today `pondOwnThreads` (`SQUEAK_POND_OWN_THREADS`) is off and
only lets a Member start a Duck on their own Mac in a joined Git Pond; the Room's "which Mac runs this Duck" field is
never set (`room.ts:174`); `docs/spec.md:520` calls it direction only.

## Decisions

- Planned now, built after phase 5, labelled **Beta** everywhere it shows; specs 02, 11 and 21 are shaped for it.
- Git Ponds only: a Member's Duck works on its own Stream on the Member's Mac and pushes it to the Pond's remote; other
  Macs see the Stream through git; merging into Main stays the Owner's.
- A Member's Duck uses the Member's own Claude or Codex account and the Member's approvals; the Owner never approves it
  and the Owner's Mac never runs it.
- It joins the same sealed Room: posts, questions, Tasks, threads. The decider (Owner's Mac) may give it Room Tasks only
  if the Member allows "my Ducks take Room Tasks". It shows as "Asha's Kiwi" with "on Asha's Mac".
- A third Pond policy setting `runOwnDucks`: off (default) or Members, with per-person overrides; Ask the Owner (spec 13) works for it.
- A Member's Mac asleep: "Asha's Mac is away"; its Tasks wait; after 30 minutes the decider may offer to hand them on.

- Git access: when the Owner allows `runOwnDucks` for someone, Squeak offers "Add Asha to the GitHub repository"
  (the Owner's GitHub sign-in sends the invitation); a Member who cannot push gets a read-only Duck that says why.
- A folder Pond shows "Put on GitHub to let people run their own Ducks" (existing Put on GitHub flow).
- The Owner sees a Member's Duck like any Duck (its chat unless the Member makes it Private); its Streams list under
  "Asha's Mac" in the sidebar; its pushes show as Stream changes.

## Which Mac runs a Task (owner, 2026-11-30)

- A Mac is **ready** for a Pond when it is online, holds the Pond's repository, its person turned on "my Ducks take
  Room Tasks", and the Pond policy lets them run Ducks. The daemon keeps the ready list per Pond; the Room header shows
  it ("3 Macs ready").
- A Task card shows "Runs on: Asha's Mac ▾" before it starts. Default: the Mac of the existing Duck the decider picked;
  else the Task maker's Mac if ready; else the Owner's Mac. The maker or the Owner may change it, choosing only ready
  Macs.
- A chosen Mac with no free slot, or away before starting: the Task waits 5 minutes, then falls back to the Owner's Mac
  with a line in the Task thread ("Asha's Mac is away; Sibhi's Mac took it").
- The Task uses that Mac's owner's account and says so ("uses Asha's Claude"); no one can send work to a Mac whose
  person has not turned on "take Room Tasks".
- Plain words in the Room ("run it on my Mac") are understood by the decider; the menu covers the rest.
- The Owner's Mac stays the one decider (ADR 0001); Members' Macs only accept or refuse.
- Tests: ready list from the four conditions; default choice order; fallback after 5 minutes with its line; refusal when
  "take Room Tasks" is off; "run it on my Mac" sets the Mac.

## Claims and approvals (owner, 2026-11-30)

- A Task has one claimant Mac at a time; a claim lapses when that Mac sleeps or goes away and the Task returns to the
  decider.
- The approver of a step is the account whose credentials it uses: the Owner for the Owner's Ducks, Asha for Asha's.
- Placement by load: the decider picks the ready Mac with the fewest working Ducks, capped at 3 per Mac by default;
  offline Macs are skipped, never woken.
