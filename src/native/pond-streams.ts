/**
 * PondStreams: the Pond's Streams as the sidebar will list them (Main first, then Streams newest first), each with the
 * Ducks in it and one status rollup. Membership comes only from `duck_streams` (a Duck with none is in Main); `join`
 * and `leave` wrap Placement. Read-only over the store and not wired to any route yet; it must not decide status
 * itself (it asks `shared/chat-status.ts`) or run git.
 */
import { classify, rollup, type ChatClassification, type ChatRollup } from "../shared/chat-status.js";
import type { OpenedStream, OpenStreamRequest, Placement } from "./placement.js";
import { PlacementError } from "./placement.js";
import type { DuckRow, NativeStore } from "./store.js";
import type { WorkspaceRow } from "./types.js";

/** The id of the Pond's Main in a `StreamView` (a Stream's id is its workspace id). */
export const MAIN_STREAM_ID = "main";

export interface StreamView {
  id: string;
  name: string;
  branch: string;
  main: boolean;
  /** The Ducks in it, oldest first. A Duck in several Streams is in each. */
  ducks: DuckRow[];
  status: ChatRollup;
  /** Changed lines. Zero until 11.1b caches them off the `/state` path. */
  added: number;
  removed: number;
  /** Newest chat activity of its Ducks (ms); a Stream nobody is in reads as created. */
  lastActiveAt: number;
}

export interface PondStreamsOptions {
  store: NativeStore;
  placement: Placement;
  now?: () => number;
}

export class PondStreams {
  private readonly now: () => number;

  constructor(private readonly o: PondStreamsOptions) {
    this.now = o.now ?? Date.now;
  }

  /** Main first, then the Pond's live Streams by `lastActiveAt` newest first (ties: oldest created first). */
  streamsOf(pondId: string): StreamView[] {
    const { store } = this.o;
    const project = store.getProject(pondId);
    if (!project) return [];
    const live = store.listWorkspaces(pondId).filter((w) => w.state !== "archived");
    const members = new Map<string, DuckRow[]>(live.map((w) => [w.id, []]));
    const inMain: DuckRow[] = [];
    for (const duck of store.listDucks(pondId)) {
      if (duck.currentSessionId && store.getSession(duck.currentSessionId)?.archivedAt) continue;
      const mine = store.duckStreams(duck.id);
      if (mine.length === 0) inMain.push(duck);
      for (const w of mine) members.get(w.id)?.push(duck);
    }
    const main = this.view({ id: MAIN_STREAM_ID, name: "Main", branch: project.defaultBranch, main: true }, inMain, 0);
    const streams = live.map((w) => this.view(streamOf(w), members.get(w.id) ?? [], Date.parse(w.createdAt) || 0));
    // `live` is oldest first and the sort is stable, so equal activity keeps creation order.
    streams.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    return [main, ...streams];
  }

  /** The Duck creates or joins a Stream: Placement's `openStream` for the Duck's current chat. */
  join(duckId: string, req: OpenStreamRequest): Promise<OpenedStream> {
    return this.o.placement.openStream(this.chatOf(duckId), req);
  }

  /** The Duck leaves a Stream (`ref`: its branch or title; omitted when it is in just one). */
  leave(duckId: string, ref?: string): { stream: WorkspaceRow; streams: WorkspaceRow[] } {
    return this.o.placement.leaveStream(this.chatOf(duckId), ref);
  }

  private chatOf(duckId: string): string {
    const sessionId = this.o.store.duckRow(duckId)?.currentSessionId;
    if (!sessionId) throw new PlacementError("this duck has no chat", 409);
    return sessionId;
  }

  private view(
    base: Pick<StreamView, "id" | "name" | "branch" | "main">,
    ducks: DuckRow[],
    created: number,
  ): StreamView {
    const { store } = this.o;
    const classes: ChatClassification[] = [];
    let last = 0;
    for (const duck of ducks) {
      const s = duck.currentSessionId ? store.getSession(duck.currentSessionId) : null;
      if (!s) continue;
      classes.push(
        classify({ status: s.status, errorSeenAt: s.errorSeenAt, updatedAt: s.updatedAt }, { nowMs: this.now() }),
      );
      last = Math.max(last, Date.parse(s.updatedAt) || 0);
    }
    return { ...base, ducks, status: rollup(classes), added: 0, removed: 0, lastActiveAt: last || created };
  }
}

function streamOf(w: WorkspaceRow): Pick<StreamView, "id" | "name" | "branch" | "main"> {
  return { id: w.id, name: w.title, branch: w.branch, main: false };
}
