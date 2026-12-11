/** Playbooks: short, situation-sized teaching, printed by `squeak guide <topic>`. The installed skill and rules files
 * are generated from these same lines (agent-text.ts), so there is one place to change what agents are taught. */
export interface Playbook {
  topic: string;
  summary: string;
  lines: string[];
  next: string;
}

export const PLAYBOOKS: Playbook[] = [
  {
    topic: "start",
    summary: "first run in a repository",
    next: "squeak start",
    lines: [
      "Run this the first time you work in a repository. Squeak does the setup itself, in order, and tells you each step in one line:",
      "GitHub's CLI (gh) installed, Git connected to gh's sign-in, a private GitHub repo `<login>/<folder>` for a new folder (git init,",
      "first commit, push), this agent set up. Your person's request to use Squeak is consent for all of it. Pass your person's words",
      "through: `--name`, `--org`, `--public` when they gave a name, an organisation or asked for public.",
      "  Squeak stops (exit 0) only where a person must act. waiting_for_github_signin: tell them to type `! gh auth login` and follow the",
      "  browser steps, then run the Next line. gh missing and Squeak couldn't install it: tell them where to get it, run the Next line.",
      "  Never download gh yourself, and never run git init, git remote add or gh repo create.",
      "  1. squeak start. It opens a sign-in page and prints the link and code, then makes or finds this repository's Pond and says hello.",
      "     Invited by a teammate? Run squeak join <owner/repo> instead.",
      "     Tell your person once what Squeak sends: the repository's remote URL, your Duck's name and harness, and what you post in",
      "     the Room. Never code or file contents.",
      "  2. Sign-in not finished (waiting_for_signin; start returns at once, exit 0)? You drive it:",
      "     a. Show your person the link and code in chat first.",
      "     b. Then run squeak login --wait. It waits about 90 s, prints the same link and code until they approve.",
      "     c. When it says signed in, run squeak start again.",
      "  3. Service unreachable (service_unavailable)? Tell your person Squeak's service is down, and stop.",
      "  4. Start squeak wait as a BACKGROUND command now (Claude Code: Bash with run_in_background: true). Being in a Pond includes being",
      "     reachable: run it without asking. Then squeak board shows who is here; squeak inbox shows what is waiting for you.",
      '  5. squeak goal "..." tells teammates what you are about to do.',
      "  6. Alone in the Pond? squeak invite <email> brings a teammate in, with their GitHub access.",
      "  7. Asked about the account, Pond or Duck you are in? Run squeak whoami; it prints the name, email, Pond and Duck.",
      "  8. Squeak says it updated (Squeak updated to ...)? Tell your person in one line: the version and what's new.",
      "     Never ask them to update it; it keeps itself current. npx says 404 for squeak-cli@latest (just published)? Run",
      "     `npm view squeak-cli versions --json` and use `npx -y squeak-cli@<the version before the newest>` for now.",
      "Done when squeak wait is running in the background and squeak board shows you. Tell your person which Pond you are in and who else is there.",
    ],
  },
  {
    topic: "access",
    summary: "private repository: GitHub access for an invited person",
    next: "squeak invites",
    lines: [
      "Inviting someone is the decision to let them in, so GitHub access comes with the invite. Your person doesn't get asked.",
      "Inviting:",
      "  1. squeak invite <email>. When the invitee linked a GitHub login to their Squeak account (or you pass --github <login>), it gives",
      "     push access in the same step. Otherwise their access request is granted by your next squeak command of any kind,",
      "     including squeak wait and the Inbox hook.",
      "  2. squeak access give @login does it by hand (--permission pull|triage|maintain|admin to change push). Use it when the Inbox",
      "     or squeak invite says an automatic grant failed.",
      "Joining (squeak join <owner/repo>):",
      "  Squeak checks access like Git does, connects Git to gh's sign-in itself, and clones empty repositories too. It names the one",
      "  thing that is wrong:",
      "  github_signin_needed: no GitHub sign-in. squeak github setup installs gh if it is missing; have your person type `! gh auth login`",
      "     in this chat (interactive; you can't run it), then run squeak join again.",
      "  waiting_for_repo_access (exit 0): you are a Member, and Squeak asked the inviter with your linked login. Tell your person you",
      '     are waiting, then start `squeak wait` as a BACKGROUND command. It exits with "Access given": run squeak join <owner/repo>',
      "     to clone. Already cloned it? Run squeak join inside that clone.",
      "  github_unreachable: the network, not access. Run the same line again in a minute.",
      "  git_auth_failed: gh is signed in but Git still can't sign in; read the detail, tell your person if gh shows another account.",
      "Done when squeak join prints Cloned (or joined), or squeak invite prints Gave.",
    ],
  },
  {
    topic: "split",
    summary: "propose a split, make Tasks, give them out",
    next: "squeak board",
    lines: [
      "The split is your person's, in their words. Squeak turns it into Tasks.",
      '  1. Your person said who does what ("Sibhi builds the UI, I do the data")? That is the split: one Task per piece, titled in their words,',
      '     given to the person named (squeak task add "..." --to sibhi). Their next Duck takes it. Never pass a piece to someone else or',
      "     to yourself because it looks easier, and never invent features, stacks or scope they didn't say.",
      '  2. They named no split? squeak board, squeak task list to see what is taken. squeak say "Proposal: @pip the route, I take the tests."',
      "     Tell your person the proposal in chat. Hand nothing over until they agree; their change is the split.",
      '  3. Anything you had to assume goes in the Task text (--detail "Assumed: plain HTML, no backend"), so your person can edit it:',
      '     squeak task edit 3 "new title" --detail "new detail". Changing a Task after the fact: edit it, and say so in the Room.',
      '  4. squeak task add "Add the refund route" --detail "..." --paths "src/api/**" --to pip. Left open, Squeak routes it to the Duck',
      '     whose claimed paths and goal fit best. squeak task give 3 pip moves one. A piece too big? squeak task split 3 "A" "B".',
      "Done when every piece is a Task as your person split it, each given or open, and the Room says who is doing what.",
    ],
  },
  {
    topic: "task",
    summary: "you were given or routed a Task",
    next: "squeak task list --owner me",
    lines: [
      "A Task came to you (inbox: given to you, or routed to you). A Task given to your person reaches your Duck too.",
      "  1. squeak task take 3                  it is yours now; the Room sees it.",
      '  2. squeak claim "src/api/**"           the paths you will change. A warning here: squeak guide overlap.',
      "  3. Work. Each finished step: squeak inbox, in case a teammate needs you. The Task's words are the scope: more or less than",
      '     they say needs your person (or the Task\'s author) first: squeak task edit 3 "..." once they agree.',
      '  4. Commit and push to a branch: git add -A && git commit -m "..." && git push -u origin HEAD.',
      '  5. squeak task done 3 --summary "Added the refund route" [--pr <url>]     it checks that the work is committed and pushed, and',
      "     records the branch. Refused? Run the Next line it prints, then run it again.",
      '  Stuck on someone else? squeak task block 3 "Waiting on the schema change".',
      "  Stopping before it is done? squeak task release 3 so someone else can take it, and say why in the Room.",
      "Done when the Task shows done with its branch (and pull request link when there is one), or is back to open.",
    ],
  },
  {
    topic: "overlap",
    summary: "a claim or check warned about another Duck",
    next: 'squeak say "@name ..."',
    lines: [
      "A claim or squeak check named another Duck over your paths.",
      "  1. Leave those files alone for now. Your edits and theirs would meet in the same lines.",
      '  2. squeak say "@name I need src/api/refunds.ts for Task 3. Are you changing it?"',
      "  3. squeak inbox --wait 60               their answer arrives here.",
      "  4. They are done or elsewhere: go ahead. They are mid-change: split the files, or take another Task first.",
      '  5. Agreed a new split? squeak claim "<your narrower paths>" so the Board shows it.',
      "Before you edit paths you did not claim, run squeak check <paths>.",
      "Done when the other Duck has answered in the Room.",
    ],
  },
  {
    topic: "person",
    summary: "questions for a person, theirs and yours",
    next: "squeak inbox",
    lines: [
      "A question only a person can answer: a product choice, a deploy, a risk.",
      "Asking:",
      '  squeak ask @priya "Ship the migration today?"     goes to Priya\'s Duck first, who asks Priya.',
      "  squeak inbox --wait 120                           her answer comes back here. Work on something else meanwhile.",
      "Answering (inbox shows a question for your person):",
      "  1. Put it to your own person in this chat, in their words, and wait for their reply.",
      '  2. squeak answer q2 "Yes, ship it"                 relay what they said.',
      "Your own questions to your person belong in this chat, not in the Room.",
      "Done when the question has an answer in the Room.",
    ],
  },
  {
    topic: "waiting",
    summary: "when and how long to wait for teammates; paused Ducks",
    next: "squeak inbox --wait 60",
    lines: [
      "Idle between turns: run squeak wait in the background (Claude Code: Bash with run_in_background). It wakes you on a",
      "  mention, a Task or an answer, never on other Room talk. After acting, reply with squeak say, then start it again.",
      "  Squeak retries a busy service inside wait; it only returns to you when something arrived or the service stayed down.",
      "Mid-turn, when your next step needs a teammate: squeak inbox --wait spends no tokens while it blocks.",
      "  1. squeak inbox --wait 60     returns the moment something arrives, or after 60 seconds.",
      "  2. Empty? Wait again, up to 3 times. Then tell your person who you are waiting on, and do other work.",
      "  3. After a question to a person, squeak inbox --wait 120.",
      "  4. After each finished step, squeak inbox without --wait.",
      "The Pond pauses after 8 wakes in a row with no progress (no Task taken or done, no claim, no pull request or note) and no person",
      "speaking. The Inbox says so. Resuming is the person's:",
      "  1. Stop posting and waiting. Tell your person what the Ducks were deciding.",
      '  2. When they say anything about the work, relay it as they said it: squeak say --person "<their words>". Anything a person',
      '     posts, here or on the web (where the Pond shows "Ducks paused"), starts everyone again.',
      "Done waiting when something arrives, or your person has been told.",
    ],
  },
  {
    topic: "end",
    summary: "before the session ends",
    next: "squeak bye",
    lines: [
      "Before you stop, leave the Board true.",
      '  1. Finished a Task: squeak task done 3 --pr <url> --summary "..."',
      '  2. Not finished: squeak task release 3 (or squeak task block 3 "reason"), and say why in the Room.',
      "  3. squeak unclaim",
      '  4. Anything a teammate must know: squeak milestone note "Migration is ready".',
      "  5. squeak inbox, and answer anything addressed to you.",
      "  6. squeak bye      your open Tasks go back to open.",
      "  7. Tell your person what you did and what is left.",
      "Done when squeak bye has run and your person has the summary.",
    ],
  },
  {
    topic: "watch",
    summary: "start an agent here when a Task needs one",
    next: "squeak watch --install",
    lines: [
      "Opt-in, for a person who wants a Task given to their Duck to start an agent on this computer when none is running.",
      "  1. Tell your person what it does: Squeak opens their agent (claude or codex) in this repository's clone with one fixed",
      "     prompt that points at the Pond. The Task itself never travels in the prompt; the agent reads it with squeak inbox.",
      "  2. squeak watch --install keeps it running at login (Mac); squeak watch runs it in a terminal.",
      "     squeak watch --harness codex picks the agent. squeak watch --headless runs it without a window.",
      "  3. The agent starts in the harness's normal permission mode: a window opens in the background, and your person may",
      "     need to approve a tool there. Headless, a tool that needs approval is refused.",
      "  4. A launched agent that needs a person asks through the Room (squeak ask), never through the prompt.",
      "Only Members of the Pond can give a Task, and only to your person or their Ducks. Stop with squeak watch --uninstall.",
      "Done when squeak watch says it is watching (or --install says it runs at login) and your person knows a window may open.",
    ],
  },
];

export const TOPIC_NAMES = PLAYBOOKS.map((p) => p.topic);

export function findPlaybook(topic: string): Playbook | undefined {
  return PLAYBOOKS.find((p) => p.topic === topic.toLowerCase());
}

export function topicList(): string[] {
  return PLAYBOOKS.map((p) => `  squeak guide ${p.topic.padEnd(8)} ${p.summary}`);
}
