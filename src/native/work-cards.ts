// WorkCards: the one place a Task becomes a work card (Room v3). `project(task)` is the whole interface a reader needs:
// the Task in, its card out, with a `version` that moves only when what the card shows changes and a `settled` the
// surfaces draw and never re-derive. Everything a card reads besides the Task (the Duck's timeline, its open request,
// the pull request, the files it showed) comes through ports given at construction, so a test builds a real store and
// asks for cards. The caches behind it (versions, settled step facts, shown files, the sidebar caption, the parsed Task
// rows) are projection caches: nothing outside this file keeps one.
//
// RoomTasks keeps the Task state, the routing and the actions; it asks this module for every card, the shelf, the
// sidebar caption, the decisions' facts and the live window of Tasks a page carries.

import { createHash } from "node:crypto";

import type { DecideFacts } from "./room-task-decide.js";
import { isSplit } from "./work-state/moves.js";
import { TASK_LISTED_MS, type RoomTask, type RoomTasksOptions } from "./room-task-types.js";
import { taskActionsOf } from "./task-actions.js";
import { momentOf } from "./room-task-decide.js";
import {
  artifactsOfTask,
  buildShelf,
  readShown,
  type ShelfItem,
  type ShelfTask,
  type WorkArtifact,
} from "./room-shelf.js";
import {
  buildSplitCard,
  buildWorkCard,
  factsFromMilestones,
  type OpenRequestFact,
  taskViewOfRow,
  type StepFacts,
  type WorkCard,
} from "./room-work-card.js";
import { Thumbs, type RunTool } from "./room-thumbs.js";
import { countFor, TaskDiffCounts, type TaskChangesPort, type TaskCounts } from "./work-card-diff.js";
import { pondOf } from "./pond-of.js";
import type { NativeStore } from "./store.js";
import type { Room } from "./room.js";
import type { TaskView, WorkReader } from "./work-state/index.js";

/** At most this many settled cards older than the listing window come with one page of the Room. */
const SETTLED_CARDS_MAX = 200;
/** At most this many live Tasks come with one page. */
const LIVE_TASKS_MAX = 50;
/** How long a chat's settled caption is reused when no Task write cleared it (a pull request can merge outside Squeak). */
const CAPTION_MS = 15_000;

type PullRequestFact = { number: number; url: string; state: "open" | "merged" | "closed" };

/** What a projection reads besides the Task. Every one is a port: the production adapters are the store, the Room and git. */
export interface WorkCardsDeps {
  store: NativeStore;
  room: Pick<Room, "cardSteps" | "ownerName">;
  now: () => number;
  /**
   * WorkState's reads: every card's status, now, Ducklings, Need, outcome and routing come from the Task's `TaskView`.
   * Absent (or a Task it does not know): a view is made from the Task row alone, with the chat's open request as its Need.
   */
  work?: () => Pick<WorkReader, "task"> | undefined;
  /** The chat's pull request as the git cache last knew it (sync, never runs git). Absent: the Task's milestones only. */
  pullRequest?: NonNullable<RoomTasksOptions["pullRequest"]>;
  /** A private Duck's chat: nothing of it reaches the Shelf or a card's files. */
  isPrivate?: RoomTasksOptions["isPrivate"];
  /** WorkState's word for where a Task came from: an `outside` Task is work a person started outside the Room. */
  originOf?: (taskId: string) => string | undefined;
  /** The Duck's Stream changes against its target (async, git). Absent: cards carry no counts. */
  taskChanges?: TaskChangesPort;
  /** Where a Task's counts are kept across restarts. */
  countsPath?: string;
  /** Counts or a thumbnail for a Task arrived after its card was built: draw it again. */
  onCounts?: (taskId: string) => void;
  /** Where thumbnails are cached (`<support dir>/thumbs`); absent: no thumbnails. */
  thumbsDir?: string;
  /** The image tools (`sips`, `qlmanage`) as a port; tests fake it. */
  runTool?: RunTool;
}

/** A Task that is over: done or dropped. The one reading of "over" for a Task (a card's `settled` is the card-level one). */
export const taskEnded = (t: Pick<RoomTask, "state">): boolean => t.state === "done" || t.state === "dropped";

