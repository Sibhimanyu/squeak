// A Duck's thread in Squeak and in Cliq are one conversation (ADR 0010, ADR 0017). The Mac's Duck-thread panel is
// `duckThread()` (src/native/duck-thread.ts): the Duck's chat timeline, with no log of its own and no Room post for what a
// person says in it. This is the mirror's second feed: it reads that same projection through `DuckThreadPort` (never
// derives it again) and puts its person and duck items into ONE Cliq thread per Duck and person, through the same outbox and
// lanes as every Room post (`RoomMirror.sink`).
//
//  - Root. The Room message the thread hangs from (the Room post its newest thread turn was opened on), when it is on the
//    platform; otherwise the Duck posts ONE root line, "Thread with You" (the Owner) or "Thread with <Name>" (a Member), as
//    itself. The choice is kept (`mirror_duck_thread`), and the root's own pair is in `mirror_thread` as for any thread.
//  - Senders. The Owner as themselves, a Member "<Name> · via Squeak", the Duck as the Duck.
//  - Dedupe. Each item is the mirror_message `dt:<item id>`; an item is never posted twice, across restarts.
//  - Inbound. A reply in that thread is the same thread turn (a Duck thread send, gated by the Pond's `message-duck`
//    policy), never a Room post.
//  - Left out: tool runs, items the Room already carries (a Room delivery, and the Duck's answer to it).
import { logger } from "../utils/logger.js";
import { decide } from "../shared/pond-policy.js";
import type { DuckThreadItem } from "../native/duck-thread.js";
import {
  askButtons,
  askPostId,
  askText,
  type AskDecision,
  type AskFacts,
  type AsksPort,
  type AskResolution,
} from "./ask-card.js";
import type { MirrorStore } from "./mirror-store.js";
import type { MirrorMessage, MirrorSender } from "./mirror-types.js";
import type { MirrorInboundResult, MirrorSink } from "./room-mirror.js";
import type { Tapper } from "./room-card-taps.js";

/** A mirrored Duck-thread entry is kept under this post id (`dt:<item id>`): not a Room post. */
export const DT_POST_PREFIX = "dt:";
/** The Duck's own root line, when no Room message is there to hang the thread from (`dt-root:<duck>:<person>`). */
export const DT_ROOT_PREFIX = "dt-root:";
/** A Cliq message a person sent into a Duck thread: kept so a redelivery is known, and its Duck-thread item is mapped to it. */
export const DT_INBOUND_PREFIX = "dt-in:";
/** The send's nonce for a Cliq message (`cliq:<message id>`): the thread's item carries it back. */
export const DT_NONCE_PREFIX = "cliq:";
/** The pseudo Task id a Duck-thread ask card is kept under (`dt_<duck id>`): the ask-card family keys on a Task id. */
export const DT_ASK_PREFIX = "dt_";

/** The Duck's thread as the Mac draws it, plus where it belongs. `read` is `readDuckThread`; nothing here derives it. */
export interface DuckThreadSnapshot {
  pondId: string;
  sessionId: string;
  duckId: string;
  duckName: string;
  colourSeed: string | null;
  items: readonly DuckThreadItem[];
  /** The nonce a person's item was sent with, by item id (the Cliq message id, for a message typed in Cliq). */
  nonces: ReadonlyMap<string, string>;
  /** The Room post the thread hangs from, when it has one. */
  threadPostId: string | null;
}

export interface DuckThreadPort {
  /** Called when a Duck's thread may have grown or an ask in it ended. Returns the unsubscribe. */
  watch(listener: (sessionId: string) => void): () => void;
  /** The Pond a Duck's chat is in, or null (cheap: asked on every event). */
  pondOf(sessionId: string): string | null;
  read(sessionId: string): DuckThreadSnapshot | null;
  /** The Duck's current chat, or null when the Duck is gone. */
  sessionOf(duckId: string): string | null;
  /** The person's words as a thread turn on the Duck's chat (origin `thread`, never a Room post). */
  send(
    sessionId: string,
    text: string,
    o: { author?: { id: string; name: string }; clientNonce: string },
  ): Promise<void | { refused: string }>;
  /** Answers on a Duck-thread ask card (the Task id is `dt_<duck id>`). Absent: the card has no taps. */
  asks?: AsksPort;
}

