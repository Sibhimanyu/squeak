// A Duck's cloud documents as the browser draws them: view mappers over the shared readers and writer in
// src/shared/pond-documents.ts (the thread `threads`, its batches of events `tevents`, `{events: [...]}` under the id
// `<thread>-<first seq>`, and the signed commands `tcmds` a person sends the Owner's Mac). This file owns the web's own
// output types (`Duck`, `DuckEvent`) and how they are derived; it must not re-implement a document reader. The web draws the
// plain events (user, agent, tool, question, resolved, changed, approval, state); `thinking` and the host's richer
// `timeline` events are read by the shared reader and dropped here on purpose (the Mac draws those), but the waiting
// messages (`prompt.queued`, `prompt.dequeued`, a turn's `queuedId`) are kept (21.12b).

import {
  commandDoc as sharedCommandDoc,
  readThread,
  readThreadEvent,
  readThreadStatus,
  type CommandDoc,
  type ThreadAuthorKind,
} from "../../../src/shared/pond-documents.js";
import { type AskFormat, type AskUrgency, type ThreadState } from "../../../src/shared/pond-wire.js";

/** A fresh idempotency key for a new document (`IDEMPOTENCY_KEY` in src/shared/pond-wire.ts: 8-80 of `[A-Za-z0-9_.:-]`). */
export const newKey = (): string => crypto.randomUUID();

const rec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

export type DuckState = ThreadState;

export type NeedsYouReason = "approval" | "question" | "plan";
const REASONS: readonly string[] = ["approval", "question", "plan"];

export interface Duck {
  id: string;
  title: string;
  /** The starter's member id and first name. */
  starter: string;
  starterName: string;
  agent: string;
  /** The Duck's own name (08.4b); absent on an older Mac's document, which the web draws by `title`. */
  duckName?: string;
  /** False when the Owner's Mac says the Duck is Closed; absent (an older Mac) reads as Open. */
  open?: boolean;
  state: DuckState;
  private: boolean;
  waitingFor: "approval" | "question" | null;
  /** The Owner's Mac sealed a `status` into this document (01.9a); an older Mac's document has none. */
  sealed: boolean;
  /** `status.needsYou.reason`; an unknown reason (a newer Mac) reads as `question`, like the Mac's ChatStatus decoder. */
  needsYou: NeedsYouReason | null;
  /** `status.needsYou.urgency` (13.7c): how soon the Owner is needed; absent reads as `now`. Typed asks reach the web only as this. */
  urgency?: AskUrgency;
  /** The request id a Member's browser made this Duck under (a Duck the Owner's Mac started for them). */
  requestId: string | null;
  updatedAt: number;
}

/**
 * A `threads` document as a Duck. The web accepts a thread the shared `readThread` would refuse (no `nest`, `model`, `mode`
 * or a boolean `private`; a `requester` with no member id, an empty id refused), so those fields are filled with neutral
 * values before the shared reader runs and the web keeps reading exactly what it did. `status` is not a `PondThread` field
 * (the shared reader skips it), so the sealed `needsYou` is read from the document here.
 */
export function readDuck(value: unknown): Duck | null {
  if (!rec(value) || !value["id"]) return null;
  const requester = value["requester"];
  const t = readThread({
    ...value,
    nest: "",
    model: "",
    mode: "shared",
    private: value["private"] === true,
    requester:
      rec(requester) && str(requester["requestId"], 80)
        ? { memberId: "", requestId: requester["requestId"] }
        : undefined,
  });
  if (!t) return null;
  const status = value["status"];
  const reason = rec(status) && rec(status["needsYou"]) ? status["needsYou"]["reason"] : null;
  const urgency = readThreadStatus(status)?.needsYou.urgency;
  return {
    id: t.id,
    title: t.title,
    starter: t.starter,
    starterName: t.starterName,
    agent: t.agent,
    ...(t.duckName ? { duckName: t.duckName } : {}),
    ...(t.open !== undefined ? { open: t.open } : {}),
    state: t.state,
    private: t.private,
    waitingFor: t.waitingFor ?? null,
    sealed: rec(status),
    needsYou:
      !rec(status) || !rec(status["needsYou"])
        ? null
        : REASONS.includes(String(reason))
          ? (reason as NeedsYouReason)
          : "question",
    ...(urgency ? { urgency } : {}),
    requestId: t.requester?.requestId ?? null,
    updatedAt: t.updatedAt,
  };
}

/**
 * One event as a `DuckEvent`: the shared `readThreadEvent` reads it, then the mapping keeps the plain kinds (`byName` null
 * for none, `id` null for none) and drops `thinking` and `timeline`. The web accepts a `changed` event with no `paths`, so
 * `paths` and `diff` (never drawn) are replaced before the shared reader runs.
 */