const bareTurn = (to: NonNullable<RoomTask["handedTo"]>): string | undefined =>
  to.turnId?.startsWith(`${to.sessionId}:`) ? to.turnId.slice(to.sessionId.length + 1) : to.turnId;

/** The card's files with the counts git gave for each (a name that matches no one changed file stays without). */
function withCounts(steps: StepFacts, counts: TaskCounts): StepFacts {
  return {
    ...steps,
    files: steps.files.map((f) => {
      const c = countFor(f.path, counts);
      return c ? { ...f, added: c.added, removed: c.removed } : f;
    }),
  };
}

export class WorkCards {
  /** Per card, its last content and version (a change bumps it); the first version is the clock, so it only grows across restarts. */
  private readonly versions = new Map<string, { sig: string; version: number }>();
  /** A settled Task's step facts never change: kept by Task id and its last update. */
  private readonly settledSteps = new Map<string, { at: number; steps: StepFacts }>();
  /** A settled Task's shown files never change either: kept by Task id and its last update. */
  private readonly settledArtifacts = new Map<string, { at: number; list: WorkArtifact[] }>();
  /** The sidebar caption's settled outcome per chat (one read of the Pond's Tasks, not one per idle chat per render). */
  private readonly captions = new Map<string, { at: number; outcome: string | undefined }>();
  /** Each Task row parsed once per version of its data: reading a page or the shelf again parses nothing. */
  private readonly parsed = new Map<string, { data: string; task: RoomTask }>();

  /** Per-file counts behind the cards' file chips and the result's diffstat (absent without a `taskChanges` port). */
  private readonly diff?: TaskDiffCounts;

  /** Data-URI thumbnails for the files a card and the Shelf show (absent without a `thumbsDir`). */
  private readonly thumbs?: Thumbs;
  /** The Tasks waiting for a file's thumbnail, by the file's path. */
  private readonly thumbWaiters = new Map<string, Set<string>>();

  constructor(private readonly d: WorkCardsDeps) {
    if (d.thumbsDir) {
      this.thumbs = new Thumbs({
        dir: d.thumbsDir,
        ...(d.runTool ? { run: d.runTool } : {}),
        onReady: (file) => this.thumbReady(file),
      });
    }
    if (d.taskChanges) {
      this.diff = new TaskDiffCounts({
        read: d.taskChanges,
        now: d.now,
        ...(d.countsPath ? { persistPath: d.countsPath } : {}),
        onReady: (id) => d.onCounts?.(id),
      });
    }
  }

  // ---- the interface ----

  /**
   * The Task's work card: its own, or for a split parent the one made of its sub-Tasks; none for a sub-Task, a proposed
   * Task or one nobody holds. The `version` is stable while the card's content is.
   */
  project(task: RoomTask, state = task.state): WorkCard | undefined {
    const to = task.handedTo;
    if (!to) return isSplit(task) ? this.splitParent(task, state) : undefined;
    if (this.isSubTask(task)) return undefined;
    const input = this.input(task, to);
    return input ? this.versioned(task, state, buildWorkCard({ ...input, version: 0 })) : undefined;
  }

  /** Spec 30: a Task cut into sub-Tasks by a split that was not undone is the parent of each; they share its Room message. */
  isSubTask(task: RoomTask): boolean {
    const parent = task.parentTaskId ? this.byId(task.parentTaskId) : undefined;
    return !!parent && isSplit(parent) && !!parent.split?.children.includes(task.id);
  }

  /**
   * The Pond's Tasks `RoomView` reads: open ones plus those updated in the last 24 h (the live window), and every
   * settled card that began inside `window`, the newest `SETTLED_CARDS_MAX` of them. Oldest first. Without a window only
   * the live slice. The Tasks are shared and read-only.
   */
  window(projectId: string, window?: { from: number; to: number }): RoomTask[] {
    const cutoff = this.d.now() - TASK_LISTED_MS;
    const all = this.tasks(projectId).filter((t) => !t.hidden);
    const byAge = (a: RoomTask, b: RoomTask): number => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
    // Live: not over yet, or touched inside the window.
    const isLive = (t: RoomTask): boolean => !taskEnded(t) || t.updatedAt >= cutoff;
    const live = all.filter(isLive).sort(byAge).slice(-LIVE_TASKS_MAX);
    const old = window
      ? all
          .filter((t) => !isLive(t) && t.handedTo && t.createdAt >= window.from && t.createdAt < window.to)
          .sort(byAge)
          .slice(-SETTLED_CARDS_MAX)
      : [];
    return [...old, ...live];
  }

