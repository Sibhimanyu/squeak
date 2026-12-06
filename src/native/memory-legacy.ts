// The old per-Duck notebook kept one line per turn: "<date> <prompt> -> <reply> [branch]" (or "<date> <prompt> (failed)
// [branch]"). Memory (10.1) carried those lines over word for word, so a Memory entry can still be a log line. This reads
// one back into what it says: the sentence, the branch it was on and the day. Pure; the daemon serves the result so every
// surface draws a clean entry (clients draw, the daemon computes).

export interface LegacyMemoryParts {
  /** The reply (or, for a turn that did not finish, the prompt with how it ended), without date or branch. */
  text: string;
  /** The stream the turn ran on, when the line ended in "[branch]". */
  branch?: string;
  /** Noon UTC of the day the line starts with. */
  at: number;
}

const LINE = /^(\d{4})-(\d{2})-(\d{2}) ([\s\S]+)$/;
const BRANCH = /\s+\[([^\]\s][^\]]*)\]$/;

/** null when the text is not a log line (a Duck's lesson or the Owner's own words stay as they are). */
export function parseLegacyMemory(raw: string): LegacyMemoryParts | null {
  const m = LINE.exec(raw.trim());
  if (!m) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  if (!Number.isFinite(at)) return null;
  let rest = m[4]!.trim();
  let branch: string | undefined;
  const b = BRANCH.exec(rest);
  if (b) {
    branch = b[1]!.trim();
    rest = rest.slice(0, b.index).trim();
  }
  const arrow = rest.indexOf(" -> ");
  const text = (arrow >= 0 ? rest.slice(arrow + 4) : rest).trim();
  if (!text) return null;
  return { text, ...(branch ? { branch } : {}), at };
}
