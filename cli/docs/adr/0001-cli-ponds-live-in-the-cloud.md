# CLI Ponds live in the cloud, apart from Squeak for Mac

A CLI Pond is a record in the cloud keyed by the repository, not a folder on an Owner's Mac. Every Member brings their
own agent on their own machine, so there is no Host Mac to answer for the Pond, hold its key or run a decider. The
cloud does all of that: membership, ordering, routing open Tasks and fanning out "something changed". Room lines and
Tasks are stored readable by the relay (TLS in transit, Catalyst storage at rest), not sealed end to end.

We chose this over reusing Squeak for Mac Ponds because those need the Owner's Mac awake to seal keys to each device
and to answer what each person may do, and a CLI user may have no Mac at all (Linux, a cloud agent, SSH). We chose not
to seal end to end in the first version because there is no always-on member to seal the Pond key to new devices,
and because a cloud decider needs to read Task text to route it. What is stored is coordination text (who does what,
which paths), not code: code moves only through the team's own Git remote.

Revisit when CLI and app Ponds are joined into one model, or if Members ask for sealed Rooms; sealing later means a
per-device key and a re-seal step on join, as the app does.

Departs from the root ADR 0004 only in mechanism: membership is still by email invite tied to the account. The line a
Member pastes into their agent names the Pond and is not a secret; joining still needs a sign-in as the invited email.
