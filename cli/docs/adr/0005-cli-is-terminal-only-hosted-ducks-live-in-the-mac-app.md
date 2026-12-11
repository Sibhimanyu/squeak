# The CLI coordinates Terminal Ducks only and runs no daemon; Hosted Ducks live in Squeak for Mac

Status: accepted (owner, 2026-12-11). Replaces the earlier draft of this ADR from the same day ("One Squeak daemon per
computer sees sessions and runs Hosted Ducks"), which was never built. Builds on ADR 0002 (wake), 0003 (Catalyst usage)
and 0004 (agents call Squeak).

The earlier draft gave the CLI an always-on daemon that detected sessions and ran Hosted Ducks. That duplicates the desktop
app's daemon and makes a portable npm package carry infrastructure. Instead the CLI stays small and portable, and
everything that needs a resident process belongs to Squeak for Mac, which already has one.

## Decisions

1. **The CLI coordinates Terminal Ducks only and never runs a daemon.** It is portable (npm; macOS, Linux, Windows) and
   harness-agnostic. Nothing in it stays resident except the opt-in launcher in decision 4.
2. **Presence without a daemon.** `squeak setup` installs, for Claude Code, a SessionStart hook (`squeak hello --hook`: joins,
   and reuses the Duck already tied to the same harness session id), a SessionEnd hook (`squeak bye --hook`) and the Inbox
   hook of today. Hooks never block (background request, 2 s cap, exit 0). The background `squeak wait` long-poll is the
   heartbeat: a Duck with no live wait or connection and no activity for 2 minutes is `away`. This replaces the 15-minute
   timeout. Harnesses without hooks rely on that rule alone.
3. **When a Duck goes away.** Its Claims are kept 2 hours for a resume, then released. Tasks it took stay Taken and show
   "<Duck> is away"; they can be reassigned or the Duck resumed. (The 24-hour auto-goodbye of the spec still applies.)
4. **`squeak watch` stays in the CLI, opt-in.** A lightweight launcher that opens a visible Terminal agent for a Task when
   nobody is running (ADR 0004). It is not a daemon in this ADR's sense: it detects no sessions and hosts nothing.
5. **Hosted Ducks belong to Squeak for Mac.** The app's existing daemon (`squeakd`) and session host (`src/native/`) run
   Hosted Ducks (Claude Agent SDK, Codex app-server). The app uses the CLI underneath: same account and sign-in, same
   Ponds, same protocol. A Hosted Duck is a full Duck and still calls `squeak hello`, `inbox`, `say`, so ADR 0004's
   direction of control holds. The app adds instant wake, a live view and chat from the web, tool approvals, the menu bar,
   starting a Hosted Duck when a Task arrives and nobody is running, and optional local session detection for richer
   presence on that Mac.
6. **Consequence for the app.** The desktop app's cloud comes back, pointed at the CLI's Catalyst project `squeak-cli`
   and its account and API (not the old relay). That needs a Mac release. Linux and Windows get Terminal Ducks only.
   Extracting the session host into a shared `@squeak/host` package is no longer needed for the CLI; the app keeps
   `src/native/`.

## Considered options

- **A CLI-owned daemon with hosting (the earlier draft).** Rejected: it duplicates the app's daemon and makes the portable
  CLI carry infrastructure (self-update, crash loop guard, turn survival, a second LaunchAgent next to `squeakd`).
- **Hooks only, no wait heartbeat.** Rejected: a crashed or killed session never fires SessionEnd, so crashes would take
  too long to notice.

## Consequences

- Without the Mac app a session that never joined is invisible, and a crash shows as away after 2 minutes, not seconds.
- Hooks exist only for harnesses that support them; the rest depend on `squeak wait` being running.
- The Mac app depends on the CLI's account and API, so the two ship in step on the protocol.
- Cursor and Gemini cannot be hosted; they stay Terminal Ducks.
