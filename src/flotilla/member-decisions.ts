// A Member's own decisions on work cards and how each one stands (Member Room parity). This Mac keeps them (persisted in the
// support dir, kept 24 h) because only the sender knows what it sent; the Owner's Mac answers on the Task's document (a stamp in
// `card.decisions`, or a refusal), and `settle` reads that answer. Must not import native/ or the service.

import fs from "node:fs";
import path from "node:path";

import type { RoomTaskDoc } from "../shared/room-documents.js";

export type MemberDecisionState = "pending" | "applied" | "refused" | "failed";

export interface MemberDecision {
  key: string;
  taskId: string;
  action: string;
  requestId?: string;
  at: number;
  state: MemberDecisionState;
  line?: string;
}

/** How long a decision is kept. */
export const MEMBER_DECISIONS_LIFE_MS = 24 * 3_600_000;

/** The stamp kind an action leaves on the card. */
const stampKind = (action: string): string => action;

/** Where a pending decision stands now, from the Task's document as the Owner's Mac published it. Pending when nothing says yet. */
export function settle(
  d: MemberDecision,
  task: RoomTaskDoc | undefined,
  me: string,
): { state: MemberDecisionState; line?: string } {
  if (d.state !== "pending" || !task) return { state: d.state, ...(d.line ? { line: d.line } : {}) };
  const refused = task.refusals?.find((r) => r.key === d.key);
  if (refused) return { state: "refused", line: refused.reason };
  const card = task.card;
  if (card) {
    const kind = stampKind(d.action);
    const mine = (s: { kind: string; by: { id: string }; at: number } | undefined): boolean =>
      !!s && s.kind === kind && s.by.id === me && s.at >= d.at;
    const m = card.moment;
    const answered = m && (m.kind === "question" || m.kind === "approval") ? m.answered : undefined;
    const shipped = m && m.kind === "result" ? m.shipped : undefined;
    if (card.decisions.some(mine) || mine(answered) || mine(shipped)) return { state: "applied" };
  }
  return { state: "pending" };
}

/** The decisions of every Pond this Mac is a Member of, in memory and (with a file) on disk. */
export class MemberDecisionStore {
  private readonly ponds = new Map<string, MemberDecision[]>();

  constructor(
    private readonly file: string | undefined,
    private readonly now: () => number,
  ) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { ponds?: Record<string, unknown> };
      for (const [pondId, list] of Object.entries(raw.ponds ?? {})) {
        const kept = readList(list).filter((d) => this.now() - d.at < MEMBER_DECISIONS_LIFE_MS);
        if (kept.length > 0) this.ponds.set(pondId, kept);
      }
    } catch {
      // No file yet, or one that does not read: nothing is remembered, and the next write starts a fresh one.
    }
  }

  /** This Pond's decisions that are still kept, oldest first. */
  list(pondId: string): MemberDecision[] {
    const all = this.ponds.get(pondId) ?? [];
    const kept = all.filter((d) => this.now() - d.at < MEMBER_DECISIONS_LIFE_MS);
    if (kept.length !== all.length) {
      if (kept.length > 0) this.ponds.set(pondId, kept);
      else this.ponds.delete(pondId);
    }
    return kept;
  }

  /** Adds a decision, or replaces the one with the same key (a Retry under the same key). */
  put(pondId: string, d: MemberDecision): void {
    const list = this.list(pondId).filter((x) => x.key !== d.key);
    this.ponds.set(
      pondId,
      [...list, d].sort((a, b) => a.at - b.at),
    );
    this.save();
  }

  /** Records a changed state; true when something changed. */
  update(pondId: string, key: string, next: { state: MemberDecisionState; line?: string }): boolean {
    const d = this.list(pondId).find((x) => x.key === key);
    if (!d || (d.state === next.state && d.line === next.line)) return false;
    d.state = next.state;
    if (next.line) d.line = next.line;
    else delete d.line;
    this.save();
    return true;
  }

  forget(pondId: string): void {
    if (this.ponds.delete(pondId)) this.save();
  }

  private save(): void {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, ponds: Object.fromEntries(this.ponds) }) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {
      // A decision's state is a convenience: a disk that will not take it leaves it in memory only.
    }
  }
}

function readList(v: unknown): MemberDecision[] {
  if (!Array.isArray(v)) return [];
  const out: MemberDecision[] = [];
  for (const d of v as Array<Record<string, unknown>>) {
    if (typeof d !== "object" || d === null) continue;
    if (typeof d.key !== "string" || typeof d.taskId !== "string" || typeof d.action !== "string") continue;
    if (typeof d.at !== "number" || !["pending", "applied", "refused", "failed"].includes(d.state as string)) continue;
    out.push({
      key: d.key,
      taskId: d.taskId,
      action: d.action,
      ...(typeof d.requestId === "string" ? { requestId: d.requestId } : {}),
      at: d.at,
      state: d.state as MemberDecisionState,
      ...(typeof d.line === "string" ? { line: d.line } : {}),
    });
  }
  return out;
}
