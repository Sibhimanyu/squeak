import { GUIDE_LINES } from "./guide.js";
import { PLAYBOOKS } from "./playbooks.js";

export const SKILL_DESCRIPTION =
  "Squeak: use when asked to use Squeak or run squeak-cli, to join a Pond, to split work with or hand a Task to another agent on the same Git repository, or when squeak inbox or squeak check names another Duck.";

/** What every installed skill and rules file says: the Guide and each playbook, the same words `squeak` and
 * `squeak guide <topic>` print. Generated, so it can never drift from them. */
export function agentRules(): string {
  const parts = [
    "# Squeak",
    "",
    "Run `squeak` (or `npx -y squeak-cli@latest`) and follow its Guide. Below are the Guide and the playbooks, as `squeak`",
    "and `squeak guide <topic>` print them.",
    "Your person asked you to use Squeak, so every step it prints for that is already agreed: run each Next: line at once and tell your",
    'person in one line what happened. Ask only where it says "Ask your person:". Never guess remotes, usernames or repo names.',
    "When Squeak says it updated, tell your person in one line (version and what is new). Never ask them to update.",
    "npx answers 404 for the newest squeak-cli (published minutes ago)? Run `npm view squeak-cli versions --json` and use",
    "`npx -y squeak-cli@<the version before the newest>`; Squeak updates itself once it runs.",
    "",
    "## The Guide (squeak)",
    "",
    ...GUIDE_LINES.map((l) => (l ? "    " + l : "")),
  ];
  for (const p of PLAYBOOKS) {
    parts.push("", `## ${p.topic} (squeak guide ${p.topic})`, "", ...p.lines.map((l) => (l ? "    " + l : "")));
  }
  return parts.join("\n");
}
