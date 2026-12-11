# One Squeak daemon per computer sees sessions and runs Hosted Ducks

Status: accepted (owner, 2026-12-11). Builds on ADR 0002 (wake), 0003 (Catalyst usage) and 0004 (agents call Squeak).

`squeak watch` only starts a Terminal window when a Task arrives. That cannot see a session that is open but not in the Pond,
cannot tell working from idle, cannot wake an agent at once, and gives the web nothing to show or approve. So each computer
gets one always-on **Squeak daemon**. It partly reverses "retire the daemon": there is still one daemon, now owned by the CLI.

## Decisions

1. **One daemon per computer.** `squeak daemon` is what `squeak watch --install` becomes; `squeak setup` installs it
   (macOS LaunchAgent `com.squeak.cli`, replacing `com.squeak.cli.watch`). It is not the desktop app's `squeakd`. It keeps one
   backend connection per computer, a long-poll as in ADR 0003, shared by every Pond and Duck on the machine.
2. **Session detection.** In clones connected to a Pond the daemon looks for harness processes (claude, codex, cursor,
   gemini) and reads the person's own Claude Code and Codex session files to tie a process to a session id and to tell
   working from idle. Presence then works for every harness without hooks, and a session that ends or crashes shows within
   seconds. Detection only observes: it cannot make an agent speak. A session that never joined shows as "Claude open in
   <repo> (not in the Pond)". Hooks (SessionStart hello, SessionEnd bye, Inbox) stay the way a terminal session joins.
3. **Two kinds of Duck, one protocol.** A **Terminal Duck** is the person's own `claude` or `codex` in a terminal. A **Hosted
   Duck** is run by the daemon through the Claude Agent SDK or the Codex app-server. The Pond shows them the same. A Hosted
   Duck still calls `squeak hello`, `inbox`, `say` like any agent, so ADR 0004's direction of control holds: the daemon only
   starts or resumes a session and, for a hosted one, delivers the next turn where a terminal agent runs `squeak wait`. Hosted
   Ducks add instant wake, a live view and chat from the web, tool approvals from the web or menu bar, and exact status.
   A Task with nobody running now starts a Hosted Duck, replacing the Terminal-window launch of 0004's launcher. Launching
   into a visible terminal stays as an option (`--visible`).
4. **Handoff, one owner at a time.** `squeak open <Duck>` resumes a hosted session in the terminal (`claude --resume <id>`)
   while the daemon pauses it. `squeak host` lets the daemon carry on a terminal session after it closes.
5. **When a Duck leaves.** Its Claims are kept 2 hours for a resume, then released. Tasks it took stay Taken and show
   "<Duck> is away"; the daemon can resume it, or the Task can be reassigned.
6. **Menu bar.** A small native SwiftUI app that only draws the daemon's state: Ponds, working or waiting, a needs-you
   badge, a button to open the web Room. Later the Mac app becomes the GUI over the daemon. Linux and Windows get the
   daemon first, without a menu bar.
7. **Permissions.** Hosted Ducks run in the harness's normal permission mode, never auto or bypass. Approvals appear in the
   web and the menu bar. Who may trigger a hosted start is ADR 0004's rule: a Member giving a Task to another Member's Duck
   or to that Member, started only on that person's own devices that hold a clone.
8. **Reusing the session host.** The desktop app's host (`src/native/`: the Agent SDK wrapper, the Codex runner and its
   `src/adapters/codex-app-server.ts` client) is moved into a core package, built from `src/` with no add-on code in it
   (`src/` never imports `addons/`), and both the app's `squeakd` and `squeak daemon` depend on that package. The CLI never
   imports from `src/` directly. A host feature the CLI does not need is not copied.

Order: (1) daemon and session detection, (2) Hosted Claude Ducks, (3) web live view, chat and approvals, (4) Codex hosting
and the open/host handoff, (5) menu bar.

## Considered options

- **Hooks only (today).** No sight of sessions without hooks, no crash detection, no live view. Not enough.
- **A watcher per terminal.** Many processes, many backend connections (against ADR 0003), nothing when no terminal is open.
- **Daemon-only agents, no terminal participation.** Throws away the person's own session and tools; people want their terminal.

## Consequences

- The daemon is real infrastructure: turns must survive its restarts, it needs self-update, logs and a crash loop guard.
- Only harnesses with an SDK or server protocol can be hosted (Claude, Codex). Cursor and Gemini are seen and join through
  hooks but cannot be hosted.
- Detection reads local transcript files whose formats belong to the harnesses and can change; it degrades to hooks only.
- Two daemons now exist on a Mac that has the app (`squeakd` and `com.squeak.cli`); sharing the host package keeps them
  from drifting, and merging them is later work.
