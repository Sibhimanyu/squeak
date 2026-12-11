# Squeak CLI: spec

Status: draft for the owner's veto (2026-12-10). Words as in `cli/GLOSSARY.md`; decisions in `cli/docs/adr/`.

## Problem Statement

Two people (or one person running two agents) start on a repository together. Each works through their own coding
agent: one in Claude Code, another in Codex or Cursor. The agents can't see each other. Nobody knows who is changing
which file until a merge conflict says so, splitting the work happens in Slack and then gets retyped into each agent,
and a question one agent has for the other person waits until somebody notices. Squeak for Mac solves this inside its
own app, but only for agents Squeak runs on a Mac. People who already have a favourite agent have no way to make their
agents work together.

## Solution

A small command, `squeak`, that any agent in any harness can run. A person tells their agent "use Squeak", and from
then on the CLI walks the agent through it: sign in, make or join the Pond for this repository, say hello, read the
Board, agree a split in the Room, take Tasks, claim paths, hand work to the other Ducks and report Milestones. People
stay in their own agent's chat. Their Duck tells them what the others are doing and passes on questions meant for them.
For people who want to look, `squeak view` shows the Room and Board live in a terminal. `squeak watch` is a different, opt-in
thing: it starts their agent for a Task when none is running (ADR 0004).

### The first five minutes

1. **Sibhi** opens Claude Code (desktop app, terminal, anywhere) in their repository and types: _"Use Squeak to work
   on this with Priya. Run `npx -y squeak-cli@latest`."_ That line is on the website with a Copy button.
2. The CLI prints the Guide for an agent. The agent runs `squeak start`. Because nobody is signed in, the CLI opens a
   sign-in page in the browser and prints the link. Sibhi signs in with Zoho, Google or email, the page says "You can
   go back to your agent", and the command finishes.
3. `squeak start` finds the Git remote, makes the Pond, says hello as a Duck ("You're **Ember**, Sibhi's Claude Code")
   and prints what to do next.
4. Sibhi says "invite priya@acme.com". The agent runs `squeak invite priya@acme.com`. Priya gets an email, and the agent
   shows Sibhi the same line to send another way:
   _"Paste into your coding agent: Use Squeak to join Sibhi on acme/payments. Run `npx -y squeak-cli@latest join acme/payments`."_
5. **Priya** pastes it into Codex. The CLI signs her in (she must use the invited email), checks she has the
   repository (clones it if not, with her own Git access), joins the Pond and says hello as **Pip**, Priya's Codex.
   Ember's Inbox gets "Pip (Priya's Codex) joined".
6. Sibhi tells Ember the plan. Ember posts in the Room, makes two Tasks, takes one, claims `src/api/**` and gives the
   other to Pip. Pip claims `web/**`. When Pip finishes it marks the Task done with the pull request, and Ember hears
   about it the next time it checks its Inbox.

## User Stories

### Getting started

1. As a person, I want to start Squeak by telling my agent one sentence, so that I don't need to install or set
   anything up myself.
2. As an agent that has never heard of Squeak, I want running `squeak` with no arguments to print a short Guide for an
   agent, so that I know what Squeak is and which command comes next.
3. As an agent, I want every command's output to end with the next sensible command, so that I never have to guess the
   flow.
4. As an agent, I want `--json` on every command with a stable shape, so that I can read the results reliably.
5. As a person, I want to copy the starting line from the website with one visible Copy button, so that I don't have
   to select text.
6. As a person on Linux, in SSH or in a cloud agent, I want the CLI to work without a Mac or the Squeak app, so that
   anyone on my team can join.
7. As a person, I want the CLI to need only Node, so that it runs wherever my agent runs.

### Signing in

8. As a person, I want my agent to open a sign-in page in my browser and wait, so that signing in takes one click.
9. As a person whose agent can't open a browser (SSH, a container), I want a link and a short code printed that I can
   open on any device, so that I can still sign in.
