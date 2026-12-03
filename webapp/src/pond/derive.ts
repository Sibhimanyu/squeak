// What the screens draw, worked out in the browser from a Pond's opened documents (the cloud cannot: it never reads content,
// ADR 0005). Pure: the same documents always give the same lines, so a re-read never moves anything.

import { canOf } from "./can.js";
import type { PondSummary } from "../../../src/shared/shapes.js";
import type { AskUrgency } from "../../../src/shared/pond-wire.js";
import type { AskableAction } from "../../../src/shared/pond-documents.js";
import { askLine } from "./asks.js";
import type { Duck, DuckEvent, NeedsYouReason } from "./duck-format.js";
import type { PondData } from "./feed.js";
import { taskWords } from "./room-copy.js";
import type { RoomPost, RoomTask } from "./room-format.js";

export const firstName = (name: string): string => name.trim().split(/\s+/)[0] || name;
const oneLine = (text: string, max = 120): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

// ---- Needs you: a question a Duck waits on, answered here ----

export interface NeedsYouItem {
  id: string;
  pondId: string;
  pondName: string;
  duckId: string;
  duckName: string;
  requestId: string;
  title: string;
  at: number;
  /** Why it waits: the Mac's sealed reason, or `question` from an older Mac's document; `access` is a Member's request. */
  reason: NeedsYouReason | "access";
  /** How soon (13.7c): `whenever` is quiet, a tag, and never counted. Absent on the wire reads as `now`. */
  urgency: AskUrgency;
  /** The Duck document id, or `access:<key>`: how the Owner's Mac names it in `needsYouOrder`. */
  orderKey: string;
  /** The open question's words, for drawing its answer buttons; absent for an approval, a plan or a typed ask (urgency only). */
  question?: { text: string; options: string[]; recommended?: number };
  /** An access request (the Owner's alone to answer): the request key and what was asked. Its `duckId` is empty. */
  access?: { key: string; memberName: string; action: AskableAction; text: string };
}

/** The question a Duck is waiting on now: the newest `question` event no later `resolved` event closed. */
export function openQuestion(events: readonly DuckEvent[]): Extract<DuckEvent, { type: "question" }> | null {
  const resolved = new Set(events.flatMap((e) => (e.type === "resolved" ? [e.requestId] : [])));
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "question" && !resolved.has(e.requestId)) return e;
  }
  return null;
}

// The Mac's words per reason (`WaitingKind.words`, macos/Sources/SqueakMacCore/Policy/ChatMarks.swift).
const REASON_WORDS: Record<NeedsYouReason, string> = {
  approval: "Waiting for your approval",
  question: "Waiting for your answer",
  plan: "Plan ready for your review",
};

/**
 * What waits on this person in a Pond. A Duck document the Owner's Mac sealed a `status` into says why (`status.needsYou`):
 * a question or plan when this person may answer, an approval only when they may approve (the Owner); a Viewer sees none.
 * A document without `status` (an older Mac) falls back to the waiting state and its open question.
 */
