import { logger } from "../utils/logger.js";
import { pondOf } from "./pond-of.js";
import type { HostEvent } from "./host.js";
import {
  fixedFinishWriter,
  writeFinish,
  writeFinishLine,
  type FinishLine,
  type FinishWriterPort,
} from "./room-finish.js";
import type { HostEvents, Room } from "./room.js";
import { personName, traceLine } from "./room-voice.js";
import { TRACE_POST_PREFIX } from "../shared/room-documents.js";
import type { NativeStore } from "./store.js";
import type { TimelineLog } from "./timeline-log.js";

/**
 * RoomTrace (16.2a): a person talks to a Duck in its own chat (a direct turn, `TurnBase.room` not set) and the Duck
 * changes things; the Room hears of it in one plain line ("Upma changed the login page for Sibhi"), written on the
 * Duck's behalf. A turn that changed nothing, a Room turn (it already speaks in the Room) and a solo Pond (the quiet
 * rule, `Room.quietFor`) leave nothing. A private Duck leaves nothing (16.2b, `isPrivate`). Consecutive changing turns
 * of one Duck for one person within 30 minutes update that one line (its text grows, `post-updated`), not add lines.
 */

/** A trace line's id starts with the finish prefix (so it is `onBehalf` on the wire); a replay is a no-op. */
export const TRACE_ID_PREFIX = TRACE_POST_PREFIX;

/** Changing turns of one Duck for one person this close together (end to end) update one line (16.2b). */
export const TRACE_COALESCE_MS = 30 * 60_000;

export interface RoomTraceOptions {
  store: NativeStore;
  room: Room;
  /** Writers tried in order; each is checked by RoomVoice. Default: the worded line itself. */
  writers?: (line: string) => FinishWriterPort[];
  timeoutMs?: number;
  /** 16.2b: a private Duck leaves no line. Flotilla owns the flag; main.ts injects this one question. Default: none is. */
  isPrivate?: (sessionId: string, projectId: string) => boolean;
}

/** What one Duck's open trace line says so far (in memory: a restart starts a new line, never a wrong one). */
interface OpenLine {
  postId: string;
  person: string;
  lastAt: number;
  lastTurnId: string;
  files: Set<string>;
  pushed: boolean;
  shown: boolean;
}

interface Settled {
  id: string;
  projectId: string;
  sessionId: string;
  turnId: string;
  duck: string;
  person: string;
  at: number;
  files: string[];
  pushed: boolean;
  shown: boolean;
}

export class RoomTrace {
  private readonly log: TimelineLog;
  private readonly inflight = new Set<Promise<void>>();
  /** One chain per Duck, so two turns that end close together settle in order into one line. */
  private readonly chains = new Map<string, Promise<void>>();
  private readonly open = new Map<string, OpenLine>();

  constructor(private readonly o: RoomTraceOptions) {
    this.log = o.store.timelineLog();
  }

  /** Watches turn ends. Returns the detach. */
  attach(host: HostEvents): () => void {
    const onEvent = (e: HostEvent): void => {
      try {
        if (e.type === "timeline" && e.event.type === "turn.ended") this.settle(e.sessionId, e.event.turnId);
      } catch (error) {
        logger.warn("room trace failed", { error: String(error) });
      }
    };
    host.on("event", onEvent);
    return () => host.off("event", onEvent);
  }

  /** Resolves when the lines being written are done (tests). */
  idle(): Promise<void> {
    return Promise.all([...this.inflight]).then(() => undefined);
  }

