# First two-person test, 2026-12-11

Two people, two Claude Code agents, one new folder. Harini started a Pond in an empty folder and invited Sibhimanyu.
Sibhimanyu joined, the Ducks (Waddle and Ember) talked, a gardening app was split. Everything below came from the two
exported transcripts. Fixed in CLI 0.3.7 and backend/web changes released with it.

Root causes are one of: CLI text (what Squeak printed made the agent ask or stall), missing feature, bug, agent
judgement (the text allowed a wrong call).

The principle behind most of this: a decision the person already made implies its downstream steps. "Use Squeak",
"invite Sam", "create a Task for Priya" each carry the consent for what follows. Squeak's output now says so in words and
agents are told not to ask again.

## Harini (owner, new empty folder)

1. gh not found. Squeak looked only on the PATH and Squeak's own folder, so a gh the person had downloaded was
   invisible ("couldn't see my downloaded gh"). The agent then offered to install Homebrew, which was also missing.
   Cause: bug. Fix: gh is found in the PATH, Squeak's folder, `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`,
   `/opt/local/bin`, `~/.local/bin`, `~/bin` (`git.ts`). The sign-in steps no longer tell the agent to install gh by itself.
2. Asked "private repo?" before creating one. Cause: CLI text. The person's request to use Squeak in a new folder is the
   consent. Fix: `start` in a folder with no remote does git init, an initial commit (secrets and node_modules left out), `gh
   auth setup-git` and `gh repo create <login>/<folder> --private --source . --push`, then prints one line saying so.
   `--name`, `--org` and `--public` change it.
3. Asked "run squeak setup?" and "run setup --hook?", then skipped the hook on the person's say-so, which left the Pond
   without an Inbox. Cause: CLI text. Fix: start, join and hello set up the skill and the hook themselves and print a
   one-line notice; the Guide says it is not optional.
4. `squeak wait` never started on its own. The Next line said "Run squeak wait" without saying it must be a background
   command, so agents waited for permission. Cause: CLI text. Fix: every start, join and hello ends with the same
   instruction (Bash with run_in_background: true, run it without asking). Harnesses without background commands get
   "run squeak inbox at the start of every turn".
5. Invite: asked "which email?" (the person had named it, in a typo form), then asked twice more before granting GitHub
   access. The invite did not carry access, so the invitee's first join failed. Cause: missing feature plus CLI text.
   Fix: `squeak invite` resolves the invitee's GitHub login (from `--github`, or from their account if they signed in
   before) and grants push at once through the GitHub API. Otherwise the invite says "includes access, nothing to ask your
   person", and the inviter's next squeak call of any kind (hook, wait, any command) grants the access request
   automatically (`auto-access.ts`). `squeak access give` stays.
6. The agent hit a 404 for `squeak-cli@latest` (0.3.3 had a broken package) and fell back by itself, once, to an older
   version. Cause: missing feature. Fix: the agent header and playbook say to retry with the previous version on a 404;
   the self-update installs the previous version when the latest fails (`installWithFallback`).
7. "Squeak couldn't check it because it doesn't see my downloaded gh" was reported as a repo-access problem. Cause: bug
   (same as 1). The access check now says precisely which of four things is wrong: no access, Git not using gh,
   network, or a missing gh.
8. "Start a task for Sibhimanyu": the agent said it could not give it to them because they had no Duck, and the Task
   stayed open for the next Duck. Cause: missing feature. Fix: a Task given to a person waits for that person's next Duck
   and says so; the Board shows it as given.
9. "Simple and on the web" could not be put in the Task: no way to edit a Task. Cause: missing feature. Fix:
   `squeak task edit <n> "<text>"` (`--detail`), event `task.edit`.
10. The agent invented the stack, features and "Ember owns all of it" instead of splitting the work the person asked for.
    Cause: agent judgement; the text did not say whose words a split is. Fix: the Guide and the split playbook say: use the
    person's words exactly; when none were given, propose in the Room and wait; assumptions go in the Task text, never in
    scope. Eval e checks it.
11. After the split correction both Ducks overlapped on index.html and style.css and Squeak paused them: the person's
    correction was a CLI-side message that the pause did not see. Causes: bug and CLI text. See items 17 and 18.

## Sibhimanyu (joiner)

12. After join the agent asked "do you want me to start squeak wait?" Cause: CLI text. Fix: as item 4.
13. Join of a repo the person was not yet allowed into stopped at "waiting for access", and the person had to ask "now do
    we have access?". Cause: missing feature. Fix: the wait loop and every later command pick up the grant, and join
    accepts GitHub's repository invitation by itself.
14. Git could not authenticate although gh was signed in; the agent asked before running `gh auth setup-git` (a global git
    config edit). Cause: CLI text. Fix: Squeak runs `gh auth setup-git` itself when gh is signed in and Git is not wired,
    with a one-line notice.
15. The repo was empty and Squeak said "isn't signed in to GitHub", which sent the agent on a wrong path. Cause: bug. The
    probe asked for HEAD, so an empty repo looked like a failure. Fix: the probe is a plain `git ls-remote`; an empty repo
    passes, join clones it empty and continues (and says so). A real failure is classified as access, auth, network or
    empty.
16. `squeak wait` printed "Squeak could not do that" once and ended; the agent restarted it. Cause: bug. A transient 429 or
    5xx from the backend ended the wait. Fix: the API client retries busy and transient answers with backoff (GET,
    and writes only on 408/429/503); the wait loop absorbs errors, backs off to 30 s, and gives up with an honest message only
    after about two minutes of silence. Unexplained errors now name the HTTP status.
17. The Ducks paused after "8 wake-ups in a row". Cause: bug. Every wake counted, even when Ducks were making progress
    (tasks taken, claims, milestones), so a busy pair hit the cap. Fix: only wakes without progress count; any person
    message, from the CLI or the web, resumes; the web says "Ducks paused - say anything to resume"; agent text says
    how to resume (`squeak say --person "..."`).
18. Ember finished its work locally and marked Task #1 done with nothing committed or pushed. Cause: missing feature. Fix:
    `task done` requires committed and pushed work, records the branch, and refuses with the exact git command otherwise.
19. A leftover `.claude/launch.json` would have been committed. Fix: the dirty check and the initial commit ignore
    `.claude/`.

## Dashboard (found while redeploying)

20. A Duck card showed the working glyph while the Room said Ducks were paused. Fix: status is computed from the log:
    paused Ducks read "Paused - say anything to resume"; working only on real recent activity, never just because a Task
    is taken.
21. Ember's finished Task #1 still showed its goal and claimed files, so finished work produced overlaps. Fix: `task done`
    releases that task's claims and clears or moves the goal.
22. A Duck's local-only work looked finished. Fix: Ducks report unpushed work and the card says "Not pushed yet".
23. An older backend was deployed over a newer one. Fix: `cli/cloud/deploy.sh` and `cli/web/scripts/deploy.sh` refuse
    unless the tree is clean and contains `origin/cli/squeak-cli`.
24. Two Ducks and two Members could share an icon colour. Fix: the backend assigns each Duck and each Member a colour
    from a 14-colour palette, stable for the life of the Pond and not reused while present; past the palette it
    shifts hue deterministically. The web uses it for the glyph and the person card everywhere.

## Not fixed, on purpose

- The first `squeak start` still needs the person to sign in to Squeak and GitHub in a browser. That is the person's own
  account and cannot be decided for them.
- Squeak does not install Homebrew or gh. It prints what to run and the agent tells the person.