export function needsYouOf(
  pond: Pick<PondSummary, "pondId" | "name" | "role">,
  data: PondData,
  selfId: string,
): NeedsYouItem[] {
  const can = canOf(pond.role, selfId, data.policy);
  const out: NeedsYouItem[] = [];
  const add = (duck: Duck, reason: NeedsYouReason, q: ReturnType<typeof openQuestion>): void => {
    out.push({
      id: q ? `${pond.pondId}:${q.requestId}` : `${pond.pondId}:${duck.id}:${reason}`,
      pondId: pond.pondId,
      pondName: pond.name,
      duckId: duck.id,
      duckName: duck.title,
      requestId: q?.requestId ?? "",
      title: q ? oneLine(q.text, 160) : REASON_WORDS[reason],
      at: q?.at ?? duck.updatedAt,
      reason,
      urgency: q?.urgency ?? duck.urgency ?? "now",
      orderKey: duck.id,
      ...(q && reason === "question"
        ? {
            question: {
              text: q.text,
              options: q.options,
              ...(q.recommended !== undefined ? { recommended: q.recommended } : {}),
            },
          }
        : {}),
    });
  };
  for (const duck of data.ducks) {
    const q = openQuestion(data.events.get(duck.id) ?? []);
    if (duck.sealed) {
      const reason = duck.needsYou;
      if (!reason) continue;
      if ((reason === "approval" ? can.approveEdit : can.answerQuestion) !== true) continue;
      add(duck, reason, reason === "approval" ? null : q);
      continue;
    }
    if (can.answerQuestion !== true) continue;
    if (duck.state !== "waiting" || duck.waitingFor === "approval" || !q) continue;
    add(duck, "question", q);
  }
  // An access request waits on the Owner alone: the same item, shown with Allow once / Always allow / Decline.
  if (can.approveStart === true) {
    for (const a of data.asks) {
      if (a.state !== "open") continue;
      out.push({
        id: `${pond.pondId}:ask:${a.key}`,
        pondId: pond.pondId,
        pondName: pond.name,
        duckId: "",
        duckName: a.name,
        requestId: a.key,
        title: askLine(firstName(a.name), a.action),
        at: a.at,
        reason: "access",
        urgency: "now",
        orderKey: `access:${a.key}`,
        access: { key: a.key, memberName: a.name, action: a.action, text: a.text },
      });
    }
  }
  return orderNeedsYou(out, () => ownerOrder(data));
}

/** The Owner's Needs-you order, from the Owner's own signed member document; empty when none (an older Mac). */
export function ownerOrder(data: Pick<PondData, "members">): string[] {
  return data.members.find((m) => m.role === "owner")?.needsYouOrder ?? [];
}

const byRecency = (a: NeedsYouItem, b: NeedsYouItem): number => b.at - a.at || (a.id < b.id ? -1 : 1);

/**
 * Needs you in the daemon's order. Each Pond's items follow that Pond's `needsYouOrder` (the Owner's Mac ranks: `now` before
 * `whenever`, then newest); items it does not list come after the listed ones, newest first. Across Ponds nothing ranks
 * except that a `whenever` never sits above a `now`: each Pond's items are put back into the places that coarse order gave.
 */
export function orderNeedsYou(
  items: readonly NeedsYouItem[],
  orderOf: (pondId: string) => readonly string[],
): NeedsYouItem[] {
  const coarse = [...items].sort(
    (a, b) => Number(a.urgency === "whenever") - Number(b.urgency === "whenever") || byRecency(a, b),
  );
  const perPond = new Map<string, NeedsYouItem[]>();
  for (const i of items) perPond.set(i.pondId, [...(perPond.get(i.pondId) ?? []), i]);
  for (const [pondId, list] of perPond) {
    const order = orderOf(pondId);
    const rank = (i: NeedsYouItem): number => {
      const at = order.indexOf(i.orderKey);
      return at < 0 ? order.length : at;
    };
    // Unlisted items (an older Mac sends no order): a `whenever` still never sits above a `now`, then newest first.
    list.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (rank(a) === order.length ? Number(a.urgency === "whenever") - Number(b.urgency === "whenever") : 0) ||
        byRecency(a, b),
    );
  }
  const used = new Map<string, number>();
  return coarse.map((slot) => {
    const n = used.get(slot.pondId) ?? 0;
    used.set(slot.pondId, n + 1);
    return perPond.get(slot.pondId)![n]!;
  });
}

/** What badges and the Needs-you count show: `whenever` asks are listed but never counted. */
export const countedNeedsYou = (items: readonly NeedsYouItem[]): number =>
  items.filter((i) => i.urgency !== "whenever").length;

// ---- The Pond row ----

export interface PondDerived {
  /** The one line under the Pond's name. */
  line: string;
  working: boolean;
  needsYou: boolean;
  unread: boolean;
  /** Connecting: the Owner's Mac has not sealed the Pond key to this browser yet. */
  connecting: boolean;
}

