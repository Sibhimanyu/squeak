import { cleanScope, firstOverlap, ScopeError } from "./board-paths.js";
import type { PondFiles } from "./pond-files.js";
import type { Room } from "./room.js";
import type { NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";

/**
 * The Board (spec 30, ADR 0013): one row per Duck of a Pond saying what it is on (`goal`), where it works (`stream`,
 * `paths`) and whether it is working, blocked or idle. Two writers, and facts win. Squeak writes what it knows: the Stream
 * (the chat's place), the status (the turn's state; blocked when it asks a person), the Task it holds, and the files the
 * Duck edits. The Duck writes its goal and the paths it means to touch with `set_scope`. A Duck that never calls it still
 * has a correct row from the facts. Facts are read from the host whenever the Board is read (no event wiring to miss), so
 * the row is never stale. A Private Duck has no row. Nothing here locks, blocks or reroutes: it only tells.
 */
export type BoardStatus = "working" | "blocked" | "idle";

/** The row as surfaces and the decider read it (the spec's shape). */
export interface BoardRow {
  duckId: string;
  goal: string;
  stream: string;
  paths: string[];
  status: BoardStatus;
  blockedOn?: string;
  taskId?: string;
  updatedAt: number;
}

/** Two Ducks working the same paths in the same Stream; `line` is what the Task card and the briefings say. */
export interface BoardOverlap {
  duckId: string;
  name: string;
  path: string;
  line: string;
}

/** Edited paths stay on the Board this long after the edit ("recently touched"), then drop. */
export const BOARD_EDITED_KEEP_MS = 24 * 3_600_000;
const PATHS_SHOWN_MAX = 40;
const NOTES_MAX = 5;

/** What is stored: the row plus the parts it is made of, and the notices waiting for the Duck's next briefing. */
interface Stored extends BoardRow {
  /** What the Duck declared (cleared when its Task ends); `paths` is declared then edited. */
  declared: string[];
  edited: Array<{ path: string; at: number }>;
  /** The Task the scope was declared under (null: none), to know when it ended. */
  scopeTaskId?: string | null;
  notes: string[];
}

export interface BoardDeps {
  store: Pick<
    NativeStore,
    | "listDucks"
    | "listProjects"
    | "getProject"
    | "getSession"
    | "getWorkspace"
    | "duckBySession"
    | "boardRows"
    | "putBoardRow"
    | "deleteBoardRow"
  >;
  room: Pick<Room, "placeOf" | "touchedSince" | "duckCandidates">;
  /** The Task this chat holds now (null: none). */
  workingTaskId: (sessionId: string) => string | null;
  /** A Private Duck has no row (the Pond's Private flag lives in Flotilla). */
  isPrivate?: (projectId: string, sessionId: string) => boolean;
  files?: Pick<PondFiles, "cached">;
  now?: () => number;
}

const base = (p: string): string => p.split("/").pop() || p;
const nameOf = (d: { name: string | null; lastName?: string | null }): string => d.name ?? d.lastName ?? "Duck";

export class PondBoard {
  private readonly now: () => number;

  constructor(private readonly d: BoardDeps) {
    this.now = d.now ?? Date.now;
  }

  /** The Stream a Task's place puts it in: the branch, "main" for Main or a plain folder; null for a new Stream (nobody is there). */
  static streamOf(place: { kind: "stream" | "new"; branch: string } | undefined): string | null {
    if (!place) return "main";
    return place.kind === "stream" ? place.branch : null;
  }

  private read(projectId: string): Map<string, Stored> {
    const out = new Map<string, Stored>();
    for (const r of this.d.store.boardRows(projectId)) {
      try {
        const v = JSON.parse(r.data) as Stored;
        out.set(r.duckId, { ...v, declared: v.declared ?? [], edited: v.edited ?? [], notes: v.notes ?? [] });
      } catch {
        // an unreadable row is rebuilt from the facts
      }
    }
    return out;
  }

  private write(projectId: string, row: Stored): void {
    this.d.store.putBoardRow(projectId, row.duckId, JSON.stringify(row), row.updatedAt);
  }

  /** Brings every row of the Pond up to the facts and returns them (Private Ducks dropped). */
  private sync(projectId: string): Stored[] {
    const now = this.now();
    const prior = this.read(projectId);
    const cands = new Map(this.d.room.duckCandidates(projectId, 10 * 365 * 24 * 3_600_000).map((c) => [c.duck.id, c]));
    const files = this.d.files?.cached(projectId) ?? [];
    const rows: Stored[] = [];
    for (const duck of this.d.store.listDucks(projectId)) {
      const c = cands.get(duck.id);
      const session = c?.session ?? (duck.currentSessionId ? this.d.store.getSession(duck.currentSessionId) : null);
      if (session && this.d.isPrivate?.(projectId, session.id)) {
        if (prior.has(duck.id)) this.d.store.deleteBoardRow(projectId, duck.id);
        continue;
      }
      const before = prior.get(duck.id);
      const place = session ? this.d.room.placeOf(session) : undefined;
      const stream = place?.branch ?? "main";
      const open = duck.state === "open";
      const state = c?.state ?? "idle";
      const status: BoardStatus =
        !open || !session ? "idle" : state === "working" ? "working" : state === "waiting" ? "blocked" : "idle";
      const taskId = session && open ? (this.d.workingTaskId(session.id) ?? undefined) : undefined;
      // Edited paths: the file names the Duck's edits name, in full when the Pond's file list says which file is meant.
      const edited = this.d.room.touchedSince(duck.id, now - BOARD_EDITED_KEEP_MS).map((f) => {
        const hits = f.file.includes("/") ? [] : files.filter((p) => base(p) === f.file);
        return { path: hits.length === 1 ? hits[0]! : f.file, at: f.at };
      });
      let { goal, declared } = before ?? { goal: "", declared: [] as string[] };
      // Task end: the goal and the declared paths clear (edited ones stay, above). A scope declared with no Task ends when
      // the Duck goes idle.
      if (before && (goal || declared.length > 0)) {
        const scoped = before.scopeTaskId ?? null;
        if (scoped ? scoped !== (taskId ?? null) : status === "idle") {
          goal = "";
          declared = [];
        }
      }
      const paths = [...new Set([...declared, ...edited.map((e) => e.path)])].slice(0, PATHS_SHOWN_MAX);
      const next: Stored = {
        duckId: duck.id,
        goal,
        stream,
        paths,
        status,
        ...(status === "blocked" ? { blockedOn: "a person" } : {}),
        ...(taskId ? { taskId } : {}),
        declared,
        edited,
        scopeTaskId: goal || declared.length > 0 ? (before?.scopeTaskId ?? null) : null,
        notes: before?.notes ?? [],
        updatedAt: before?.updatedAt ?? now,
      };
      const same =
        before !== undefined &&
        JSON.stringify({ ...before, updatedAt: 0, edited: before.edited.map((e) => e.path) }) ===
          JSON.stringify({ ...next, updatedAt: 0, edited: next.edited.map((e) => e.path) });
      if (!same) {
        next.updatedAt = now;
        this.write(projectId, next);
      }
      rows.push(next);
    }
    return rows;
  }

  private wire(r: Stored): BoardRow {
    return {
      duckId: r.duckId,
      goal: r.goal,
      stream: r.stream,
      paths: r.paths,
      status: r.status,
      ...(r.blockedOn ? { blockedOn: r.blockedOn } : {}),
      ...(r.taskId ? { taskId: r.taskId } : {}),
      updatedAt: r.updatedAt,
    };
  }

  /** The Pond's Board, newest change first. */
  rows(projectId: string): BoardRow[] {
    if (!this.d.store.getProject(projectId)) return [];
    return this.sync(projectId)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.duckId.localeCompare(b.duckId))
      .map((r) => this.wire(r));
  }

  /** Every Pond's Board, for `/state` (a Pond with no rows is left out). */
  all(): Record<string, BoardRow[]> {
    const out: Record<string, BoardRow[]> = {};
    for (const p of this.d.store.listProjects()) {
      const rows = this.rows(p.id);
      if (rows.length > 0) out[p.id] = rows;
    }
    return out;
  }

  /**
   * The Duck states what it is on: `set_scope`. Refused (ScopeError) for a goal over 160 characters, more than 20 paths, a
   * glob or a path outside the Pond. A Private Duck keeps nothing (`shared` false). Returns the other working Ducks in the
   * same Stream whose paths overlap, and tells each of them (and this Duck) at the next briefing.
   */
  setScope(
    session: SessionRow,
    goalRaw: unknown,
    pathsRaw: unknown,
  ): { shared: boolean; row?: BoardRow; overlaps: BoardOverlap[] } {
    const duck = this.d.store.duckBySession(session.id);
    if (!duck) return { shared: false, overlaps: [] };
    const project = this.d.store.getProject(duck.projectId);
    const roots = [project?.rootPath, session.cwd].filter((x): x is string => !!x);
    const ws = session.workspaceId ? this.d.store.getWorkspace(session.workspaceId) : null;
    if (ws?.path) roots.push(ws.path);
    const { goal, paths } = cleanScope(goalRaw, pathsRaw, roots);
    if (this.d.isPrivate?.(duck.projectId, session.id)) return { shared: false, overlaps: [] };
    this.sync(duck.projectId);
    const row = this.read(duck.projectId).get(duck.id);
    if (!row) return { shared: false, overlaps: [] };
    row.goal = goal;
    row.declared = paths;
    row.scopeTaskId = this.d.workingTaskId(session.id);
    row.paths = [...new Set([...paths, ...row.edited.map((e) => e.path)])].slice(0, PATHS_SHOWN_MAX);
    row.updatedAt = this.now();
    this.write(duck.projectId, row);
    const overlaps = this.overlapsFor(duck.projectId, { stream: row.stream, paths: row.paths, excludeDuckId: duck.id });
    for (const o of overlaps) {
      this.notify(duck.projectId, o.duckId, `${nameOf(duck)} is now working in ${o.path}, where you work too.`);
      this.notify(duck.projectId, duck.id, o.line);
    }
    return { shared: true, row: this.wire(row), overlaps };
  }

  /** The other working Ducks of the Stream whose paths overlap `paths`; names the overlapping path. */
  overlapsFor(projectId: string, o: { stream: string; paths: string[]; excludeDuckId?: string }): BoardOverlap[] {
    if (o.paths.length === 0) return [];
    const names = new Map(this.d.store.listDucks(projectId).map((d) => [d.id, nameOf(d)]));
    const out: BoardOverlap[] = [];
    for (const r of this.sync(projectId)) {
      if (r.duckId === o.excludeDuckId || r.status !== "working" || r.stream !== o.stream) continue;
      const path = firstOverlap(o.paths, r.paths);
      if (!path) continue;
      const name = names.get(r.duckId) ?? "A duck";
      out.push({ duckId: r.duckId, name, path, line: `Overlaps ${name} in ${path}` });
    }
    return out.slice(0, 3);
  }

  /** A notice for the Duck's next briefing (kept a few, once each). */
  notify(projectId: string, duckId: string, text: string): void {
    const row = this.read(projectId).get(duckId);
    if (!row || row.notes.includes(text)) return;
    row.notes = [...row.notes, text].slice(-NOTES_MAX);
    this.write(projectId, row);
  }

  /**
   * What a Duck reads when it takes a Task: the other working Ducks' goals and paths, overlaps with its own paths, and the
   * notices left for it (given once). Null without a Pond Board to show.
   */
  briefing(projectId: string, duckId: string): string | null {
    const mine = this.sync(projectId).find((r) => r.duckId === duckId);
    if (!mine) return null;
    const names = new Map(this.d.store.listDucks(projectId).map((d) => [d.id, nameOf(d)]));
    const lines = [
      "Pond Board (who is working on what; it only informs, nobody is blocked):",
      "When you start this task, and again if your plan changes, call set_scope with a one-line goal and the files or directories you expect to touch.",
    ];
    const others = this.sync(projectId).filter((r) => r.duckId !== duckId && r.status === "working");
    for (const r of others) {
      const where = r.paths.length > 0 ? ` in ${r.paths.slice(0, 8).join(", ")}` : "";
      lines.push(`- ${names.get(r.duckId) ?? "A duck"}: ${r.goal || "no goal set"}${where}`);
    }
    const warn = new Set(
      this.overlapsFor(projectId, { stream: mine.stream, paths: mine.paths, excludeDuckId: duckId }).map((o) => o.line),
    );
    for (const n of mine.notes) warn.add(n);
    if (mine.notes.length > 0) {
      mine.notes = [];
      this.write(projectId, mine);
    }
    for (const w of warn) lines.push(w);
    return lines.join("\n");
  }

  /** The Board as text, for `read_room`. Empty when nobody is on anything. */
  readable(projectId: string): string {
    const names = new Map(this.d.store.listDucks(projectId).map((d) => [d.id, nameOf(d)]));
    const lines = this.rows(projectId)
      .filter((r) => r.status !== "idle" || r.goal || r.paths.length > 0)
      .map((r) => {
        const bits = [r.goal || "no goal set", r.paths.length > 0 ? `in ${r.paths.slice(0, 8).join(", ")}` : ""];
        return `- ${names.get(r.duckId) ?? "A duck"} (${r.status}, ${r.stream}): ${bits.filter(Boolean).join(" ")}`;
      });
    return lines.join("\n");
  }
}

export { ScopeError };