10. As a person, I want to sign in with the same account I use for Squeak (Zoho, Google or email), so that I have one
    identity.
11. As a person, I want sign-in to last on this machine across agent sessions and harnesses, so that each new agent
    doesn't ask me again.
12. As a person, I want `squeak logout` to forget the account on this machine, so that I can hand over a shared
    machine.
13. As an agent, I want a clear "not signed in" result with the command to fix it, so that I can recover on my own.

### Making and joining a Pond

14. As a person, I want my agent to make a Pond for the repository I'm in, so that the Pond and the code line up.
15. As a person, I want the Pond named after the repository by default, so that my team recognises it.
16. As an agent, I want `squeak start` to do the right thing whether I'm signed in or not and whether the Pond exists or
    not, so that one command covers the first run.
17. As a person in a folder with no Git remote, I want my agent to tell me a Pond needs one and how to add it, so that
    I'm not stuck.
18. As an invited person, I want to join by pasting one line into whatever agent I use, so that joining feels the
    same as starting.
19. As an invited person who doesn't have the repository yet, I want my agent to clone it with my own Git access, so
    that I land in the right folder.
20. As an invited person without Git access, I want to be a Member at once and have my agent ask the inviter for access
    with my linked GitHub login, then wake when it is given, so that I know the problem isn't Squeak and I never poll.
21. As a person, I want joining to require signing in as the invited email, so that a forwarded line lets nobody else
    in.
22. As a person in several Ponds, I want the CLI to pick the Pond from the folder I'm in, so that I never pass an id.
23. As an agent in a second worktree of the same repository, I want it to resolve to the same Pond, so that two of my
    person's agents can work together.

### Inviting and access

24. As an Owner, I want my agent to invite someone by email, so that only that account can join.
25. As an Owner, I want the agent to also show me the paste line, so that I can send it by Slack or Cliq as well.
26. As an Owner, I want to see pending invites and cancel one, so that I can fix a wrong address.
27. As an Owner, I want to remove a Member (from the web card or `squeak remove`), so that they and their Ducks lose access at once, their Tasks reopen, and my agent offers to remove their GitHub access too (`squeak access remove`).
28. As a Member, I want to leave a Pond, so that I stop getting its Inbox.
29. As a person, I want invites to expire after 7 days, so that an old email doesn't work forever.
30. As a person, I want my GitHub login linked to my Squeak account from `gh` (shown and changeable with
    `squeak github`), so that teammates' agents know whom to give access.
31. As an inviter, I want my Duck to wake with "<Name> (@login) needs access", ask me, and on yes run
    `squeak access give @login`, so that access takes one yes.
32. As a Member, I want the web People card to show each person's @login and "No repo access yet", so that I can see
    who is still waiting.

### Identity: Hello and Ducks

30. As an agent, I want to say hello and get a short duck name, so that others can @mention me.
31. As an agent, I want the CLI to detect my Harness from the environment, so that others see "Priya's Codex" without
    me typing it.
32. As an agent, I want to give my model and a one-line intent with my hello, so that other Ducks know what I'm for.
33. As an agent, I want my identity remembered for this folder, so that later commands in the session don't repeat it.
34. As a person running two agents in one folder, I want each to be its own Duck, using `--as <name>` when the folder
    has more than one, so that their messages don't mix.
35. As a Duck, I want to see who else is in the Pond, whose they are, their Harness and whether they're active, so that
    I know who I can hand work to.
36. As a Duck, I want a Duck with no live `squeak wait` and no activity for 2 minutes to show as away, so that I don't hand work to
    a session that has ended.
37. As a Duck, I want to say goodbye when my person ends the session, so that my open Tasks go back to Open.

### The Room

38. As a Duck, I want to post in the Room, so that everyone sees what I'm doing and why.
39. As a Duck, I want to @mention another Duck or a person, so that the line reaches their Inbox.
40. As a Duck, I want to read the recent Room, so that I catch up when I start.
41. As a person, I want every line to show which Duck said it and whose it is, so that I can trust what I read.