export function lineOf(pond: PondSummary, data: PondData): string {
  const messages = data.posts.filter((p) => p.kind === "message");
  const last = messages[messages.length - 1];
  const working = data.ducks.filter((d) => d.state === "working").length;
  const base = last
    ? `${firstName(last.author.name)}: ${oneLine(last.text, 80)}`
    : working > 0
      ? `${working} working`
      : "Nothing running";
  return pond.shared ? base : `Not shared · ${base}`;
}

// ---- The Room ----

export type RoomItem =
  | { kind: "message"; id: string; mine: boolean; author: string; text: string; at: number; post: RoomPost }
  /** 16.5b: Squeak's one-line trace of a direct-chat turn, collapsed; `full` opens in place under Details. */
  | { kind: "trace"; id: string; duck: string; text: string; full: string; at: number }
  /** 16.5b: a Duck's message to another Duck: the summary, collapsed; `full` opens in place. */
  | { kind: "relay"; id: string; duck: string; to: string; text: string; full: string; at: number }
  | {
      kind: "state";
      id: string;
      duck: string;
      text: string;
      at: number;
      canvases: RoomPost["canvases"];
      more: string | null;
      card: RoomPost["card"];
      detail: string | null;
      post: RoomPost;
    };

/** The Room in reading order (oldest first, as chat does). A Duck's lines are one collapsed line each. */
export function roomItems(data: PondData, selfId: string, selfName: string): RoomItem[] {
  return data.posts.map((post): RoomItem => {
    if (post.kind === "message" && post.author.kind === "person") {
      const mine = post.author.id !== null ? post.author.id === selfId : post.author.name === selfName;
      return { kind: "message", id: post.id, mine, author: post.author.name, text: post.text, at: post.at, post };
    }
    if (post.onBehalf) {
      const full = post.fullBody ?? post.text;
      return { kind: "trace", id: post.id, duck: post.author.name, text: oneLine(post.text, 160), full, at: post.at };
    }
    if (post.toName && post.summary) {
      const full = post.fullBody ?? post.text;
      return {
        kind: "relay",
        id: post.id,
        duck: post.author.name,
        to: post.toName,
        text: oneLine(post.summary, 160),
        full,
        at: post.at,
      };
    }
    return {
      kind: "state",
      id: post.id,
      duck: post.author.name,
      text: oneLine(post.text, 160),
      at: post.at,
      canvases: post.canvases,
      more: post.detail ? oneLine(post.detail, 300) : null,
      card: post.card,
      detail: post.detail,
      post,
    };
  });
}

/** One Task in the Tasks list: its title, then its state in words (`taskWords`, sentence case, never the raw state). */
export const taskLine = (t: RoomTask): string =>
  `${t.title} · ${taskWords({ state: t.state, approver: t.approver ? firstName(t.approver) : null, stoppedBy: t.stoppedBy ? firstName(t.stoppedBy) : null, paused: t.paused, planReady: t.planState === "proposed" })}`;

// ---- A Duck's conversation ----

export type ConvItem =
  | {
      kind: "message";
      id: string;
      mine: boolean;
      author: string;
      /** 21.9b: the chip over the message; absent draws none. A person is the name alone, a Duck or Squeak adds a tag. */
      chip?: { name: string; tag: "Duck" | "Squeak" | null };
      text: string;
      at: number;
    }
  | { kind: "reply"; id: string; text: string; at: number }
  | { kind: "tools"; id: string; label: string; labels: string[] }
  | { kind: "changed"; id: string; text: string }
  | { kind: "approval"; id: string; label: string };

/** 21.12b: a message waiting for the Duck. `mine` is the sender's own (a Member changes only those; the Owner any). */
export interface QueuedItem {
  id: string;
  who: string;
  mine: boolean;
  text: string;
  at: number;
}

export interface Conversation {
  items: ConvItem[];
  /** Waiting messages, oldest first: the `prompt.queued` ones no `prompt.dequeued` (or turn made from it) has taken. */
  queue: QueuedItem[];
  /** The decision card, while a question is open. */
  question: { requestId: string; text: string; options: string[]; recommended?: number } | null;
  working: boolean;
}

