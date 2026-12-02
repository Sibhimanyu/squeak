// Owns the handover note (21.16): before a Duck's chat compacts or its Task is handed on, one short plain-words note
// of what was decided and what is still open goes into the Task's thread. It makes no model call and never posts
// outside a Task thread; the host and RoomTasks only tell it when.
import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { cleanHandoffSummary, clipAtWord } from "./room-handoff-summary.js";
import type { Room } from "./room.js";
import { askOf, askOfRequest } from "./room-turns.js";
import { check } from "./room-voice.js";
import type { NativeStore, RoomPostRow } from "./store.js";

export type HandoverReason = "compact" | "handoff" | "restart";

const INTRO: Record<HandoverReason, string> = {
  compact: "Before I tidy up my memory of this work, here is where things stand.",
  handoff: "Before I pass this on, here is where things stand.",
  restart: "Before I carry on from another Mac, here is where things stand.",
};
const QUESTION_MAX = 160;
const QUESTIONS_MAX = 2;

/** The slice of the host this listens to. */
export interface BeforeCompactEvents {
  on(event: "before-compact", listener: (e: { sessionId: string }) => void): unknown;
  off(event: "before-compact", listener: (e: { sessionId: string }) => void): unknown;
}

export interface HandoverNoteOptions {
  store: NativeStore;
  room: Room;
  /** The post that is the thread of the Task this chat holds now; null when it holds none. */
  threadOf: (sessionId: string) => string | null;
}

/**
 * The note's words, deterministic: where things stand is the Duck's last finished reply (two sentences at most); the
 * open questions are the question it is waiting on and the one its last reply closed with. Each part that would not
 * pass RoomVoice (a file name, a commit code) is left out; null when nothing is left to say.
 */
export function composeHandover(
  reason: HandoverReason,
  decided: string | null,
  questions: string[],
  passes: (text: string) => boolean = (t) => check(t).ok,
): string | null {
  const tries: Array<[string | null, string[]]> = [
    [decided, questions],
    [null, questions],
    [decided, []],
  ];
  for (const [d, qs] of tries) {
    if (!d && qs.length === 0) continue;
    const parts = [INTRO[reason]];
    if (d) parts.push(`Decided so far: ${d}`);
    if (qs.length > 0) parts.push(`Still open: ${qs.join(" ")}`);
    const text = parts.join(" ");
    if (passes(text)) return text;
  }
  return null;
}

export class HandoverNote {
  private readonly last = new Map<string, string>();

  constructor(private readonly o: HandoverNoteOptions) {}

  /** Writes a note whenever the host is about to compact a chat. Returns the detach. */
  attach(host: BeforeCompactEvents): () => void {
    const onCompact = (e: { sessionId: string }): void => {
      this.write(e.sessionId, "compact");
    };
    host.on("before-compact", onCompact);
    return () => host.off("before-compact", onCompact);
  }

  /** The note as posted, or null: flag off, no Task thread, nothing to say, the same note already posted, or refused. Never throws. */
  write(sessionId: string, reason: HandoverReason): RoomPostRow | null {
    try {
      if (!flag("handoverNote") || !flag("roomPostThreads")) return null;
      const s = this.o.store.getSession(sessionId);
      const threadOf = s ? this.o.threadOf(sessionId) : null;
      if (!s || !threadOf) return null;
      const last = this.o.room
        .sessionTurns(sessionId)
        .filter((t) => t.endedAt !== undefined && t.outcome === "finished" && t.reply?.trim())
        .at(-1);
      const decided = last?.reply ? cleanHandoffSummary(last.reply) : null;
      const asked = [
        ...this.o.store
          .openRequests(sessionId)
          .filter((r) => r.kind === "question")
          .map((r) => askOfRequest(r.id, r.payload)?.question),
        askOf(last?.reply)?.question,
      ].filter((q): q is string => Boolean(q?.trim()));
      const questions = [...new Set(asked.map((q) => clipAtWord(q.trim().replace(/\s+/g, " "), QUESTION_MAX)))].slice(
        0,
        QUESTIONS_MAX,
      );
      const text = composeHandover(reason, decided, questions);
      if (!text || this.last.get(sessionId) === text) return null;
      const row = this.o.room.agentPost(s, { kind: "message", text, threadOf, noWake: true });
      if (row) this.last.set(sessionId, text);
      return row;
    } catch (error) {
      logger.warn("handover note skipped", { error: String(error) });
      return null;
    }
  }
}
