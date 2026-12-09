// The Duck-thread feed's daemon side: what the Cliq mirror (src/mirror/duck-thread-mirror.ts) reads and writes. It reads the
// thread through `readDuckThread`, the route the Mac's panel uses, so a mirror never derives a second copy (ADR 0017), and it
// writes a person's words the way the panel's send does: a thread turn on the Duck's chat, never a Room post.
import { DT_ASK_PREFIX, type DuckThreadPort } from "../mirror/duck-thread-mirror.js";
import type { AskDecision, AskFacts, AsksPort } from "../mirror/ask-card.js";
import { readDuckThread, type DuckThreadViewDeps } from "./duck-thread-view.js";
import { HostError, type HostEvent, type SessionHost } from "./host.js";

export interface DuckThreadPortDeps extends DuckThreadViewDeps {
  host: SessionHost;
  /** A Closed Duck given a message gets its working copy back (the step the panel's send takes). */
  restoreWoken?(sessionId: string): Promise<void>;
}

/** Whether a host event can add to a Duck's thread: a turn started or ended, a steer, or an ask opened or answered. */
function touchesThread(e: HostEvent): boolean {
  if (e.type === "request" || e.type === "request-resolved") return true;
  if (e.type !== "timeline") return false;
  const ev = e.event;
  if (ev.type === "turn.ended") return true;
  if (ev.type === "turn.started") return ev.origin?.kind === "thread";
  return ev.type === "step.added" && ev.kind === "steer";
}

export function duckThreadPort(d: DuckThreadPortDeps): DuckThreadPort {
  const { store, host } = d;
  const sessionOf = (duckId: string): string | null => store.duckRow(duckId)?.currentSessionId ?? null;
  const pondOf = (sessionId: string): string | null => store.duckBySession(sessionId)?.projectId ?? null;

  /** The Duck's open ask the thread draws, as the ask-card family reads it. */
  const live = (taskId: string): (AskFacts & { sessionId: string }) | null => {
    if (!taskId.startsWith(DT_ASK_PREFIX)) return null;
    const sessionId = sessionOf(taskId.slice(DT_ASK_PREFIX.length));
    const pondId = sessionId ? pondOf(sessionId) : null;
    if (!sessionId || !pondId) return null;
    const open = readDuckThread(d, pondId, sessionId)?.items.find((i) => i.kind === "ask" && i.ask?.open)?.ask;
    if (!open) return null;
    return {
      sessionId,
      taskId,
      pondId,
      requestId: open.requestId,
      kind: open.kind === "question" ? "question" : "approval",
      text: open.question,
      options: open.options.map((o) => o.text),
    };
  };

  const asks: AsksPort = {
    live,
    resolved: () => null,
    pondOf: (taskId) => {
      const sessionId = taskId.startsWith(DT_ASK_PREFIX) ? sessionOf(taskId.slice(DT_ASK_PREFIX.length)) : null;
      return sessionId ? pondOf(sessionId) : null;
    },
    titleOf: () => null,
    async decide(taskId, requestId, how: AskDecision) {
      const ask = live(taskId);
      if (!ask || ask.requestId !== requestId) return { ok: false, reply: "That question was already answered." };
      try {
        if (how.kind === "allow" || how.kind === "deny") host.respond(requestId, { decision: how.kind });
        else {
          const answer = how.text ?? how.choice ?? "";
          host.respond(requestId, { decision: "allow", answers: { [ask.text]: answer } });
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, reply: error instanceof Error ? error.message : "That did not go through." };
      }
    },
  };

  return {
    watch(listener) {
      const on = (e: HostEvent): void => {
        if (touchesThread(e)) listener(e.sessionId);
      };
      host.on("event", on);
      return () => host.off("event", on);
    },
    pondOf,
    read(sessionId) {
      const pondId = pondOf(sessionId);
      const view = pondId ? readDuckThread(d, pondId, sessionId) : null;
      if (!pondId || !view) return null;
      return {
        pondId,
        sessionId,
        duckId: view.duckId,
        duckName: view.duckName,
        colourSeed: view.colourSeed,
        items: view.items,
        nonces: view.nonces,
        threadPostId: view.threadPostId,
      };
    },
    sessionOf,
    async send(sessionId, text, o) {
      if (d.restoreWoken) await d.restoreWoken(sessionId);
      const duckId = store.duckBySession(sessionId)?.id ?? sessionId;
      try {
        await host.send(sessionId, text, {
          origin: { kind: "thread", duckId },
          mode: "steer",
          clientNonce: o.clientNonce,
          ...(o.author ? { author: { id: o.author.id, name: o.author.name, kind: "person" as const } } : {}),
        });
      } catch (error) {
        if (error instanceof HostError && [400, 403, 404].includes(error.status)) return { refused: error.message };
        throw error;
      }
    },
    asks,
  };
}