  /** Room v3: what the Pond's Ducks made, newest first, each linked to its card (`room-shelf.ts`). */
  shelf(projectId: string): ShelfItem[] {
    const rows = this.d.store.listShownArtifacts(projectId).filter((r) => !this.d.isPrivate?.(r.sessionId, projectId));
    return buildShelf(readShown(rows, this.thumbOf), this.shelfTasks(projectId));
  }

  /** The fold line ("PR #214 merged") of the chat's newest Task when that Task is over, for its sidebar caption. */
  caption(sessionId: string): string | undefined {
    const hit = this.captions.get(sessionId);
    if (hit && this.d.now() - hit.at < CAPTION_MS) return hit.outcome;
    const outcome = this.outcomeOf(sessionId);
    this.captions.set(sessionId, { at: this.d.now(), outcome });
    return outcome;
  }

  /** A Task was written: every caption may have changed. */
  taskWritten(): void {
    this.captions.clear();
  }

  /** A dropped Task's card is gone for good: its version memory goes (a later Task never inherits it). */
  taskDropped(taskId: string): void {
    this.versions.delete(taskId);
    this.diff?.forget(taskId);
  }

  /** A chat ended (archived): its caption goes, and so does the version memory of its dropped Tasks. Returns the ids of the Tasks it held. */
  chatEnded(sessionId: string): string[] {
    this.captions.delete(sessionId);
    const pond = this.pondOfChat(sessionId);
    if (!pond) return [];
    const held = this.tasks(pond).filter((t) => t.handedTo?.sessionId === sessionId);
    for (const t of held) if (t.state === "dropped") this.versions.delete(t.id);
    return held.map((t) => t.id);
  }

  /** The Task's open pull request and failed step, read the way its card reads them (what a decision needs). */
  decisionFacts(task: RoomTask): DecideFacts {
    const to = task.handedTo;
    if (!to) return {};
    const steps = this.d.room.cardSteps(to.sessionId, { turnId: bareTurn(to), since: task.createdAt });
    // Only the chat's newest Task may read the chat's live pull request; an older Task has its own milestones only.
    const live = this.d.pullRequest?.(to.sessionId) ?? null;
    const own = this.isNewestOfChat(task) ? live : null;
    const pr = own ?? factsFromMilestones(task.milestones ?? []).pr ?? null;
    return { pr, live, ...(steps.failedStep ? { failedStep: steps.failedStep } : {}) };
  }

  /** The Pond's Tasks, each row parsed once per version of its data. Shared and read-only: copy before changing one. */
  tasks(projectId: string): RoomTask[] {
    return this.d.store.roomTaskRows(projectId).map((r) => this.parse(r));
  }

  // ---- inside ----

  private parse(r: { id: string; data: string }): RoomTask {
    const hit = this.parsed.get(r.id);
    if (hit && hit.data === r.data) return hit.task;
    const task = JSON.parse(r.data) as RoomTask;
    this.parsed.set(r.id, { data: r.data, task });
    return task;
  }

  private byId(id: string): RoomTask | undefined {
    const r = this.d.store.roomTaskRow(id);
    return r ? this.parse(r) : undefined;
  }

  private pondOfChat(sessionId: string): string | null {
    const s = this.d.store.getSession(sessionId);
    return (s ? pondOf(this.d.store, s, { lenient: true }) : null)?.id ?? null;
  }

  /** A card's version moves only when the card itself changes (the signature of the card at version 0 differs). */
  private versioned(task: RoomTask, state: RoomTask["state"], card: WorkCard): WorkCard {
    const projected = { ...card, actions: taskActionsOf(task, state, card.moment) };
    const sig = createHash("sha1").update(JSON.stringify(projected)).digest("hex");
    let v = this.versions.get(task.id);
    if (!v) this.versions.set(task.id, (v = { sig, version: this.d.now() }));
    else if (v.sig !== sig) {
      v.sig = sig;
      v.version += 1;
    }
    return { ...projected, version: v.version };
  }