  private settle(sessionId: string, turnId: string): void {
    const turn = this.o.room.sessionTurns(sessionId).find((t) => t.turnId === turnId);
    if (!turn || turn.room || turn.endedAt === undefined || turn.outcome !== "finished") return;
    const s = this.o.store.getSession(sessionId);
    const pond = s ? pondOf(this.o.store, s, { lenient: true }) : null;
    if (!s || !pond) return;
    if (this.o.isPrivate?.(sessionId, pond.id)) return;
    const files = this.log.touchedFiles(sessionId, 20, turnId);
    const pushed = this.log.pushedIn(sessionId, turnId);
    const shown = this.o.store
      .listShownArtifacts(pond.id)
      .some((a) => a.sessionId === sessionId && a.at >= turn.startedAt && a.at <= turn.endedAt! + 5_000);
    if (files.length === 0 && !pushed && !shown) return;
    if (this.o.room.quietFor(pond.id)) return;
    const id = `${TRACE_ID_PREFIX}${sessionId}:${turnId}`;
    if (this.o.store.roomPostById(id)) return;
    const settled: Settled = {
      id,
      projectId: pond.id,
      sessionId,
      turnId,
      duck: this.o.room.duckName(s),
      person: personName(turn.authorName ?? this.o.room.ownerName()),
      at: turn.endedAt,
      files,
      pushed,
      shown,
    };
    const prev = this.chains.get(sessionId) ?? Promise.resolve();
    const run: Promise<void> = prev
      .then(() => this.apply(settled))
      .finally(() => {
        this.inflight.delete(run);
        if (this.chains.get(sessionId) === run) this.chains.delete(sessionId);
      });
    this.chains.set(sessionId, run);
    this.inflight.add(run);
  }

  /** Adds this turn's changes to the Duck's open line when it is the same person within 30 minutes, else starts a new line. */
  private async apply(t: Settled): Promise<void> {
    try {
      const prev = this.open.get(t.sessionId);
      const live =
        prev &&
        prev.person === t.person &&
        t.at >= prev.lastAt &&
        t.at - prev.lastAt <= TRACE_COALESCE_MS &&
        this.o.store.roomPostById(prev.postId)?.deletedAt == null
          ? prev
          : null;
      if (live?.lastTurnId === t.turnId) return;
      const next: OpenLine = {
        postId: live?.postId ?? t.id,
        person: t.person,
        lastAt: t.at,
        lastTurnId: t.turnId,
        files: new Set([...(live?.files ?? []), ...t.files]),
        pushed: (live?.pushed ?? false) || t.pushed,
        shown: (live?.shown ?? false) || t.shown,
      };
      const line = traceLine(t.duck, t.person, { files: [...next.files], pushed: next.pushed, shown: next.shown });
      const writers = this.o.writers?.(line) ?? [fixedFinishWriter(line)];
      const onError = (error: unknown): void =>
        logger.warn("room trace line failed", { error: error instanceof Error ? error.message : String(error) });
      const input = { task: "", reply: line };
      const timeoutMs = this.o.timeoutMs ?? 5_000;
      // 17.3: only a model-written line (injected writers) can be a card; the worded line itself stays plain text.
      const written: FinishLine | null = this.o.writers
        ? await writeFinishLine(writers, input, timeoutMs, onError)
        : await writeFinish(writers, input, timeoutMs, onError).then((x) => (x ? { text: x } : null));
      if (!written) return;
      const { text, card } = written;
      if (live) {
        // The line grows in place; readers (the Room, the web, Members through room-sync) hear `post-updated`.
        if (this.o.store.updateRoomPostLine(live.postId, text, card ?? null)) {
          this.o.room.emit("post-updated", this.o.store.roomPostById(live.postId)!);
        }
      } else {
        if (this.o.store.roomPostById(t.id)) return;
        this.o.room.post({
          id: t.id,
          projectId: t.projectId,
          author: { kind: "agent", id: t.sessionId, name: t.duck },
          sessionId: t.sessionId,
          kind: "message",
          text,
          ...(card ? { card } : {}),
          // Squeak wrote it for the Duck: it must not wake anyone it names.
          noWake: true,
          at: t.at,
        });
      }
      this.open.set(t.sessionId, next);
    } catch (error) {
      logger.warn("room trace post failed", { error: String(error) });
    }
  }
}
