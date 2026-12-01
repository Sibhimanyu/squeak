// Owns every limit a Duck can hit (the numbers and the refusal sentences) so each refusal says what to do.
// Pure: no clock of its own (callers pass times in) and no store access.

/** Agent-to-agent limits: per sender, per target per hour, and how many chats one chat may start. */
export const LIMITS = {
  perTargetPerHour: 6,
  perSenderPerHour: 30,
  startsPerHour: 5,
  maxMessage: 20_000,
  pondChangesPerHour: 10,
  imagesPerHour: 30,
};

/** How many Streams one Duck may be in at once, and how many working copies a Pond may keep. */
export const MAX_STREAMS_PER_DUCK = 4;
export const MAX_STREAMS_PER_POND = 24;

/** Every per-hour limit counts the last hour. */
export const HOUR_MS = 3_600_000;

/** A local clock time such as "3:40 PM". */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/**
 * A per-hour refusal: the sentence, then when the oldest use in the window drops out. `instead` offers another way
 * ("or ask the person") after the wait.
 */
export function waitUntil(sentence: string, oldestAt: number, instead?: string): string {
  const when = `Wait until ${clockTime(oldestAt + HOUR_MS)}${instead ? `, ${instead}` : " to try again"}.`;
  return `${sentence} ${when}`;
}

export function messageTooLong(): string {
  return `Keep it under ${LIMITS.maxMessage} characters.`;
}

export function streamsPerDuckRefusal(mine: { branch: string | null }[]): string {
  return `You are already in ${mine.length} branches (${mine.map((w) => w.branch).join(", ")}). Leave one with leave_stream first.`;
}

export function streamsPerPondRefusal(live: number): string {
  return `This project already has ${live} branches with working copies; join one with open_stream, or leave one first.`;
}

/** What an agent reads when the same refusal came twice in a row: stop, do not retry. Short and plain. */
export function stopRetrying(): string {
  return "Stop. That limit is still reached, so do not try it again; ask the person if it still needs doing.";
}