/** Routes an ask card's Task id to the Duck-thread asks (`dt_...`) or the Tasks'. */
export function mergeAsks(tasks: AsksPort | undefined, thread: AsksPort | undefined): AsksPort | undefined {
  if (!thread) return tasks;
  const pick = (id: string): AsksPort | undefined => (id.startsWith(DT_ASK_PREFIX) ? thread : tasks);
  const none = (): never => {
    throw new Error("no asks");
  };
  return {
    live: (id) => pick(id)?.live(id) ?? null,
    resolved: (id, rid): AskResolution | null => pick(id)?.resolved(id, rid) ?? null,
    pondOf: (id) => pick(id)?.pondOf(id) ?? null,
    titleOf: (id) => pick(id)?.titleOf(id) ?? null,
    decide: (id, rid, how: AskDecision, who: Tapper) => (pick(id) ?? { decide: none }).decide(id, rid, how, who),
  };
}

export interface DuckThreadMirrorOptions {
  sink: MirrorSink;
  store: MirrorStore;
  port: DuckThreadPort;
}

/** What a person in a Duck's Cliq thread said. */
export interface DuckThreadInbound {
  platform: string;
  pondId: string;
  /** The thread's root (a Room post id or the Duck's `dt-root:` line), as `mirror_thread` has it. */
  rootPostId: string;
  /** A quoted entry can name the Duck even when the quote was posted in the channel. */
  quotedDuckId?: string;
  externalMessageId: string;
  externalUser: { orgId: string; userId: string; name: string; accountId?: string };
  text: string;
}

const squashKey = (name: string): string => `m:${name.trim().toLowerCase()}`;
const OWNER = "owner";

export class DuckThreadMirror {
  /** Posts queued this run, so a second sync before the first reaches the platform does not queue them again. */
  private readonly queued = new Set<string>();
  private syncCount: { entries: number; cards: number } | null = null;

  constructor(private readonly o: DuckThreadMirrorOptions) {}

  start(): () => void {
    const unwatch = this.o.port.watch((sessionId) => {
      try {
        this.sync(sessionId);
      } catch (error) {
        logger.warn("duck thread mirror failed", { error: String(error) });
      }
    });
    return unwatch;
  }

  /** Puts what the Duck's thread has and the platform does not into the platform's thread, in order. */
  sync(sessionId: string, opts?: { platform?: string; minSince?: number }): { entries: number; cards: number } {
    const count = { entries: 0, cards: 0 };
    const pondId = this.o.port.pondOf(sessionId);
    if (!pondId) return count;
    const bindings = this.o.sink.bindings(pondId).filter((b) => !opts?.platform || b.platform === opts.platform);
    if (bindings.length === 0) return count;
    const snap = this.o.port.read(sessionId);
    if (!snap) return count;
    const prev = this.syncCount;
    this.syncCount = count;
    try {
      for (const b of bindings) {
        const adapter = this.o.sink.adapter(b.platform);
        if (!adapter || adapter.capabilities.threads !== true || !this.o.sink.threadsOn(b.pondId, b.platform)) continue;
        // What was said before the Pond was linked was never meant for the platform.
        const at = this.o.store.boundAt(b.platform).get(b.pondId);
        const bound = at ? Date.parse(`${at.replace(" ", "T")}Z`) : 0;
        const since = Number.isFinite(bound) ? bound : 0;
        const minSince = opts?.minSince !== undefined ? Math.max(since, opts.minSince) : since;
        this.syncBinding(b.platform, b.pondId, snap, minSince);
      }
    } finally {
      this.syncCount = prev;
    }
    return count;
  }