  /** Is this the newest Task its chat holds? (The chat's live pull request belongs to that one alone.) */
  private isNewestOfChat(task: RoomTask): boolean {
    const sid = task.handedTo?.sessionId;
    const row = this.d.store.roomTaskRow(task.id);
    if (!sid || !row) return true;
    for (const t of this.tasks(row.projectId)) {
      if (t.id === task.id || t.handedTo?.sessionId !== sid || t.proposed) continue;
      if (t.createdAt > task.createdAt || (t.createdAt === task.createdAt && t.id > task.id)) return false;
    }
    return true;
  }

  /** Who asked: the author of the Room post the Task grew from. */
  private askedByOf(task: RoomTask): WorkCard["askedBy"] {
    // an outside Task has no Room post: the person whose turn it was is on the Task
    if (task.askedBy) return { kind: "person", id: task.askedBy.id, name: task.askedBy.name };
    const post = this.d.store.roomPostById(task.messageId);
    return post
      ? {
          kind: post.authorKind === "person" ? "person" : "duck",
          id: post.authorId ?? (post.authorKind === "person" ? "owner" : ""),
          name: post.authorName,
        }
      : { kind: "person", id: "owner", name: this.d.room.ownerName() };
  }

  /** The split parent's one card, from its sub-Tasks' cards (`buildSplitCard`), in sub-Task creation order. */
  private splitParent(task: RoomTask, state: RoomTask["state"]): WorkCard | undefined {
    const kids = (task.split?.children ?? []).flatMap((id) => {
      const t = this.byId(id);
      return t ? [t] : [];
    });
    if (kids.length === 0) return undefined;
    const children = kids.map((t) => {
      const input = t.handedTo ? this.input(t, t.handedTo) : undefined;
      return { task: t, card: input ? buildWorkCard({ ...input, version: 0 }) : undefined };
    });
    const askedBy = this.askedByOf(task);
    return this.versioned(task, state, buildSplitCard({ task, askedBy, children, version: 0 }));
  }

  private input(task: RoomTask, to: NonNullable<RoomTask["handedTo"]>) {
    if (task.proposed) return undefined;
    const { store, room } = this.d;
    const duck = to.duckId ? store.duckRow(to.duckId) : store.duckBySession(to.sessionId);
    const over = taskEnded(task);
    const cached = this.settledSteps.get(task.id);
    const steps =
      over && cached && cached.at === task.updatedAt
        ? cached.steps
        : room.cardSteps(
            to.sessionId,
            { turnId: bareTurn(to), since: task.createdAt },
            over ? task.updatedAt : undefined,
          );
    if (over) this.settledSteps.set(task.id, { at: task.updatedAt, steps });
    const counts: TaskCounts | undefined = this.diff?.get(task.id, to.sessionId, over, this.isNewestOfChat(task));
    const open = task.state === "working" || task.state === "blocked";
    const facts = factsFromMilestones(task.milestones ?? []);
    const live = this.isNewestOfChat(task) ? (this.d.pullRequest?.(to.sessionId) ?? null) : null;
    const failed = task.state === "dropped" || task.state === "blocked" || !!task.needsYou;
    return {
      task,
      askedBy: this.askedByOf(task),
      duck: {
        duckId: duck?.id ?? to.duckId ?? "",
        name: duck?.name?.trim() || to.title,
        sessionId: to.sessionId,
        ...(duck?.id || to.duckId ? { id: duck?.id ?? to.duckId! } : {}),
        ...(duck?.colourSeed ? { colourSeed: duck.colourSeed } : {}),
      },
      steps: counts ? withCounts(steps, counts) : steps,
      ...(counts && task.state === "done" ? { diffstat: counts.totals } : {}),
      view: this.viewOf(task, to.sessionId, open),
      pr: live ?? facts.pr ?? null,
      release: facts.release ?? null,
      artifacts: task.state === "done" ? this.artifactsOf(task, to.sessionId) : [],
      errorText: failed ? store.latestErrorText(to.sessionId) : null,
      sessionTitle: store.getSession(to.sessionId)?.title ?? null,
      outside: this.d.originOf?.(task.id) === "outside",
    };
  }

