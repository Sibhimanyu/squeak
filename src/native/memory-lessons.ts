// Owns 21.18: before a chat compacts or a Duck hands its Task on, up to two lasting lessons from its last finished reply
// go into the pond's Memory, through the same service and caps as `remember`. No model call; if unsure, writes nothing.
import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { redactSecrets } from "../utils/redact-secrets.js";
import { NOTEBOOK_ENTRY_MAX, NOTEBOOK_PER_TASK, NotebookError, type PondNotebook } from "./pond-notebook.js";
import type { BeforeCompactEvents } from "./handover-note.js";
import type { Room } from "./room.js";
import { check } from "./room-voice.js";
import type { NativeStore } from "./store.js";

/** Most lessons one event writes. */
export const LESSONS_PER_EVENT = 2;
const MIN_CHARS = 25;

// A sentence reads as a lasting rule only when it carries one of these (an always/never, a must, a habit).
const RULE_WORD =
  /\b(always|never|whenever|every time|must|make sure|be sure to|remember to|prefer|do not|don't|should not|shouldn't)\b/i;
// Anything about this one piece of work: first person, "now", results, plans, a file name or code in code font.
const ONE_OFF =
  /\b(i|i'm|i've|i'll|me|my|we|we've|we'll|let me|now|today|just|so far|for now|currently|this time|next|tests? pass(?:es|ed)?|done|fixed|added|updated)\b|[`/\\]|\.\w{1,5}\b(?=\s|$)|\b[0-9a-f]{7,40}\b/i;

function sentencesOf(reply: string): string[] {
  const flat = reply
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.match(/[^.!?]+[.!?]+(?=\s|$)/g)?.map((x) => x.trim()) ?? [];
}

/** The lasting rules in a reply, at most LESSONS_PER_EVENT: a statement with a rule word and nothing one-off in it. */
export function lessonsOf(reply: string): string[] {
  const out: string[] = [];
  for (const sentence of sentencesOf(reply)) {
    if (out.length >= LESSONS_PER_EVENT) break;
    if (sentence.length < MIN_CHARS || sentence.length > NOTEBOOK_ENTRY_MAX) continue;
    if (sentence.endsWith("?") || !RULE_WORD.test(sentence) || ONE_OFF.test(sentence)) continue;
    // Members read Memory: anything that looks like a secret or a long code is never saved.
    if (redactSecrets(sentence) !== sentence) continue;
    if (!check(sentence).ok || out.includes(sentence)) continue;
    out.push(sentence);
  }
  return out;
}

export interface MemoryLessonsOptions {
  store: NativeStore;
  room: Room;
  notebook: PondNotebook;
  /** The Task this chat is working on now (as `remember` asks); null when it holds none. */
  workingTaskOf: (sessionId: string) => { projectId: string; task: { id: string; title: string } } | null;
}

export class MemoryLessons {
  constructor(private readonly o: MemoryLessonsOptions) {}

  /** Writes lessons whenever the host is about to compact a chat. Returns the detach. */
  attach(host: BeforeCompactEvents): () => void {
    const onCompact = (e: { sessionId: string }): void => void this.write(e.sessionId);
    host.on("before-compact", onCompact);
    return () => host.off("before-compact", onCompact);
  }

  /** How many entries were added. Flag off, no Task, no lesson, a repeat or a cap: 0. Never throws. */
  write(sessionId: string): number {
    try {
      if (!flag("handoverNote")) return 0;
      const { store, room, notebook } = this.o;
      const s = store.getSession(sessionId);
      const working = s ? this.o.workingTaskOf(sessionId) : null;
      if (!s || !working) return 0;
      const last = room
        .sessionTurns(sessionId)
        .filter((t) => t.endedAt !== undefined && t.outcome === "finished" && t.reply?.trim())
        .at(-1);
      if (!last?.reply) return 0;
      const by = store.duckBySession(sessionId)?.name ?? s.title ?? null;
      let added = 0;
      for (const lesson of lessonsOf(last.reply)) {
        // A lesson already in Memory costs no slot of the Task's few.
        if (store.notebookEntries(working.projectId).some((e) => e.text === lesson)) continue;
        let slot = 0;
        for (let n = 1; n <= NOTEBOOK_PER_TASK && !slot; n++) {
          if (store.markOnce(`notebook:${working.task.id}:${n}`, Date.now())) slot = n;
        }
        if (!slot) break;
        try {
          if (notebook.add(working.projectId, lesson, by, working.task.title).added) added++;
        } catch (error) {
          if (!(error instanceof NotebookError)) throw error;
        }
      }
      return added;
    } catch (error) {
      logger.warn("memory lessons skipped", { error: String(error) });
      return 0;
    }
  }
}