  private syncBinding(platform: string, pondId: string, snap: DuckThreadSnapshot, since: number): void {
    const adapter = this.o.sink.adapter(platform)!;
    const store = this.o.store;
    // Whose conversation a Duck item is: the last person who spoke (the Owner before anyone has).
    let who: { key: string; name: string } = { key: OWNER, name: "" };
    // The Duck's answer to something said in the Room is in the Room already.
    let afterRoom = false;
    for (const item of snap.items) {
      if (item.kind === "room") {
        afterRoom = true;
        continue;
      }
      if (item.kind === "tools") continue;
      if (item.kind === "person") {
        who = item.author.me
          ? { key: OWNER, name: item.author.name }
          : { key: squashKey(item.author.name), name: item.author.name };
        afterRoom = false;
      } else if (item.kind === "duck" && afterRoom) continue;
      if (Date.parse(item.at) < since) continue;
      const text = item.text?.trim() ?? "";
      if (!text && item.kind !== "ask") continue;
      if (item.kind === "ask") {
        this.askCard(platform, pondId, snap, item, who);
        continue;
      }
      const postId = `${DT_POST_PREFIX}${item.id}`;
      const key = `${platform}\u0000${pondId}\u0000${postId}`;
      if (store.kindOf(platform, pondId, postId) !== null || store.outboxPending(platform, pondId, postId)) continue;
      if (this.queued.has(key)) continue;
      // A message a person typed in this Cliq thread: it IS the thread's item. Mapped, never posted back.
      const nonce = item.kind === "person" ? snap.nonces.get(item.id) : undefined;
      if (nonce?.startsWith(DT_NONCE_PREFIX)) {
        store.setMessage(platform, pondId, postId, nonce.slice(DT_NONCE_PREFIX.length), "line");
        continue;
      }
      const quote = item.quote?.postId;
      const root = this.rootFor(platform, pondId, snap, who);
      let sender: MirrorSender;
      if (item.kind === "duck") sender = this.o.sink.duckSender(snap.duckName, snap.colourSeed);
      else if (item.author.me) sender = { kind: "person", name: item.author.name, self: true };
      else sender = { kind: "person", name: `${item.author.name} · via Squeak` };
      const msg: MirrorMessage = {
        pondId,
        postId,
        text: adapter.capabilities.customSender ? text : `**${sender.name}:** ${text}`,
        sender,
        threadUnder: root,
        ...(quote ? { quoteUnder: quote } : {}),
      };
      this.remember(key);
      if (this.syncCount) this.syncCount.entries += 1;
      this.o.sink.enqueue(adapter, { kind: "post", as: "line", postId, msg });
    }
  }

  /** The thread's root for this Duck and person, made once: the Room message it hangs from, else the Duck's own line. */
  private rootFor(
    platform: string,
    pondId: string,
    snap: DuckThreadSnapshot,
    who: { key: string; name: string },
  ): string {
    const store = this.o.store;
    const have = store.duckThreadRoot(platform, pondId, snap.duckId, who.key);
    if (have) return have;
    const post = snap.threadPostId;
    const onPlatform = (id: string): boolean =>
      store.externalIdOf(platform, pondId, id) !== null || store.outboxPending(platform, pondId, id);
    if (who.key === OWNER && post && onPlatform(post)) {
      store.setDuckThread(platform, pondId, snap.duckId, who.key, post);
      return post;
    }
    const rootId = `${DT_ROOT_PREFIX}${snap.duckId}:${who.key}`;
    store.setDuckThread(platform, pondId, snap.duckId, who.key, rootId);
    const adapter = this.o.sink.adapter(platform)!;
    const sender = this.o.sink.duckSender(snap.duckName, snap.colourSeed);
    const line = who.key === OWNER ? "Thread with You" : `Thread with ${who.name}`;
    const msg: MirrorMessage = {
      pondId,
      postId: rootId,
      text: adapter.capabilities.customSender ? line : `**${sender.name}:** ${line}`,
      sender,
    };
    this.remember(`${platform}\u0000${pondId}\u0000${rootId}`);
    if (this.syncCount) this.syncCount.entries += 1;
    this.o.sink.enqueue(adapter, { kind: "post", as: "line", postId: rootId, msg });
    return rootId;
  }

  /** An ask in the thread is ONE Squeak card (buttons while it is open; edited to its ending when it is not). */
  private askCard(
    platform: string,
    pondId: string,
    snap: DuckThreadSnapshot,
    item: DuckThreadItem,
    who: { key: string; name: string },
  ): void {
    const ask = item.ask;
    if (!ask || this.o.sink.taskOwnsAsk?.(pondId, ask.requestId)) return;
    const store = this.o.store;
    const adapter = this.o.sink.adapter(platform)!;
    const pseudo = `${DT_ASK_PREFIX}${snap.duckId}`;
    const letter = ask.kind === "question" ? "q" : "p";
    const state = `ask:${letter}:${ask.requestId}`;
    const post = askPostId(pseudo, ask.requestId);
    const sender: MirrorSender = { kind: "room", name: "Squeak" };
    if (ask.open) {
      if (!store.markTaskState(platform, pondId, pseudo, state)) return;
      const facts: AskFacts = {
        taskId: pseudo,
        pondId,
        requestId: ask.requestId,
        kind: ask.kind === "question" ? "question" : "approval",
        text: ask.question,
        options: ask.options.map((o) => o.text),
      };
      const msg: MirrorMessage = {
        pondId,
        postId: post,
        text: askText(facts),
        sender,
        buttons: askButtons(facts),
        threadUnder: this.rootFor(platform, pondId, snap, who),
      };
      if (this.syncCount) this.syncCount.cards += 1;
      this.o.sink.enqueue(adapter, { kind: "post", as: "card", postId: post, msg });
      return;
    }
    if (!store.taskStates(platform, pondId, pseudo).includes(state)) return;
    if (!store.markTaskState(platform, pondId, pseudo, `askend:${ask.requestId}`)) return;
    const text = ask.answer ? (ask.kind === "question" ? `Answered: ${ask.answer}` : ask.answer) : "Answered";
    if (this.syncCount) this.syncCount.cards += 1;
    this.o.sink.enqueue(adapter, {
      kind: "edit",
      as: "card",
      postId: post,
      msg: { pondId, postId: post, text, sender, buttons: [] },
    });
  }