  /** The Task as WorkState reads it; for a Task it does not know, one made from the row (a Need only from the chat's open request). */
  private viewOf(task: RoomTask, sessionId: string, open: boolean): TaskView {
    const known = this.d.work?.()?.task(task.id);
    if (known) return known;
    const projectId = this.d.store.roomTaskRow(task.id)?.projectId ?? "";
    return taskViewOfRow(task, projectId, open ? this.openRequestOf(sessionId) : null);
  }

  /** The Duck's newest open question or approval request, as the card shows it. */
  private openRequestOf(sessionId: string): OpenRequestFact | null {
    const r = this.d.store.openRequests(sessionId).at(-1);
    if (!r) return null;
    const m = momentOf(r);
    return {
      kind: m.kind,
      requestId: r.id,
      text: m.text,
      ...(m.kind === "question" ? { options: m.options ?? [] } : {}),
      ...(m.command ? { command: m.command } : {}),
    };
  }

  /** The files this Task's Duck showed; a settled Task's are kept by its last update. */
  private artifactsOf(task: RoomTask, sessionId: string): WorkArtifact[] {
    const projectId = this.d.store.roomTaskRow(task.id)?.projectId;
    // Private first: a Duck that went private after its Task settled shows nothing of it, cached or not.
    if (!projectId || this.d.isPrivate?.(sessionId, projectId)) return [];
    const cached = this.settledArtifacts.get(task.id);
    if (cached && cached.at === task.updatedAt) return cached.list;
    const list = artifactsOfTask(
      task.id,
      readShown(
        this.d.store.listShownArtifacts(projectId).filter((r) => r.sessionId === sessionId),
        this.thumbOf,
      ),
      this.shelfTasks(projectId),
    );
    // A file whose thumbnail is still being made: its card is drawn again when it is ready.
    for (const a of list) {
      if (a.thumb || !this.thumbs || !Thumbs.eligible(a.openPath)) continue;
      const waiting = this.thumbWaiters.get(a.openPath) ?? new Set<string>();
      waiting.add(task.id);
      this.thumbWaiters.set(a.openPath, waiting);
    }
    this.settledArtifacts.set(task.id, { at: task.updatedAt, list });
    return list;
  }

  private readonly thumbOf = (file: string): string | undefined => this.thumbs?.get(file);

  /** A thumbnail is new: the cards that name the file forget their kept file list and are sent again. */
  private thumbReady(file: string): void {
    const waiting = this.thumbWaiters.get(file);
    this.thumbWaiters.delete(file);
    for (const id of waiting ?? []) {
      this.settledArtifacts.delete(id);
      this.d.onCounts?.(id);
    }
  }

  /** The Tasks a Duck holds, as the Shelf reads them (PR and release from the git cache for a chat's newest, else the milestones). */
  private shelfTasks(projectId: string): ShelfTask[] {
    const all = this.tasks(projectId).filter(
      (t) => t.handedTo && !t.proposed && !this.d.isPrivate?.(t.handedTo.sessionId, projectId),
    );
    const newest = new Map<string, string>();
    for (const t of all) {
      const sid = t.handedTo!.sessionId;
      const cur = all.find((x) => x.id === newest.get(sid));
      if (!cur || t.createdAt > cur.createdAt) newest.set(sid, t.id);
    }
    return all.map((t) => {
      const sid = t.handedTo!.sessionId;
      const facts = factsFromMilestones(t.milestones ?? []);
      const live = newest.get(sid) === t.id ? this.d.pullRequest?.(sid) : null;
      const pr: PullRequestFact | { number: number; url: string } | null | undefined = live ?? facts.pr;
      return {
        id: t.id,
        title: t.title,
        sessionId: sid,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        ...(pr ? { pr: { number: pr.number, url: pr.url } } : {}),
        ...(facts.release ? { release: facts.release } : {}),
      };
    });
  }

  private outcomeOf(sessionId: string): string | undefined {
    const pond = this.pondOfChat(sessionId);
    if (!pond) return undefined;
    const newest = this.tasks(pond)
      .filter((t) => t.handedTo?.sessionId === sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!newest || !taskEnded(newest)) return undefined;
    return this.project(newest)?.outcome;
  }
}