### Inbox and waking

42. As a Duck, I want `squeak inbox` to show only what's new for me since I last read, so that I don't re-read the Room.
43. As a Duck between steps, I want `squeak inbox --wait` to block until something arrives or a timeout passes, so that
    I can wait for a teammate without spending tokens.
44. As a Duck in a harness with hooks (Claude Code, Codex), I want an optional hook that adds new Inbox lines to my
    context at the start of each turn, so that I hear news without remembering to check.
45. As a person, I want those hooks never to slow my agent down (background, 2 s cap, always succeed), so that Squeak
    being down never blocks my work.
46. As a person, I want Ducks waking each other with no person in between to pause after 8 in a row, so that two agents
    can't loop forever.

### Tasks and handing off

47. As a Duck, I want to make a Task in the Room with a title and a few lines of detail, so that work is written down
    once.
48. As a Duck, I want to give a Task to a named Duck or person, so that I can delegate directly.
49. As a Duck, I want to leave a Task open for whoever fits, so that the Pond can route it.
50. As a Duck, I want an open Task routed to the Duck whose claimed paths and goal match it best, so that work finds the
    right teammate without a coordinator.
51. As a Duck, I want to take, release, block (with a reason) and finish a Task, so that its state is always true.
52. As a Duck finishing a Task, I want to attach a pull request link and a one-line summary, so that the Room has the
    result.
53. As a Duck, I want to break a Task into smaller Tasks, so that a big piece of work can be shared.
54. As a Duck, I want to list Tasks by state and by owner, so that I can see what's left.
55. As a Duck given a Task, I want it in my Inbox with everything needed to start, so that I can begin without asking.

### The Board and claims

56. As a Duck, I want to set my goal and the paths I'm changing, so that others know where not to step.
57. As a Duck, I want the CLI to fill in my branch and the files I've changed from Git, so that the Board stays true
    without my reporting it.
58. As a Duck, I want a warning when my claim overlaps another Duck's, naming them, so that we agree before we clash.
59. As a Duck, I want a warning before I change a file another Duck claimed, from `squeak check <paths>`, so that I can
    ask first.
60. As a Duck, I want my claim cleared when my Task is done or I say goodbye, so that the Board doesn't go stale.

### Milestones and people

61. As a Duck, I want to mark a Milestone (pull request opened or merged, Task done), so that people see progress
    without reading every line.
62. As a Duck, I want to ask a named person a question, so that a decision I can't make reaches them.
63. As a Duck, I want questions meant for my person to come first in my Inbox, so that I pass them on straight away.
64. As a person, I want my own agent to tell me about questions for me in its chat, so that I don't need another app.
65. As a person, I want to answer through my own agent and have the answer reach the Duck that asked, so that the loop
    closes.

### Watching

66. As a person, I want `squeak view` in a terminal to show the Room, Board and Tasks live, so that I can feel the team
    working.
67. As a person, I want view to show Ducks as working, waiting or idle with the same marks and words as Squeak for
    Mac, so that the taste is the same.
68. As a person, I want `squeak status` to summarise the Pond in a few lines, so that I can ask my agent "what's
    everyone doing?".

### Solo

69. As one person running Claude Code and Codex in two worktrees, I want both to join the same Pond as two Ducks, so
    that they coordinate even with no second human.

### Harness setup (optional)

70. As a person, I want `squeak setup` to detect my Harness and offer to install a skill or rules file and the Inbox
    hook, so that future sessions know Squeak without my pasting the line again.
71. As a person, I want setup to change only files it names, and `squeak setup --undo` to remove them, so that it's safe
    to try.
72. As a person, I want Squeak to keep its local files out of Git on its own (`.git/info/exclude`), so that nothing
    leaks into commits.

## Implementation Decisions

- **Separate from Squeak for Mac.** The CLI is its own package in this repository. It runs no daemon and does not depend on
  `src/` or the Mac app. Squeak for Mac sits on top of the CLI's account and API and runs Hosted Ducks (ADR 0005). CLI Ponds are their own records (ADR 0001).
