// WorkUnits' private per-chat ledger: what the placement rule needs to know of each chat's Tasks (the windows that cover
// a post, the unit cards it may continue) and which posts are a Task's own card post. Built once per Pond (at boot, or
// the first time a Pond is asked about) and kept current by the TaskBook's `subscribe`, so placing a post made now reads
// memory, never the Task table.

import type { RoomTask } from "./room-task-types.js";
import { coverOf, unitOf, type CoverTask, type UnitCard } from "./work-units-rules.js";
import type { NativeStore } from "./store.js";

interface Entry {
  sessionId: string;
  cover: CoverTask | null;
  unit: UnitCard | null;
}

export class WorkLedger {
  private readonly loaded = new Set<string>();
  private readonly byTask = new Map<string, Entry>();
  private readonly bySession = new Map<string, Set<string>>();
  private readonly messages = new Set<string>();

  constructor(private readonly store: Pick<NativeStore, "roomTaskRows">) {}

  /** Reads a Pond's Tasks once; later changes arrive through `note`. */
  ensure(projectId: string): void {
    if (this.loaded.has(projectId)) return;
    this.loaded.add(projectId);
    for (const r of this.store.roomTaskRows(projectId)) this.note(projectId, JSON.parse(r.data) as RoomTask);
  }

  /** A Task was saved: replace what the ledger knew of it. Ignored for a Pond not loaded yet (its first read sees it). */
  note(projectId: string, task: RoomTask): void {
    if (!this.loaded.has(projectId)) return;
    const old = this.byTask.get(task.id);
    if (old) {
      this.bySession.get(old.sessionId)?.delete(task.id);
      this.byTask.delete(task.id);
    }
    this.messages.add(task.messageId);
    const sessionId = task.handedTo?.sessionId;
    if (!sessionId) return;
    const cover = coverOf(task);
    const unit = unitOf(task)?.unit ?? null;
    if (!cover && !unit) return;
    this.byTask.set(task.id, { sessionId, cover, unit });
    const set = this.bySession.get(sessionId) ?? new Set<string>();
    set.add(task.id);
    this.bySession.set(sessionId, set);
  }

  /** The Tasks of this chat that cover by a window. */
  covers(sessionId: string): CoverTask[] {
    const out: CoverTask[] = [];
    for (const id of this.bySession.get(sessionId) ?? []) {
      const c = this.byTask.get(id)?.cover;
      if (c) out.push(c);
    }
    return out;
  }

  /** The unit cards of this chat. */
  units(sessionId: string): UnitCard[] {
    const out: UnitCard[] = [];
    for (const id of this.bySession.get(sessionId) ?? []) {
      const u = this.byTask.get(id)?.unit;
      if (u) out.push(u);
    }
    return out;
  }

  /** The post is a Task's own card post. */
  isTaskMessage(postId: string): boolean {
    return this.messages.has(postId);
  }
}