  private remember(key: string): void {
    this.queued.add(key);
    if (this.queued.size > 2000) this.queued.delete(this.queued.values().next().value as string);
  }

  /** The Duck thread a platform thread root is the conversation of, or null (an ordinary Room thread). */
  isDuckThread(platform: string, pondId: string, rootPostId: string): boolean {
    return this.o.store.duckThreadOfRoot(platform, pondId, rootPostId) !== null;
  }

  /**
   * A person wrote in a Duck's thread on the platform: the same thread turn the Mac's panel sends, delivered to the Duck,
   * never a Room post. The Pond policy's `message-duck` decides (a refusal is a dead letter with its words). Null: the root is
   * not a Duck thread, and the caller treats the message as an ordinary Room thread reply.
   */
  private readonly inboundSends = new Map<string, Promise<MirrorInboundResult>>();

  async inbound(m: DuckThreadInbound): Promise<MirrorInboundResult | null> {
    const { store, sink, port } = this.o;
    const duckId = m.quotedDuckId ?? store.duckThreadOfRoot(m.platform, m.pondId, m.rootPostId)?.duckId;
    if (!duckId) return null;
    if (!store.getBinding(m.pondId, m.platform)?.enabled)
      return { ok: false, reason: "not-bound", message: "This Pond is not mirrored here." };
    const accountId =
      sink.accounts.accountOf(m.platform, m.externalUser.orgId, m.externalUser.userId) ?? m.externalUser.accountId;
    if (!accountId) return { ok: false, reason: "not-linked", message: "Connect Squeak first." };
    const member = sink.members.memberOf(m.pondId, accountId);
    if (!member) return { ok: false, reason: "not-member", message: "Only members of this Pond can post here." };
    const verdict = decide(
      { kind: "human", memberId: member.memberId, role: member.role },
      "message-duck",
      { thread: { starter: OWNER, private: false } },
      sink.members.policyOf(m.pondId),
    );
    if (!verdict.ok) return { ok: false, reason: "refused", message: verdict.reason };
    const sessionId = port.sessionOf(duckId);
    if (!sessionId || port.pondOf(sessionId) !== m.pondId)
      return { ok: false, reason: "rejected", message: "That Duck is no longer in this Pond." };
    const postId = `${DT_INBOUND_PREFIX}${m.externalMessageId}`;
    if (store.postIdOf(m.platform, m.pondId, m.externalMessageId)) return { ok: true, postId, duplicate: true };
    const key = JSON.stringify([m.platform, m.pondId, m.externalMessageId]);
    const pending = this.inboundSends.get(key);
    if (pending) {
      const result = await pending;
      return result.ok ? { ...result, duplicate: true } : result;
    }
    const author = member.role === "owner" ? undefined : { id: member.memberId, name: m.externalUser.name };
    const send = async (): Promise<MirrorInboundResult> => {
      const result = await port.send(sessionId, m.text, {
        ...(author ? { author } : {}),
        clientNonce: `${DT_NONCE_PREFIX}${m.externalMessageId}`,
      });
      if (result) return { ok: false, reason: "refused", message: result.refused };
      // A synchronous timeline notification may already have mapped the real thread entry.
      if (!store.postIdOf(m.platform, m.pondId, m.externalMessageId))
        store.setMessage(m.platform, m.pondId, postId, m.externalMessageId, "line");
      return { ok: true, postId, duplicate: false };
    };
    const delivery = send();
    this.inboundSends.set(key, delivery);
    try {
      return await delivery;
    } finally {
      this.inboundSends.delete(key);
    }
  }
}