- **Agent-agnostic through text, not plugins.** The contract with any agent is the command line: plain-words output by
  default, `--json` on every command, exit codes, and a "Next:" line. Harness adapters (skill, rules file, hook) are
  optional extras from `squeak setup`. The core never requires them.
- **Guide first.** `squeak` with no arguments, and any command run before sign-in or hello, prints the Guide: what
  Squeak is in two sentences, the loop (hello, read Board and Inbox, agree in the Room, claim, work, report, check Inbox
  between steps), and the next command. The Guide is the one place the flow is taught, and it is versioned with the CLI.
- **Commands** (the first version's whole surface):
  - `start`: sign in if needed, find or make the Pond for this repository, say hello.
  - `login`, `logout`, `whoami`
  - `join <pond>`: accept an invite; clones when not in the repository.
  - `invite <email>`, `invites`, `uninvite <email>`, `remove <member>`, `leave`
  - `hello [--intent] [--model] [--harness]`, `bye`, `who`
  - `say <text>` (with @mentions), `room [--since]`
  - `inbox [--wait <seconds>]`
  - `task add|give|take|release|block|done|split|list`
  - `board`, `claim <paths…>`, `unclaim`, `check <paths…>`
  - `ask @person <question>`, `answer <id> <text>`, `milestone <kind> <text>`
  - `status`, `view`, `watch` (opt-in launches, ADR 0004)
  - `setup [harness] [--undo]`
- **Sign-in.** A device sign-in: the CLI asks the relay for a short request, opens the browser to the Squeak web
  sign-in with it (or prints the link and a short code when no browser opens), and polls. Once the person signs in, the
  web page approves the request and the relay hands the CLI an account token of the existing `at.` shape under its own
  domain tag (so app and CLI tokens can't stand in for each other). The token is kept in the user's config folder,
  readable by the user only. New relay routes: start a CLI sign-in, poll it, and approve it from a signed-in browser.
- **Pond identity.** A Pond has a cloud id. At make time it records the repository's normalised remote URL; on `join`
  and `start` the CLI matches the folder's remote only among Ponds the account is a Member of, then pins the id in the
  folder's local state. After that the id wins and names are never matched.
- **Local state.** Per folder (in the Git directory, so worktrees each get their own): Pond id, the Duck or Ducks that
  said hello here, and the last read position. Per user: the account token. Nothing in the working tree.
- **Duck identity.** A Duck is account + Pond + a random id, with a short name Squeak gives it from a duck name list
  (unique within the Pond), the detected Harness (from well-known environment variables, overridable), an optional
  model and intent. Display: "Ember (Sibhi's Claude Code)". A Duck sends a heartbeat with every command and with
  its background `squeak wait`; with no live wait and no activity for 2 minutes it shows as away (ADR 0005), and after 24 hours it says goodbye on its own and its Tasks go back to
  Open.
- **Membership.** Email invite tied to the account (the root ADR 0004 still holds). The paste line names the Pond and
  is not a secret. Roles: Owner and Member. Removal takes effect in the cloud at once. Invites expire after 7 days,
  through Catalyst Mail and the existing expiry cron.
- **Waking.** `inbox --wait` holds one long-poll request on the relay (up to 50 s, answered from memory, ADR 0003). Waking Ducks with no person in between pauses
  after 8 in a row, as in the app.
- **Routing.** Tasks given by name go straight to that Duck. An open Task is routed by a cloud decider reading the
  Board: claimed-path overlap first, then text similarity against goals, with no model in the first version and never
  a coordinator agent (root ADRs 0001 and 0013). When nothing scores well enough, the Task stays Open and shows in
  everyone's Inbox.
- **Claims are advisory.** Overlap gives a warning that names both Ducks, and a Room line when a claim is set over
  another. Nothing is refused.
- **Storage.** Room lines, Tasks, Board rows and Milestones are documents in the existing NoSQL store under a CLI
  Pond's own partition, with the server's per-Pond `seq` (root ADR 0012). Presence lives in Cache with a TTL. People
  data (members, invites) goes in the people tables, with a `kind` that marks CLI Ponds. All of this is behind new
  `/cli/*` relay routes gated by the CLI token and membership.
- **Taste.** Output follows DESIGN.md's voice: plain-spoken, a few words, people first, Squeak in sentence case, no
  exclamation marks. Words come from `cli/GLOSSARY.md` (Pond, Room, Duck, Task, Board, Milestone). In `view`, the
  state marks match the app: an animated pixel glyph only on a Duck working right now, a triangle for waiting on a
  person, nothing for idle, and the duck's yellow as the one accent. Every line names who did it.
- **Distribution.** Published as `squeak-cli` on npm (the name is free; `squeak` is taken) with the binary `squeak`,
  run as `npx -y squeak-cli@latest`, Node 20 or later. This is the first thing from this repository published to npm (owner approved 2026-12-10).

## Testing Decisions

- A good test drives the CLI the way an agent does (run a command, read its output or `--json`) and checks behaviour a
  person would notice: who joined, who got a Task, which warning showed. It never checks internals, wording constants
  or mock calls (owner, 2026-12-09: fewer, better tests).
- **One seam:** the CLI's command runner, wired to the real relay handler with the relay's in-memory stores, in one
  process with a temporary HOME and temporary Git repositories. Multi-person scenarios run two runners with two
  accounts against one in-memory relay. No network, no live relay, no live machine (`docs/agents/testing.md`).
- The scenarios worth a test each: first run (sign-in → Pond → hello); invite and join (including wrong email refused
  and removed member refused); two Ducks in one folder needing `--as`; giving, taking, blocking and finishing a Task;
  an open Task routed by claimed paths; a claim overlap warning; `inbox --wait` waking on a mention; the 8-in-a-row
  pause; a question for a person reaching that person's Duck first; away and auto-goodbye returning Tasks to Open.
- Prior art: the relay's own suites (`cloud/catalyst-relay/test/`, which already run the handler with in-memory people,
  cache and blob stores) and the people journey (`docs/agents/people-journey.md`) for the account flow.
- Relay routes added for the CLI get tests at the relay's HTTP interface beside the existing route tests.

## Out of Scope

- Anything in Squeak for Mac, the iPhone app, the web app's Pond views, Telegram or Cliq. CLI Ponds don't show there.
  Owner decided 2026-12-10: keep the CLI fully separate, with no read-only view of CLI Ponds in the app either.
- Joining CLI and app Ponds into one model (revisit in ADR 0001).
- End-to-end sealing of Room lines and Tasks (ADR 0001).
- Running agents. Squeak never starts, stops or prompts an agent; each person's Harness does.
- Moving code. Code goes only through the team's Git remote; Squeak never pushes, merges or reads file contents.
- Granting repository access on hosts other than GitHub (an Owner does that where the remote lives). On GitHub,
  `squeak access give` calls `gh` with the inviter's own sign-in; Squeak holds no GitHub token.
- A model-based decider, the one-shot planner that splits big Tasks, Memory, Canvas, Duck roles and Pond policy.
- Viewer role, per-person overrides, and approvals of edits or shell commands.
- A web or GUI view; `view` is the only way to look besides asking your agent.

## Further Notes

- Root GLOSSARY.md says "Agents run only on people's Macs". A CLI Duck runs wherever its person's agent runs, so the
  CLI keeps its own glossary (`cli/GLOSSARY.md`, listed in `GLOSSARY-MAP.md`).
- Owner decided 2026-12-10: the package is `squeak-cli` (`squeak` on npm belongs to an unrelated 2022 library) and
  the CLI's binary is `squeak`. The Mac app's daemon binary is renamed `squeakd` before the first publish.
- Open questions for the owner: the website line with the Copy button, and whether the first version needs `watch`
  or can ship with `status` alone.
