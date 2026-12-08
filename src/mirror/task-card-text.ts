import type { WorkCard } from "../native/room-work-card.js";

/** What a Task's Duck says in chat when the Task starts. */
export function taskStartText(card: WorkCard): string {
  return `On it: ${card.title}`;
}

/** The question or request a Task waits on, as one short chat line. */
export function taskNeedText(card: WorkCard): string {
  const need = card.need;
  if (need?.kind === "question") {
    return ["Needs you: " + need.text, ...need.options.map((o) => `- ${o}`)].join("\n");
  }
  if (need?.kind === "approval") {
    return [
      `Needs you: ${need.why || "Asks to run a command."}`,
      ...(need.command ? [`\`${need.command}\``] : []),
    ].join("\n");
  }
  return "Needs you.";
}

export function taskWaitingText(card: WorkCard): string {
  return card.need?.kind === "failures" ? `Blocked: ${card.need.reason}` : "Blocked: waiting on something.";
}

export function taskFailedText(card: WorkCard): string {
  const why = card.need?.kind === "failures" ? card.need.reason : card.outcome;
  return why ? `Failed: ${why}` : "Failed.";
}

/** The result as the Room card says it: the outcome sentence and bullets, else the settled outcome line. */
export function taskResultText(card: WorkCard): string {
  const lines: string[] = [];
  if (card.outcomeView) {
    lines.push(card.outcomeView.sentence);
    for (const b of card.outcomeView.bullets) lines.push(`- ${b}`);
  } else if (card.outcomeText ?? card.outcome) {
    lines.push((card.outcomeText ?? card.outcome) as string);
  }
  return lines.length ? lines.join("\n") : "Done.";
}

export function taskDoneLineText(card: WorkCard): string {
  return `Done: ${card.title}`;
}
