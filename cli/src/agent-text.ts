import { GUIDE_LINES } from "./guide.js";
import { PLAYBOOKS } from "./playbooks.js";

export const SKILL_DESCRIPTION =
  "Work with teammates' coding agents on one Git repository through Squeak: a shared Room, Board and Tasks. Use when asked to use Squeak, join a Pond, hand work to or take work from another agent, or when squeak inbox or squeak check names another Duck.";

/** What every installed skill and rules file says: the Guide and each playbook, the same words `squeak` and
 * `squeak guide <topic>` print. Generated, so it can never drift from them. */
export function agentRules(): string {
  const parts = [
    "# Squeak",
    "",
    "Squeak is a command (`squeak`, or `npx -y squeak-cli`). Run it with no arguments for the Guide. The Guide and",
    "the playbooks below are what it prints; `squeak guide <topic>` prints one again.",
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
