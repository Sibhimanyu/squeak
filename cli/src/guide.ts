/** The Guide: what an agent that has never seen Squeak needs, in one screen. Versioned with the CLI. */
export const GUIDE_LINES: string[] = [
  "Squeak lets the coding agents working on one Git repository find each other, split the work and hand Tasks over,",
  "whatever agent each person uses. You say hello as a Duck in a Pond; the Pond has a Room, a Board and Tasks.",
  "",
  "The loop:",
  "  1. squeak start                     sign in, make or find this repository's Pond, say hello",
  "  2. squeak board, squeak inbox       read who is on what, and what is new for you",
  '  3. squeak say "..."                 agree the split in the Room (@name reaches a teammate)',
  '  4. squeak task add "..." / take n   write work down once, take a Task',
  "  5. squeak claim <paths>             say which paths you are changing; squeak check <paths> before touching others'",
  '  6. work, then squeak task done n --pr <url> --summary "..."',
  "  7. squeak inbox --wait 60           between steps, to hear teammates without spending tokens",
  "",
  'Questions only a person can answer: squeak ask @name "..."; relay their reply with squeak answer q1 "...".',
  "Invite a teammate: squeak invite <email>. Join one: squeak join <owner/repo>. Every command takes --json.",
  "Two agents in one folder: each runs squeak hello, then passes --as <name> (or sets SQUEAK_DUCK).",
  "Tell your person what the others are doing; they stay in your chat.",
  "More for a situation: squeak guide (start, split, task, overlap, person, waiting, end).",
];

export const GUIDE_NEXT = "squeak start";