const toolsLabel = (labels: string[]): string =>
  labels.length === 1
    ? labels[0]!
    : labels.every((l) => /^Read\b/i.test(l))
      ? `Read ${labels.length} files`
      : `Used ${labels.length} tools`;

/** The line is drawn as "Changed 4 files · Open on your Mac" (`OpenOnMac` adds the end): code is the Mac's. */
export const changedLine = (files: number): string => `Changed ${files} ${files === 1 ? "file" : "files"}`;

const chipOf = (a: { name: string; kind: string }): { name: string; tag: "Duck" | "Squeak" | null } => ({
  name: a.name,
  tag: a.kind === "duck" ? "Duck" : a.kind === "room" ? "Squeak" : null,
});

export function conversationOf(duck: Duck, events: readonly DuckEvent[], selfId: string): Conversation {
  const items: ConvItem[] = [];
  let group: { id: string; ids: Map<string, number>; labels: string[] } | null = null;
  const resolved = new Set(events.flatMap((e) => (e.type === "resolved" ? [e.requestId] : [])));
  const open = openQuestion(events);
  let state = duck.state;
  const waiting = new Map<string, QueuedItem>();
  const gone = new Set<string>();
  for (const e of events) {
    if (e.type === "queued") {
      if (!gone.has(e.queuedId) && !waiting.has(e.queuedId)) {
        waiting.set(e.queuedId, {
          id: e.queuedId,
          who: e.author ? firstName(e.author.name) : duck.starterName,
          mine: e.author?.id === selfId,
          text: e.text,
          at: e.at,
        });
      }
      continue;
    }
    if (e.type === "dequeued") {
      gone.add(e.queuedId);
      waiting.delete(e.queuedId);
      continue;
    }
    if (e.type === "tool") {
      if (!group) {
        group = { id: `t${e.seq}`, ids: new Map(), labels: [] };
        items.push({ kind: "tools", id: group.id, label: "", labels: group.labels });
      }
      // The same tool seen again (running, then done) is one line, not two.
      const at = e.id !== null ? group.ids.get(e.id) : undefined;
      if (at !== undefined) group.labels[at] = e.label;
      else {
        if (e.id !== null) group.ids.set(e.id, group.labels.length);
        group.labels.push(e.label);
      }
      continue;
    }
    group = null;
    if (e.type === "user") {
      items.push({
        kind: "message",
        id: `e${e.seq}`,
        mine: e.by === selfId,
        author: e.byName ?? duck.starterName,
        ...(e.author
          ? { chip: chipOf(e.author) }
          : e.byName
            ? { chip: chipOf({ name: e.byName, kind: "person" }) }
            : {}),
        text: e.text,
        at: e.at,
      });
    } else if (e.type === "agent") items.push({ kind: "reply", id: `e${e.seq}`, text: e.text, at: e.at });
    else if (e.type === "changed") items.push({ kind: "changed", id: `e${e.seq}`, text: changedLine(e.files) });
    else if (e.type === "approval" && !resolved.has(e.requestId)) {
      items.push({ kind: "approval", id: `e${e.seq}`, label: e.label });
    } else if (e.type === "state") state = e.state;
  }
  for (const item of items) if (item.kind === "tools") item.label = toolsLabel(item.labels);
  return {
    items,
    queue: [...waiting.values()],
    question: open
      ? {
          requestId: open.requestId,
          text: open.text,
          options: open.options,
          ...(open.recommended !== undefined ? { recommended: open.recommended } : {}),
        }
      : null,
    working: state === "working",
  };
}

/** Ducks working first, then the rest newest first (the brief's order for the Ducks tab). */
export function duckGroups(ducks: readonly Duck[]): { working: Duck[]; earlier: Duck[] } {
  return {
    working: ducks.filter((d) => d.state === "working"),
    earlier: ducks.filter((d) => d.state !== "working"),
  };
}

/** A decision card's option letter: A, B, C. */
export const letter = (index: number): string => String.fromCharCode(65 + (index % 26));
