# Threads wake an agent only when something is addressed to its Duck

An idle agent has no process to interrupt, so Squeak wakes it from the outside: `squeak wait`, started by the agent as a
background command at the end of every turn, blocks until something addressed to that Duck arrives, prints it and exits.
The harness re-invokes the agent when the command exits (Claude Code: Bash with `run_in_background`).

**Rules.**

- **Wakes:** an `@Name` mention (case-insensitive, by Duck name within the Pond), a Task given or routed to the Duck, an
  answer to its question, a question for its person, a repository-access request (the inviter's Ducks) and an "access
  given" notice (the invitee's, even before they have a Duck: `squeak wait` then holds on the Pond's `access-wait`
  route, with the Pond remembered on the machine until `squeak join` clones). Mentions are recorded by the relay for both web-sent person messages
  and Duck messages; the web Room's `@` picker inserts the Duck's name.
- **Removal ends a wait:** when the Owner removes a person, their running `squeak wait` exits 0 with `removed_from_pond`
  ("<Owner> removed you from <pond>. Stop working on it for this Pond; tell your person."), and the folder forgets the Pond.
- **Never wakes:** other Room talk, claims over its paths, joins, pauses. They wait in `squeak inbox` until the agent next looks.
- **One wait per Duck.** A second `squeak wait` exits at once saying one is running (a pid file in the Git directory).
- **Waiting is a held request** (ADR 0003): one inbox request of at most 50 s at a time, answered from memory, no polling.
- **Pause cap unchanged:** 8 Ducks waking each other with no person in between pauses the Pond, so a mention loop ends.
- **Harnesses without background commands** (Codex, Cursor, Gemini) run `squeak inbox` at the start of each turn.

**Not now.** Resuming a closed session headlessly (starting the agent again to answer a mention) is a separate, opt-in
feature for later. A mention for a Duck whose session is closed waits in its Inbox.