export function readDuckEvent(v: unknown): DuckEvent | null {
  const ev = readThreadEvent(rec(v) && v["type"] === "changed" ? { ...v, paths: [], diff: undefined } : v);
  if (!ev) return null;
  const base = { seq: ev.seq, at: ev.at };
  switch (ev.type) {
    case "user":
      return {
        ...base,
        type: "user",
        by: ev.by,
        byName: ev.byName ?? null,
        text: ev.text,
        ...(ev.author?.kind ? { author: { name: ev.author.name, kind: ev.author.kind } } : {}),
      };
    case "agent":
      return { ...base, type: "agent", text: ev.text };
    case "tool":
      return { ...base, type: "tool", label: ev.label, id: ev.id ?? null, state: ev.state };
    case "question":
      return {
        ...base,
        type: "question",
        requestId: ev.requestId,
        text: ev.text,
        options: ev.options,
        ...(ev.format ? { format: ev.format } : {}),
        ...(ev.urgency ? { urgency: ev.urgency } : {}),
        ...(ev.recommended !== undefined ? { recommended: ev.recommended } : {}),
      };
    case "approval":
      return { ...base, type: "approval", requestId: ev.requestId, label: ev.label };
    case "resolved":
      return { ...base, type: "resolved", requestId: ev.requestId };
    case "changed":
      return { ...base, type: "changed", files: ev.files, added: ev.added, removed: ev.removed };
    case "state":
      return { ...base, type: "state", state: ev.state };
    case "timeline": {
      // 21.12b: of the host's richer events the web reads only the waiting messages (the Mac draws the rest).
      const tl = ev.ev;
      if (tl.type === "prompt.queued") {
        return {
          ...base,
          type: "queued",
          queuedId: tl.queuedId,
          text: tl.text,
          ...(tl.author ? { author: { id: tl.author.id, name: tl.author.name } } : {}),
        };
      }
      if (tl.type === "prompt.dequeued") return { ...base, type: "dequeued", queuedId: tl.queuedId };
      // A queued message that starts its turn leaves the queue the same way (a Send now on an idle chat has no `dequeued`).
      if (tl.type === "turn.started" && tl.queuedId) return { ...base, type: "dequeued", queuedId: tl.queuedId };
      return null;
    }
    case "thinking":
      return null;
  }
}

export type DuckEvent =
  | {
      seq: number;
      at: number;
      type: "user";
      by: string;
      byName: string | null;
      text: string;
      /** 21.9b: who wrote it; absent means no chip. */
      author?: { name: string; kind: ThreadAuthorKind };
    }
  | { seq: number; at: number; type: "agent"; text: string }
  | { seq: number; at: number; type: "tool"; label: string; id: string | null; state: "running" | "done" | "error" }
  | {
      seq: number;
      at: number;
      type: "question";
      requestId: string;
      text: string;
      options: string[];
      format?: AskFormat;
      urgency?: AskUrgency;
      recommended?: number;
    }
  | { seq: number; at: number; type: "approval"; requestId: string; label: string }
  | { seq: number; at: number; type: "resolved"; requestId: string }
  | { seq: number; at: number; type: "changed"; files: number; added: number; removed: number }
  | { seq: number; at: number; type: "state"; state: DuckState }
  /** 21.12b: a message waiting for the Duck (`prompt.queued`); `author` is who sent it (the Owner's own carry the Owner). */
  | { seq: number; at: number; type: "queued"; queuedId: string; text: string; author?: { id: string; name: string } }
  /** 21.12b: it left the queue (`prompt.dequeued`, or the turn made from it started). */
  | { seq: number; at: number; type: "dequeued"; queuedId: string };

/** A `tevents` document: `{events: [...]}`. Answers to commands (`{result}`, `{artifacts}`, `{chunk}`) have no `events` and read as none. */
export function readDuckEvents(value: unknown): DuckEvent[] {
  if (!rec(value) || !Array.isArray(value["events"])) return [];
  return value["events"].flatMap((e) => readDuckEvent(e) ?? []);
}

/** The thread a `tevents` document id belongs to: `<thread>-<first seq>`. */
export function threadOfEventDoc(docId: string): string | null {
  const m = /^(.+)-(\d+)$/.exec(docId);
  return m ? m[1]! : null;
}

// ---- Commands a person may send (the shared `COMMAND_KINDS`, of which the web sends these three) ----

export type CommandInput =
  | { kind: "message"; threadId: string; text: string }
  | { kind: "withdraw"; threadId: string; queuedId: string }
  | { kind: "edit-queued"; threadId: string; queuedId: string; text: string }
  | { kind: "steer-queued"; threadId: string; queuedId: string }
  | { kind: "answer"; threadId: string; requestId: string; answer: string }
  | { kind: "stop"; threadId: string };

export const COMMAND_LIFE_MS = 5 * 60_000;

/**
 * The `CommandDoc` the receiving Mac reads: it checks the signature, the role, the expiry and a fresh nonce. The shared
 * `commandDoc` writes it; its fields are put back in the order the web always wrote them (`key` before the body), so the
 * sealed bytes do not change.
 */
export function commandDoc(
  input: CommandInput,
  id: string,
  nonce: string,
  now: number,
  withKey: string = newKey(),
): Record<string, unknown> {
  const cmd: CommandDoc = {
    id,
    kind: input.kind,
    threadId: input.threadId,
    issuedAt: now,
    expiresAt: now + COMMAND_LIFE_MS,
    nonce,
    key: withKey,
  };
  if (input.kind === "message" || input.kind === "edit-queued") cmd.text = input.text;
  if (input.kind === "withdraw" || input.kind === "edit-queued" || input.kind === "steer-queued") {
    cmd.queuedId = input.queuedId;
  }
  if (input.kind === "answer") {
    cmd.requestId = input.requestId;
    cmd.answer = input.answer;
  }
  const { key, id: docId, kind, issuedAt, expiresAt, nonce: docNonce, ...body } = sharedCommandDoc(cmd);
  return { id: docId, kind, issuedAt, expiresAt, nonce: docNonce, key, ...body };
}
