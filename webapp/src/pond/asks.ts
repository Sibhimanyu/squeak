// Access requests (spec 13) as the browser reads them from a Pond's own documents. The Owner's Mac holds the truth (its
// `requests` are never in the cloud); the web sees what the Pond's signed documents carry: a Member's ask, a withdrawal, the
// Owner's own device's answer (all `rposts` acts), and the two lines the Owner's Mac writes when it settles one (`ln-ok-<key>`,
// `ln-dec-<key>`). Nothing here decides anything: it only says which request waits, which was answered, and for whom.

import type { AnswerChoice, AskableAction, MemberAsk } from "../../../src/shared/pond-documents.js";

/** Where a request stands as the documents tell it. `answering`: the Owner's device answered, the Mac has not settled it yet. */
export type AskState = "open" | "answering" | "allowed" | "declined";

export interface AccessAsk {
  /** The request key: the act key of the ask document, the one an answer and a withdrawal name. */
  key: string;
  memberId: string;
  name: string;
  action: AskableAction;
  text: string;
  threadId: string | null;
  at: number;
  state: AskState;
  /** When the Owner's Mac settled it (a declined one blocks asking again for 24 h from here). */
  settledAt: number | null;
}

/** A declined request blocks the same person asking the same action again for this long (the Mac's rule, docs/ponds.md). */
export const DECLINE_BLOCK_MS = 24 * 60 * 60_000;

export const ALLOWED_LINE = "ln-ok-";
export const DECLINED_LINE = "ln-dec-";

export interface AskDocs {
  asks: Map<string, { from: { id: string; name: string }; ask: MemberAsk; at: number }>;
  /** Withdrawals: request key to the member who signed it. */
  withdrawn: Map<string, string>;
  /** The Owner's device's answers: request key to its choice. */
  answered: Map<string, AnswerChoice>;
  /** The Owner's Mac's settling lines, by request key, with the time it wrote them. */
  allowed: Map<string, number>;
  declined: Map<string, number>;
}

export const emptyAskDocs = (): AskDocs => ({
  asks: new Map(),
  withdrawn: new Map(),
  answered: new Map(),
  allowed: new Map(),
  declined: new Map(),
});

/** The requests still on the books, newest first. A withdrawal counts only from the person who asked. */
export function readAsks(docs: AskDocs): AccessAsk[] {
  const out: AccessAsk[] = [];
  for (const [key, a] of docs.asks) {
    if (docs.withdrawn.get(key) === a.from.id) continue;
    const ok = docs.allowed.get(key);
    const no = docs.declined.get(key);
    const state: AskState =
      ok !== undefined ? "allowed" : no !== undefined ? "declined" : docs.answered.has(key) ? "answering" : "open";
    out.push({
      key,
      memberId: a.from.id,
      name: a.from.name,
      action: a.ask.action,
      text: a.ask.text,
      threadId: a.ask.threadId ?? null,
      at: a.at,
      state,
      settledAt: ok ?? no ?? null,
    });
  }
  return out.sort((x, y) => y.at - x.at || (x.key < y.key ? -1 : 1));
}

/** The words for a request: "Asha asks to start a Duck". */
export const askLine = (name: string, action: AskableAction): string =>
  `${name} asks to ${action === "start-duck" ? "start a Duck" : "message a Duck"}`;

/** Hours left of a decline's 24 h block, rounded up ("24 hours" right after, "1 hour" near the end); 0 once it has passed. */
export const blockHoursLeft = (settledAt: number, now: number): number =>
  Math.max(0, Math.ceil((settledAt + DECLINE_BLOCK_MS - now) / 3_600_000));

/** What a person's control says about their own request for one action (newest of theirs), or null for none. */
export type AskControl = { kind: "waiting" } | { kind: "blocked"; hours: number } | null;

export function askControlOf(
  asks: readonly AccessAsk[],
  memberId: string,
  action: AskableAction,
  now: number,
  threadId?: string,
): AskControl {
  for (const a of asks) {
    if (a.memberId !== memberId || a.action !== action) continue;
    if (threadId !== undefined && a.threadId !== threadId) continue;
    if (a.state === "open" || a.state === "answering") return { kind: "waiting" };
    if (a.state === "declined" && a.settledAt !== null) {
      const hours = blockHoursLeft(a.settledAt, now);
      if (hours > 0) return { kind: "blocked", hours };
    }
    return null;
  }
  return null;
}
