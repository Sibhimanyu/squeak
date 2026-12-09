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
  if (lines.length === 0) lines.push("Done.");
  // What the Mac's card shows under the sentence: its chips (the PR, the report), the PR of the result, how it was routed.
  const seen = new Set<string>();
  for (const chip of card.outcomeView?.chips ?? []) {
    if (!chip.target || seen.has(chip.target)) continue;
    seen.add(chip.target);
    lines.push(`${chip.label}: ${chip.target}`);
  }
  const pr = card.moment?.kind === "result" ? card.moment.pr : undefined;
  if (pr && !seen.has(pr.url)) lines.push(`PR #${pr.number}: ${pr.url}`);
  if (card.routing?.reason) lines.push(`Routed: ${card.routing.reason}`);
  return lines.join("\n");
}

/** A later round of the same Task (a retry, a "changes" round): it starts again, in the Task's thread. */
export function taskRestartText(card: WorkCard): string {
  return `On it again: ${card.title}`;
}

/** The Task changed holder: the Room says "Handed to <Duck>". */
export function taskHandoffText(card: WorkCard): string {
  return `Handed to ${card.duck.name}`;
}

export function taskDoneLineText(card: WorkCard): string {
  return `Done: ${card.title}`;
}

/** The ambient work the WorkCard shows alongside its lifecycle and question. */
export function taskProgressText(card: WorkCard, posted: boolean): string | null {
  const step = card.currentStep ?? (card.now ? [card.now.verb, card.now.code].filter(Boolean).join(" ") : null);
  const ducklings = card.ducklings?.map((duck) => `${duck.name} (${duck.state})`).join(", ");
  const files = card.files?.map(({ path }) => path).join(", ");
  const blocked = card.need?.kind === "failures" ? card.need.reason : null;
  if (!posted && !step && !ducklings && !files && !blocked) return null;
  return [
    `**${card.title}**`,
    ...(step ? [step] : []),
    ...(card.stepCount ? [`Steps: ${card.stepCount}`] : []),
    ...(ducklings ? [`Ducklings: ${ducklings}`] : []),
    ...(files ? [`Files: ${files}`] : []),
    ...(blocked ? [`Blocked: ${blocked}`] : []),
    ...(card.outcome ? [card.outcome] : []),
  ].join("\n");
}
