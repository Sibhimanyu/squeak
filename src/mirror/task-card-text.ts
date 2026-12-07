import type { WorkCard } from "../native/room-work-card.js";

const STATUS_WORDS: Record<WorkCard["status"], string> = {
  working: "Working",
  waiting: "Waiting",
  asking: "Needs you",
  done: "Done",
  failed: "Failed",
};

/**
 * A Task's work card as chat text: the same fields the Room card draws (title, status, the question and its options, the
 * outcome sentence and bullets), read from the projection and nothing else. Markdown a chat platform renders as bold and lists.
 */
export function taskCardText(card: WorkCard): string {
  const lines = [`**${card.title}**`, `${card.duck.name} · ${STATUS_WORDS[card.status]}`];
  const need = card.need;
  if (need?.kind === "question") {
    lines.push("", need.text);
    for (const o of need.options) lines.push(`- ${o}`);
  } else if (need?.kind === "approval") {
    lines.push("", need.why || "Asks to run a command.");
    if (need.command) lines.push(`\`${need.command}\``);
  } else if (need?.kind === "failures") {
    lines.push("", need.reason);
  } else if (card.outcomeView) {
    lines.push("", card.outcomeView.sentence);
    for (const b of card.outcomeView.bullets) lines.push(`- ${b}`);
  } else if (card.status === "working" && card.now) {
    lines.push("", card.now.code ? `${card.now.verb} ${card.now.code}` : card.now.verb);
  } else if (card.outcome) {
    lines.push("", card.outcome);
  }
  return lines.join("\n");
}
