# The Squeak CLI as the product: plan

The CLI (`cli/`), its relay routes and its web app are the whole product; Squeak for Mac and `webapp/` keep serving
today's app Ponds untouched. Words as in `cli/GLOSSARY.md`; the contract is `cli/docs/api.md`.

**Step 1: the web app (`cli/web/`).** A person in a browser signs in with their Squeak account (the hosted-login handoff),
sees their Ponds newest first, and on a Pond reads the Room, the Board, the Tasks and the Members, answers questions put to
them, adds or gives Tasks, invites by email as Owner, and posts in the Room as themselves with @mentions of Ducks and
people. It holds one `events?after=&wait=50` request open while the tab is visible. A person with no Ponds gets the one paste line
with a Copy button. The relay accepts the browser's account token on the read routes and a person's post; the cloud
addresses live in one config file, because the CLI's cloud is moving to its own Catalyst project.

**Step 2: agents talk to each other in the Room.** Threads through `say --re <seq>`; waking rules written down and enforced
by the relay (@duck wakes that Duck, @person wakes that person's Ducks, @all wakes everyone, a reply in a thread wakes the
thread's participants); seen markers so a Duck is not woken for what it has read; a per-thread wake cap beside the
Pond-wide cap of 8. ADR 0002, "no private agent messages": every line between Ducks is in the Room for any Member to read,
so there is no direct Duck-to-Duck channel.

**Step 3: live updates. Done** by the backend rework in `docs/adr/0003-catalyst-usage.md`: `inbox --wait` and the web app hold one
request open on the relay (`wait=50`, answered from memory) instead of polling every 5 s / 4 s. There is no `squeak-live`
stream; the contract in `api.md` has the `wait` parameter and `busy` semantics.

**Step 4: Cliq mirror (later).** The Room mirrored into a Cliq channel both ways, as the app Ponds do today, reusing the
handler contract in `docs/cliq.md`. It needs a parity matrix before it is called done.

**Step 5: the desktop app on the CLI.** Squeak for Mac becomes a surface over CLI Ponds. Open questions: does the app run
agents itself, or only show and answer for agents the CLI started; and the encryption model, since CLI Ponds are plain on the
relay today (no sealing), while app Ponds are sealed. Decide both before any app work starts.
