import { logger } from "../utils/logger.js";
import { pondOf } from "./pond-of.js";
import type { HostEvent } from "./host.js";
import { FINISH_ID_PREFIX, fixedFinishWriter, writeFinish, type FinishWriterPort } from "./room-finish.js";
import type { HostEvents, Room } from "./room.js";
import { personName, traceLine } from "./room-voice.js";
import type { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";

/**
 * RoomTrace (16.2a): a person talks to a Duck in its own chat (a direct turn, `TurnBase.room` not set) and the Duck
 * changes things; the Room hears of it in one plain line ("Upma changed the login page for Sibhi"), written on the
 * Duck's behalf. A turn that changed nothing, a Room turn (it already speaks in the Room) and a solo Pond (the quiet
 * rule, `Room.quietFor`) leave nothing.
 */

/** A trace line's id starts with the finish prefix (so it is `onBehalf` on the wire); a replay is a no-op. */
export const TRACE_ID_PREFIX = `${FINISH_ID_PREFIX}trace:`;

export interface RoomTraceOptions {
  store: NativeStore;
  room: Room;
  /** Writers tried in order; each is checked by RoomVoice. Default: the worded line itself. */
  writers?: (line: string) => FinishWriterPort[];
  timeoutMs?: number;
}

export class RoomTrace {
  private readonly log: TimelineLog;
  private readonly inflight = new Set<Promise<void>>();

  constructor(private readonly o: RoomTraceOptions) {
    this.log = new TimelineLog(o.store.db);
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
    const files = this.log.touchedFiles(sessionId, 20, turnId);
    const pushed = this.log.pushedIn(sessionId, turnId);
    const shown = this.o.store
      .listShownArtifacts(pond.id)
      .some((a) => a.sessionId === sessionId && a.at >= turn.startedAt && a.at <= turn.endedAt! + 5_000);
    if (files.length === 0 && !pushed && !shown) return;
    if (this.o.room.quietFor(pond.id)) return;
    const id = `${TRACE_ID_PREFIX}${sessionId}:${turnId}`;
    if (this.o.store.roomPostById(id)) return;
    const duck = this.o.room.duckName(s);
    const person = personName(turn.authorName ?? this.o.room.ownerName());
    const line = traceLine(duck, person, { files, pushed, shown });
    const writers = this.o.writers?.(line) ?? [fixedFinishWriter(line)];
    const run = this.write(id, pond.id, sessionId, duck, line, writers, turn.endedAt).finally(() =>
      this.inflight.delete(run),
    );
    this.inflight.add(run);
  }

  private async write(
    id: string,
    projectId: string,
    sessionId: string,
    duck: string,
    line: string,
    writers: FinishWriterPort[],
    at: number,
  ): Promise<void> {
    try {
      const text = await writeFinish(writers, { task: "", reply: line }, this.o.timeoutMs ?? 5_000, (error) =>
        logger.warn("room trace line failed", { error: error instanceof Error ? error.message : String(error) }),
      );
      if (!text || this.o.store.roomPostById(id)) return;
      this.o.room.post({
        id,
        projectId,
        author: { kind: "agent", id: sessionId, name: duck },
        sessionId,
        kind: "message",
        text,
        // Squeak wrote it for the Duck: it must not wake anyone it names.
        noWake: true,
        at,
      });
    } catch (error) {
      logger.warn("room trace post failed", { error: String(error) });
    }
  }
}
