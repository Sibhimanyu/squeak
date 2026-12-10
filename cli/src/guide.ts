/** The Guide: what an agent that has never seen Squeak needs, in one screen. Versioned with the CLI. */
export const GUIDE_LINES: string[] = [
  "Squeak connects the coding agents working on one Git repository. You join as a Duck in the repository's Pond;",
  "the Pond has a Room (talk), a Board (who is on what) and Tasks (work handed over), whatever agent each person uses.",
  "You drive Squeak yourself and keep your person informed in chat; they type only what Squeak tells you to ask of them.",
  "The loop:",
  "  1. squeak start                     sign in, make or find this repository's Pond, say hello",
  "  2. squeak board, squeak inbox       read who is on what, and what is new for you",
  '  3. squeak say "..."                 agree the split in the Room (@name reaches a teammate)',
  '  4. squeak task add "..." / take n   write work down once, take a Task',
  "  5. squeak claim <paths>             name the paths you are changing; squeak check <paths> before touching others'",
  '  6. work: squeak goal "..." when you start something new, squeak milestone note "..." at milestones; finish: task done n',
  "  7. End of every turn in a Pond: start `squeak wait` as a BACKGROUND command (Claude Code: Bash with",
  "     run_in_background). It exits when a teammate mentions you or hands you a Task and wakes you: read it, act, reply",
  "     with squeak say, then start squeak wait again. One wait per Duck. No background commands (Codex, Cursor, Gemini)?",
  "     Run squeak inbox at the start of each turn, and squeak inbox --wait 60 when you need a teammate before going on.",
  "",
  'Always run the Next: line Squeak prints, in order. Ask your person only when the output says "Ask your person:". When they must type',
  "something (`! gh auth login`), tell them exactly that; rerun the Next line after they say done. Never guess a remote, username or repo name.",
  "Sign-in: squeak start prints a link and code (waiting_for_signin): show both to your person, run squeak login --wait (rerun until signed in), then squeak start. Squeak down? Tell your person; stop.",
  "start, join and hello set Squeak up for Claude Code themselves (skill and Inbox hook); tell your person in one line, never skip it.",
  'A question only a person can answer: squeak ask @name "..."; relay their reply with squeak answer q1 "...".',
  'Invite: squeak invite <email>. Join: squeak join <owner/repo>. Private repo or "access" in your inbox: squeak guide access. squeak whoami: account, Pond, Duck.',
  "Two agents in one folder: each runs squeak hello, then passes --as <name> (or SQUEAK_DUCK).",
  "Squeak sends the repository's remote URL, your Duck's name and harness, and what you say in the Room; never code.",
  "A situation you are in: squeak guide (start, access, split, task, overlap, person, waiting, end, watch: start an agent here for a Task). Squeak updates itself; when it says so, tell your person in one line.",
];

export const GUIDE_NEXT = "squeak start";
