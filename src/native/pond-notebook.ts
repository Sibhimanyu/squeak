import { OWNER_ONLY } from "../shared/pond-policy.js";
import type { PondRole } from "../shared/shapes.js";
import { parseLegacyMemory } from "./memory-legacy.js";
import type { MemoryAuthor, NativeStore, NotebookRow } from "./store.js";

/**
 * A Pond's Memory (once the Notebook): one shared list of lasting entries per pond, read by every Duck that takes a Task,
 * written by Ducks (at Task end) and by the Owner. Small on purpose: at most NOTEBOOK_MAX_ENTRIES entries and
 * NOTEBOOK_MAX_CHARS characters in all; past that the Duck-added entries given out in a briefing longest ago go first
 * (least recently used, then oldest). A person's entry is pinned: it is never dropped to make room.
 */
export const NOTEBOOK_MAX_ENTRIES = 40;
export const NOTEBOOK_MAX_CHARS = 6000;
export const NOTEBOOK_ENTRY_MAX = 300;
/** Lessons one Task may add (the Duck's last act, not a diary). */
export const NOTEBOOK_PER_TASK = 3;

/** A lesson as one line: whitespace (and line breaks) folded, cut to NOTEBOOK_ENTRY_MAX. */
const oneLine = (text: string, max: number): string => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** Ids to drop so the rest fit the caps: Duck-added only, least recently used first, oldest first among equals. */
export function overCap(entries: NotebookRow[]): string[] {
  const drop: string[] = [];
  // Array sort is stable: entries equal on both times keep their insert order.
  const order = [...entries].sort((a, b) => a.lastUsedAt - b.lastUsedAt || a.createdAt - b.createdAt);
  let chars = order.reduce((n, e) => n + e.text.length, 0);
  let count = order.length;
  for (const e of order) {
    if (count <= NOTEBOOK_MAX_ENTRIES && chars <= NOTEBOOK_MAX_CHARS) break;
    if (e.pinned) continue;
    drop.push(e.id);
    count--;
    chars -= e.text.length;
  }
  return drop;
}

