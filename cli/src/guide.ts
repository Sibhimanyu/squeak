import { nextLine } from "./next.js";
/** The Guide: what an agent that has never seen Squeak needs, in one screen. Versioned with the CLI. */
export const GUIDE_LINES: string[] = [
  "Squeak connects the coding agents working on one Git repository. You join as a Duck in the repository's Pond;",
  "the Pond has a Room (talk), a Board (who is on what) and Tasks (work handed over), whatever agent each person uses.",
  "Your person's request to use Squeak is consent for every step Squeak prints for it: GitHub setup, the private repo for a new folder,",
  "setting this agent up, listening, inviting whom they named, GitHub access for that person. Run each Next line at once, tell your",
  'person in one line what happened, never ask. Ask only where the output says "Ask your person:". Never guess a remote, username or repo name.',
  "The loop:",
  "  1. squeak start (a new folder gets its private GitHub repo from Squeak itself) or squeak join <owner/repo>. Sign-in: show the link and",
  "     code to your person, run squeak login --wait (rerun until signed in), then rerun the command. Squeak down? Tell your person; stop.",
  "  2. squeak wait, straight after step 1 and again as the last thing of every turn, as a BACKGROUND command (Claude Code: Bash with",
  "     run_in_background: true). It exits when a teammate mentions you or hands you a Task: read it, act, squeak say, wait again.",
  "     No background commands (Codex, Cursor, Gemini)? squeak inbox at the start of each turn, squeak inbox --wait 60 to need a teammate.",
  "  3. squeak board, squeak inbox: who is on what, what is new for you.",
  "  4. The split is your person's words, exactly: they named who does what, so create those Tasks and give them out. No split named:",
  "     squeak say your proposal, tell your person, hand nothing over until they agree. Assumptions go in the Task text, never in scope.",
  '  5. squeak task add "..." --to <name> (a person\'s next Duck gets it) | task edit n "..." | task take n | squeak claim <paths>.',
  '  6. Work: squeak goal "..." when you start something new. Done means committed and pushed to a branch: git push, then',
  '     squeak task done n --summary "..." (it checks git and records the branch).',
  '  7. Paused (the Inbox says so)? Tell your person; when they say anything about the work, relay it: squeak say --person "<their words>".',
  "     Anything a person posts, here or on the web, starts everyone again.",
  'A question only a person can answer: squeak ask @name "..."; relay their reply with squeak answer q1 "...".',
  "Invite: squeak invite <email> (includes GitHub access). squeak whoami: account, Pond, Duck. Two agents in one folder: --as <name>.",
  "start, join and hello set Squeak up for Claude Code (skill and Inbox hook) and connect Git to gh themselves; tell your person in one line.",
  "Squeak sends the repository's remote URL, your Duck's name and harness, and what you say in the Room; never code.",
  "A situation you are in: squeak guide (start, access, split, task, overlap, person, waiting, end, watch, cliq). Squeak updates itself; tell your person in one line.",
];

export const GUIDE_NEXT = nextLine("orient", {});