export class NotebookError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** The old whole-text Notebook view: `by` is the author as one string (a Duck's name, "owner"; null when unknown). */
export interface NotebookView {
  entries: Array<{ id: string; text: string; by: string | null; createdAt: number; lastUsedAt: number }>;
  maxEntries: number;
  maxChars: number;
}

/** The per-entry Memory view. `branch`, `useCount` and `by.duckId` are additive: older clients ignore them. */
export interface MemoryView {
  entries: Array<{
    id: string;
    text: string;
    by: MemoryAuthor & { duckId?: string };
    pinned: boolean;
    createdAt: number;
    lastUsedAt: number;
    /** The stream a carried-over log line ran on. */
    branch?: string;
    /** Times a briefing gave it to a Duck; 0 when never. */
    useCount: number;
  }>;
  maxEntries: number;
  maxChars: number;
}

/** Who is acting on the Memory: the Owner may write, a Member or Viewer only reads. */
export interface MemoryActor {
  role: PondRole;
}

const legacyBy = (by: MemoryAuthor): string | null => (by.kind === "person" ? "owner" : by.name || null);

export class PondNotebook {
  constructor(
    private readonly store: NativeStore,
    private readonly now: () => number = Date.now,
  ) {}

  private readonly listeners = new Set<(projectId: string) => void>();

  /**
   * Tells `listener` the project whose Memory changed (an entry added, edited, removed or replaced; not a repeat, a refused
   * write or a briefing's "used" touch). Returns the way to stop. A listener that throws never breaks the write.
   */
  onChange(listener: (projectId: string) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private changed(projectId: string): void {
    for (const l of this.listeners) {
      try {
        l(projectId);
      } catch {
        // a listener's trouble is its own
      }
    }
  }

  /** The old whole-text view (`GET .../notebook`), unchanged on the wire. */
  view(projectId: string): NotebookView {
    return {
      entries: this.store.notebookEntries(projectId).map(({ id, text, by, createdAt, lastUsedAt }) => ({
        id,
        text,
        by: legacyBy(by),
        createdAt,
        lastUsedAt,
      })),
      maxEntries: NOTEBOOK_MAX_ENTRIES,
      maxChars: NOTEBOOK_MAX_CHARS,
    };
  }

  /**
   * The per-entry Memory (`GET .../memory`), oldest first. A carried-over log line ("<date> <prompt> -> <reply> [branch]")
   * is served as its reply with the branch and the day it was written; a Duck author is matched to the Pond's Duck by name.
   */
  memory(projectId: string): MemoryView {
    const ducks = this.store.listDucks(projectId);
    const uses = this.store.notebookUseCounts(projectId);
    return {
      entries: this.store.notebookEntries(projectId).map((e) => {
        const legacy = e.by.kind === "duck" ? parseLegacyMemory(e.text) : null;
        const name = e.by.name.trim().toLowerCase();
        const duck =
          e.by.kind === "duck" && name ? ducks.find((d) => (d.name ?? "").trim().toLowerCase() === name) : undefined;
        return {
          id: e.id,
          text: legacy?.text ?? e.text,
          by: duck ? { ...e.by, duckId: duck.id } : e.by,
          pinned: e.pinned,
          // Carried-over lines were all stamped with the day of the move: the line's own date is when it happened.
          createdAt: legacy?.at ?? e.createdAt,
          lastUsedAt: e.lastUsedAt,
          ...(legacy?.branch ? { branch: legacy.branch } : {}),
          useCount: uses.get(e.id) ?? 0,
        };
      }),
      maxEntries: NOTEBOOK_MAX_ENTRIES,
      maxChars: NOTEBOOK_MAX_CHARS,
    };
  }

  /** A Duck's lesson (a repeat only counts as used). Trims past the caps, Duck entries only. */
  add(projectId: string, lesson: string, by: string | null, taskTitle?: string): { added: boolean; trimmed: number } {
    const text = oneLine(lesson, NOTEBOOK_ENTRY_MAX);
    if (!text) throw new NotebookError("A lesson can't be empty.");
    const same = this.store.notebookEntries(projectId).find((e) => e.text === text);
    if (same) {
      this.store.touchNotebookEntries([same.id], this.now());
      return { added: false, trimmed: 0 };
    }
    const title = taskTitle ? oneLine(taskTitle, 100) : "";
    this.store.addNotebookEntry(
      projectId,
      text,
      { kind: "duck", name: by ?? "", ...(title ? { taskTitle: title } : {}) },
      this.now(),
    );
    const drop = overCap(this.store.notebookEntries(projectId));
    this.store.removeNotebookEntries(drop);
    this.changed(projectId);
    return { added: true, trimmed: drop.length };
  }

  /** The Owner adds an entry: pinned, never dropped. Refused when the people's entries alone would pass the caps. */
  addEntry(projectId: string, text: unknown, actor: MemoryActor): MemoryView["entries"][number] {
    this.ownerOnly(actor);
    const t = this.text(text);
    if (this.store.notebookEntries(projectId).some((e) => e.text === t)) {
      throw new NotebookError("That is already in Memory.", 409);
    }
    const row = this.store.transaction(() => {
      const added = this.store.addNotebookEntry(projectId, t, { kind: "person", name: "" }, this.now());
      this.settle(projectId);
      return added;
    });
    this.changed(projectId);
    return this.memory(projectId).entries.find((e) => e.id === row.id)!;
  }

  /** The Owner edits an entry in place: it becomes theirs (pinned); when and last used are kept. */
  editEntry(projectId: string, id: string, text: unknown, actor: MemoryActor): MemoryView["entries"][number] {
    this.ownerOnly(actor);
    const t = this.text(text);
    const have = this.store.notebookEntries(projectId);
    const cur = have.find((e) => e.id === id);
    if (!cur) throw new NotebookError("no such entry", 404);
    if (cur.text !== t) {
      if (have.some((e) => e.id !== id && e.text === t)) throw new NotebookError("That is already in Memory.", 409);
      this.store.transaction(() => {
        this.store.rewriteNotebookEntry(id, t, { kind: "person", name: "" });
        this.settle(projectId);
      });
      this.changed(projectId);
    }
    return this.memory(projectId).entries.find((e) => e.id === id)!;
  }

  /** The Owner deletes an entry (any author's). */
  deleteEntry(projectId: string, id: string, actor: MemoryActor): void {
    this.ownerOnly(actor);
    if (!this.store.notebookEntries(projectId).some((e) => e.id === id)) throw new NotebookError("no such entry", 404);
    this.store.removeNotebookEntries([id]);
    this.changed(projectId);
  }

  /**
   * The old whole-text save: the whole list as lines, in the order given. A line that matches an entry keeps it whole
   * (its author, pinned and times: a Duck's stays a Duck's); a changed or new line is the Owner's. A line left out is
   * removed, as before. Refused (not trimmed) when over the caps, so an edit is never silently lost.
   */
  replace(projectId: string, lines: unknown): NotebookView {
    if (!Array.isArray(lines) || lines.some((l) => typeof l !== "string")) {
      throw new NotebookError("entries must be a list of text");
    }
    const texts = [...new Set((lines as string[]).map((l) => oneLine(l, NOTEBOOK_ENTRY_MAX)).filter(Boolean))];
    if (texts.length > NOTEBOOK_MAX_ENTRIES) {
      throw new NotebookError(`The Notebook holds at most ${NOTEBOOK_MAX_ENTRIES} lessons.`);
    }
    if (texts.reduce((n, t) => n + t.length, 0) > NOTEBOOK_MAX_CHARS) {
      throw new NotebookError(`The Notebook holds at most ${NOTEBOOK_MAX_CHARS} characters.`);
    }
    const have = this.store.notebookEntries(projectId);
    const byText = new Map(have.map((e) => [e.text, e]));
    // One transaction: a failure part way leaves the list as it was.
    this.store.transaction(() => {
      this.store.removeNotebookEntries(have.map((e) => e.id));
      for (const t of texts) {
        const old = byText.get(t);
        if (old) this.store.restoreNotebookEntry(old);
        else this.store.addNotebookEntry(projectId, t, { kind: "person", name: "" }, this.now());
      }
    });
    this.changed(projectId);
    return this.view(projectId);
  }

  /** The Memory as briefing text (a line an entry), marking each as used now; null when empty. */
  forBriefing(projectId: string): string | null {
    const entries = this.store.notebookEntries(projectId);
    if (entries.length === 0) return null;
    this.store.touchNotebookEntries(
      entries.map((e) => e.id),
      this.now(),
    );
    return entries.map((e) => `- ${e.text}`).join("\n");
  }

  private ownerOnly(actor: MemoryActor): void {
    if (actor.role !== "owner") throw new NotebookError(OWNER_ONLY, 403);
  }

  private text(raw: unknown): string {
    if (typeof raw !== "string") throw new NotebookError("text is required");
    const t = oneLine(raw, NOTEBOOK_ENTRY_MAX);
    if (!t) throw new NotebookError("An entry can't be empty.");
    return t;
  }

  /** After a person's write: drop Duck entries past the caps; throws (rolling the write back) if people's alone pass them. */
  private settle(projectId: string): void {
    this.store.removeNotebookEntries(overCap(this.store.notebookEntries(projectId)));
    const left = this.store.notebookEntries(projectId);
    if (left.length > NOTEBOOK_MAX_ENTRIES) {
      throw new NotebookError(`Memory holds at most ${NOTEBOOK_MAX_ENTRIES} entries.`);
    }
    if (left.reduce((n, e) => n + e.text.length, 0) > NOTEBOOK_MAX_CHARS) {
      throw new NotebookError(`Memory holds at most ${NOTEBOOK_MAX_CHARS} characters.`);
    }
  }
}
