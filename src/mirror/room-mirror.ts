import { decide, type PondPolicy } from "../shared/pond-policy.js";
import type { Role } from "../shared/pond-wire.js";
import { logger } from "../utils/logger.js";
import { mentions, type NewRoomPost } from "../native/room.js";
import { isPondLine } from "../native/room.js";
import { readerRows, type FeedRuleDeps } from "../native/room-view.js";
import type { RoomPostRow } from "../native/store.js";
import type { WorkCard } from "../native/room-work-card.js";
import type { WorkReader } from "../native/work-state/index.js";
import { taskCardText } from "./task-card-text.js";
import { MirrorStore, type MirrorKind } from "./mirror-store.js";
import type { MirrorAdapter, MirrorMessage, MirrorSender, MirrorThreadRef } from "./mirror-types.js";

/**
 * Every post the mirror writes into the Room from outside has an id that starts with this. It is the echo marker: the
 * outbound side never sends such a post back out, whatever the platform does with its own messages.
 */
export const MIRROR_ID_PREFIX = "mx:";

/** The Room as the mirror sees it: its two events, writing a post, and a post's sender name. `Room` fits. */
export interface MirrorRoomPort {
  on(event: "post" | "post-updated", listener: (row: RoomPostRow) => void): unknown;
  off(event: "post" | "post-updated", listener: (row: RoomPostRow) => void): unknown;
  post(input: NewRoomPost): RoomPostRow;
  /** The author changes their own post's text / deletes it (a tombstone). Refused unless `actor` wrote it. */
  editPost(postId: string, actor: { kind: "person" | "agent"; id: string }, newText: unknown): RoomPostRow;
  deletePost(postId: string, actor: { kind: "person" | "agent"; id: string }): RoomPostRow;
  /** How a reply to a post is posted: a thread reply, or the comment path for a card. */
  replyRef(projectId: string, id: string): { replyTo: string } | { threadOf: string };
  senderName(row: RoomPostRow): string;
}

/** Who a Pond's Members are, and what the Owner allowed them: the Owner's Mac answers both. */
export interface MirrorMembersPort {
  /** The Member this Squeak account is in the Pond (by account id, never email), or null: not a current Member. */
  memberOf(pondId: string, accountId: string): { memberId: string; role: Role } | null;
  policyOf(pondId: string): PondPolicy;
}

export interface MirrorAccountsPort {
  accountOf(platform: string, orgId: string, userId: string): string | null;
}

/** The name an updatable card is posted under, since an edit cannot keep a custom sender. */
export const CARD_SENDER_NAME = "Squeak";

/** A post the Room updates in place (a milestone card). Everything else is a chat line: sent once, never edited. */
export function isUpdatableCard(row: RoomPostRow): boolean {
  return row.card !== null;
}

/** The post id a Task's mirrored card is kept under: not a Room post, so it never collides with one. */
export const TASK_CARD_ID_PREFIX = "task:";

/**
 * Where a Task's card comes from: WorkState's change feed says a Task moved, and the same projection the Room card is
 * built from (`WorkCards.project`) gives its content. The mirror reads no Room post to learn a Task's state.
 */
export interface MirrorTaskCardsPort {
  watch: WorkReader["watch"];
  /** The Task's card now, or null/undefined when it has none (a thread turn, a proposed or sub-Task). */
  card(taskId: string): WorkCard | null | undefined;
}

export interface RoomMirrorOptions {
  /** Absent: Task cards are not mirrored (the Room's chat lines still are). */
  taskCards?: MirrorTaskCardsPort;
  room: MirrorRoomPort;
  /** The feed rule's inputs: the same rule a person's Room page reads through (`readerRows`). */
  feed: FeedRuleDeps;
  store: MirrorStore;
  adapters: MirrorAdapter[];
  members: MirrorMembersPort;
  /** Resolves an outside user (never by email) to the Squeak account they linked, or null: not linked. */
  accounts: MirrorAccountsPort;
  postById(id: string): RoomPostRow | null;
  /** A Duck's picture, a public https URL. Absent: none. */
  avatarUrl?(pondId: string, row: RoomPostRow): string | undefined;
  /** A linked person's Squeak photo, only when it is a public https URL. Absent: none. */
  personAvatarUrl?(pondId: string, row: RoomPostRow): string | undefined;
  /** Waits between retries; tests pass an instant one. */
  sleep?(ms: number): Promise<void>;
}

export interface MirrorInbound {
  platform: string;
  pondId: string;
  externalMessageId: string;
  /**
   * The outside user: Cliq zuid and org id. The mirror resolves the Squeak account through `accounts`, unless the caller
   * already did (`accountId`: the link the relay holds for this user, found by the trusted caller, never by the user).
   */
  externalUser: { orgId: string; userId: string; name: string; accountId?: string };
  text: string;
  replyToExternalId?: string;
  /** The Room post whose thread this message is in (the platform's thread was matched to it). Absent: a main-Room post. */
  threadRootPostId?: string;
}

export type MirrorInboundResult =
  | { ok: true; postId: string; duplicate: boolean }
  | { ok: false; reason: "not-bound" | "not-linked" | "not-member" | "refused" | "rejected"; message: string };

type Op = { kind: "post" | "edit"; as: MirrorKind; postId: string; msg: MirrorMessage };
interface Lane {
  pending: Op[];
  running: Promise<void> | null;
}

const ATTEMPTS = 3;
const SENT_TEXT_KEEP = 500;

const instant = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Mirrors a Pond's Room into an outside chat, both ways. It knows no platform: an adapter sends and edits, and the
 * caller hands inbound messages to `receive`. The Room stays the record; this only follows it. Not started by default.
 */
export class RoomMirror {
  private readonly lanes = new Map<string, Lane>();
  /** The text last sent per binding and post, so a reaction's no-change update does not edit. */
  private readonly sentText = new Map<string, string>();
  /** Task cards whose first post is queued or in flight, per binding and post: a change meanwhile is an edit, not a new post. */
  private readonly opening = new Set<string>();
  private readonly byPlatform: Map<string, MirrorAdapter>;

  constructor(private readonly o: RoomMirrorOptions) {
    this.byPlatform = new Map(o.adapters.map((a) => [a.platform, a]));
  }

  /** Starts following the Room. Returns the unsubscribe. */
  start(): () => void {
    const onPost = (row: RoomPostRow): void => this.safely(() => this.outbound(row, false));
    const onUpdated = (row: RoomPostRow): void => this.safely(() => this.outbound(row, true));
    this.o.room.on("post", onPost);
    this.o.room.on("post-updated", onUpdated);
    const unwatch = this.o.taskCards?.watch((c) => {
      if (c.kind === "task") this.safely(() => this.taskCard(c.pond, c.id));
    });
    return () => {
      this.o.room.off("post", onPost);
      this.o.room.off("post-updated", onUpdated);
      unwatch?.();
    };
  }

  /** Resolves when every queued send has finished (tests, and a clean shutdown). */
  async idle(): Promise<void> {
    while (true) {
      const running = [...this.lanes.values()].map((l) => l.running).filter((p): p is Promise<void> => p !== null);
      if (running.length === 0) return;
      await Promise.all(running);
    }
  }

  // ---- outbound -------------------------------------------------------------------------------------------------

  /** Whether a person would read this post in the Room: the feed rule, at the room level, not deleted, not ours. */
  private mirrorable(row: RoomPostRow): boolean {
    if (row.id.startsWith(MIRROR_ID_PREFIX)) return false;
    if (row.level !== "room" || row.deletedAt !== null) return false;
    return readerRows(this.o.feed, [row]).length === 1;
  }

  private senderOf(row: RoomPostRow): MirrorSender {
    const name = this.o.room.senderName(row);
    if (row.authorKind === "agent") {
      const avatarUrl = this.o.avatarUrl?.(row.projectId, row);
      return { kind: "duck", name, ...(avatarUrl ? { avatarUrl } : {}) };
    }
    if (row.authorKind === "person") {
      // The Owner speaks as themselves; anyone else is spoken for by the bot, named as who they are and how.
      if ((row.authorId ?? "owner") === "owner") return { kind: "person", name, self: true };
      const avatarUrl = this.o.personAvatarUrl?.(row.projectId, row);
      return { kind: "person", name: `${name} \u00b7 via Squeak`, ...(avatarUrl ? { avatarUrl } : {}) };
    }
    return { kind: "room", name: isPondLine(row) ? "Squeak" : name };
  }

  private outbound(row: RoomPostRow, updated: boolean): void {
    const bindings = this.o.store.enabledBindings(row.projectId);
    if (bindings.length === 0 || !this.mirrorable(row)) return;
    // The kind is decided once, at the first send: a Duck line that gains a card later (a summary) stays a line.
    const stored = (platform: string) => this.o.store.kindOf(platform, row.projectId, row.id);
    const who = this.senderOf(row);
    for (const b of bindings) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter) continue;
      const lane = `${b.platform}\u0000${b.pondId}`;
      const sent = stored(b.platform);
      // A line is sent once: an edit would drop its custom sender. Its update is ignored, and so is a replayed post.
      if (sent === "line" || (sent && !updated)) continue;
      const as: MirrorKind = sent ?? (isUpdatableCard(row) ? "card" : "line");
      const card = as === "card";
      let sender = who;
      let text = row.text;
      if (card) {
        // A card goes out as the platform's own identity (an edit cannot keep another), so the Duck's name leads the text.
        sender = { kind: "room", name: CARD_SENDER_NAME };
        text = who.kind === "room" ? row.text : `**${who.name}**\n${row.text}`;
      } else if (!adapter.capabilities.customSender && who.kind !== "room") {
        text = `**${who.name}:** ${row.text}`;
      }
      const thread = this.threadRefOf(b.platform, b.pondId, row);
      const msg: MirrorMessage = { pondId: row.projectId, postId: row.id, text, sender, ...(thread ? { thread } : {}) };
      const known = this.o.store.externalIdOf(b.platform, b.pondId, row.id);
      // No mapping yet (even for an update): this is the first send.
      if (!sent) {
        this.enqueue(lane, adapter, b.target, { kind: "post", as, postId: row.id, msg });
        continue;
      }
      if (this.sentText.get(`${lane}\u0000${row.id}`) === text) continue;
      // Editable with a known id: edit. Otherwise the new state is a new line.
      const kind = adapter.capabilities.edit && known ? "edit" : "post";
      this.enqueue(lane, adapter, b.target, { kind, as, postId: row.id, msg });
    }
  }

  /**
   * The outside thread a reply belongs to: the root's outside message (and the thread's chat once known). Null for a
   * post that is not a reply, or whose root never reached the platform (it then goes to the channel as a plain line).
   */
  private threadRefOf(platform: string, pondId: string, row: RoomPostRow): MirrorThreadRef | null {
    if (!row.threadOf) return null;
    const known = this.o.store.threadByRoot(platform, pondId, row.threadOf);
    const rootExternal = known?.externalRootId ?? this.o.store.externalIdOf(platform, pondId, row.threadOf);
    if (!rootExternal) return null;
    return { rootExternalId: rootExternal, chatId: known?.threadChatId ?? null };
  }

  /**
   * A Task moved: its one card goes out the first time, then is edited in place as the Task changes. The card is the
   * projection's, so a Task with none (a thread turn) mirrors nothing, and no Room post stands in for it.
   */
  private taskCard(pondId: string, taskId: string): void {
    const bindings = this.o.store.enabledBindings(pondId);
    if (bindings.length === 0) return;
    const card = this.o.taskCards?.card(taskId);
    if (!card) return;
    const postId = `${TASK_CARD_ID_PREFIX}${taskId}`;
    // An edit cannot keep a custom sender: the card goes out as Squeak, the Duck named in its text.
    const msg: MirrorMessage = {
      pondId,
      postId,
      text: taskCardText(card),
      sender: { kind: "room", name: CARD_SENDER_NAME },
    };
    for (const b of bindings) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter) continue;
      const lane = `${b.platform}\u0000${b.pondId}`;
      const sent = this.o.store.kindOf(b.platform, pondId, postId);
      const key = `${lane}\u0000${postId}`;
      if (!sent && !this.opening.has(key)) {
        this.opening.add(key);
        this.enqueue(lane, adapter, b.target, { kind: "post", as: "card", postId, msg });
        continue;
      }
      // The first send may still be in flight (a Task moves faster than a chat platform answers): this is an edit queued
      // behind it, found by id when it runs, never a second post.
      if (sent) this.opening.delete(key);
      else {
        this.enqueue(lane, adapter, b.target, { kind: "edit", as: "card", postId, msg });
        continue;
      }
      if (this.sentText.get(`${lane}\u0000${postId}`) === msg.text) continue;
      const known = this.o.store.externalIdOf(b.platform, b.pondId, postId);
      const kind = adapter.capabilities.edit && known ? "edit" : "post";
      this.enqueue(lane, adapter, b.target, { kind, as: "card", postId, msg });
    }
  }

  /** Adds to the binding's lane. A waiting op for the same post takes the newer text instead of queueing again. */
  private enqueue(key: string, adapter: MirrorAdapter, target: string, op: Op): void {
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { pending: [], running: null };
      this.lanes.set(key, lane);
    }
    const waiting = lane.pending.find((p) => p.postId === op.postId);
    if (waiting) {
      // One op per post waits: it keeps its kind and takes the newest text.
      waiting.msg = op.msg;
      return;
    }
    lane.pending.push(op);
    if (!lane.running) {
      const l = lane;
      l.running = this.drain(key, l, adapter, target).finally(() => {
        l.running = null;
        if (l.pending.length === 0) this.lanes.delete(key);
      });
    }
  }

  private async drain(key: string, lane: Lane, adapter: MirrorAdapter, target: string): Promise<void> {
    for (let op = lane.pending.shift(); op; op = lane.pending.shift()) {
      try {
        await this.send(key, adapter, target, op);
      } catch (error) {
        // A failed send never blocks the Room or the next send.
        logger.warn("room mirror send failed", { platform: adapter.platform, error: String(error) });
      }
    }
  }

  private async send(key: string, adapter: MirrorAdapter, target: string, op: Op): Promise<void> {
    const pondId = op.msg.pondId;
    const sleep = this.o.sleep ?? instant;
    for (let attempt = 1; ; attempt++) {
      try {
        if (op.kind === "post") {
          await this.postAndRemember(adapter, target, op);
        } else {
          const external = this.o.store.externalIdOf(adapter.platform, pondId, op.postId);
          if (!external) await this.postAndRemember(adapter, target, op);
          // Refused: the new state goes out as a new line rather than being lost.
          else if (!(await adapter.edit(target, external, op.msg))) await this.postAndRemember(adapter, target, op);
        }
        this.remember(`${key}\u0000${op.postId}`, op.msg.text);
        return;
      } catch (error) {
        if (attempt >= ATTEMPTS) throw error;
        await sleep(500 * 2 ** (attempt - 1));
      }
    }
  }

  /** Posts, then stores the id: the one the platform returned, else the adapter's lookup (best effort, null when lost). */
  private async postAndRemember(adapter: MirrorAdapter, target: string, op: Op): Promise<void> {
    let id = await adapter.post(target, op.msg);
    if (!id && adapter.resolveId) id = await adapter.resolveId(target, op.msg).catch(() => null);
    // Even with no id the kind is kept, so a later update of this post is not taken for a first send.
    this.o.store.setMessage(adapter.platform, op.msg.pondId, op.postId, id ?? "", op.as);
    // A reply into a thread whose chat is not known yet: the pair is kept so the thread's first inbound record finds it.
    const thread = op.msg.thread;
    const root = thread ? this.o.postById(op.postId)?.threadOf : undefined;
    if (thread && root) this.o.store.setThread(adapter.platform, op.msg.pondId, root, thread.rootExternalId);
  }

  private remember(k: string, text: string): void {
    this.sentText.delete(k);
    this.sentText.set(k, text);
    if (this.sentText.size > SENT_TEXT_KEEP) this.sentText.delete(this.sentText.keys().next().value as string);
  }

  private safely(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      logger.warn("room mirror failed", { error: String(error) });
    }
  }

  // ---- inbound --------------------------------------------------------------------------------------------------

  /**
   * An outside message from a person the relay already matched to a Squeak account. It becomes one Room post by that
   * Member, once: the post id comes from the outside message id, so a redelivery finds the first and posts nothing.
   */
  /** Who an outside user is in the Pond and whether the policy lets them write: the one check for a post, an edit and a delete. */
  private authorize(
    m: Pick<MirrorInbound, "platform" | "pondId" | "externalUser">,
  ): { ok: true; member: { memberId: string; role: Role } } | Extract<MirrorInboundResult, { ok: false }> {
    const binding = this.o.store.getBinding(m.pondId, m.platform);
    if (!binding?.enabled) return { ok: false, reason: "not-bound", message: "This Pond is not mirrored here." };
    const accountId =
      this.o.accounts.accountOf(m.platform, m.externalUser.orgId, m.externalUser.userId) ?? m.externalUser.accountId;
    if (!accountId) return { ok: false, reason: "not-linked", message: "Connect Squeak first." };
    const member = this.o.members.memberOf(m.pondId, accountId);
    if (!member) return { ok: false, reason: "not-member", message: "Only members of this Pond can post here." };
    const verdict = decide(
      { kind: "human", memberId: member.memberId, role: member.role },
      "post-room",
      {},
      this.o.members.policyOf(m.pondId),
    );
    if (!verdict.ok) return { ok: false, reason: "refused", message: verdict.reason };
    return { ok: true, member };
  }

  /** The Room post an outside message became, only when it came from outside (a Squeak post is never changed from there). */
  private cameFromOutside(m: { platform: string; pondId: string; externalMessageId: string }): string | null {
    const id = `${MIRROR_ID_PREFIX}${m.platform}:${m.externalMessageId}`;
    return this.o.postById(id) ? id : null;
  }

  /**
   * The outside author edited a message that came from outside: the same Room post takes the new text. Only its own
   * author (the Room's edit rule), only a message Squeak first heard from outside, and the same membership check as a post.
   */
  edit(m: MirrorInbound): MirrorInboundResult {
    const who = this.authorize(m);
    if (!who.ok) return who;
    const id = this.cameFromOutside(m);
    if (!id) return { ok: false, reason: "rejected", message: "That message did not come from here." };
    try {
      const row = this.o.room.editPost(id, { kind: "person", id: who.member.memberId }, m.text);
      return { ok: true, postId: row.id, duplicate: false };
    } catch (error) {
      return { ok: false, reason: "rejected", message: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The outside author deleted a message that came from outside: the Room post becomes a tombstone (replies keep their parent). */
  remove(m: Omit<MirrorInbound, "text">): MirrorInboundResult {
    const who = this.authorize(m);
    if (!who.ok) return who;
    const id = this.cameFromOutside(m);
    if (!id) return { ok: false, reason: "rejected", message: "That message did not come from here." };
    try {
      const row = this.o.room.deletePost(id, { kind: "person", id: who.member.memberId });
      return { ok: true, postId: row.id, duplicate: false };
    } catch (error) {
      return { ok: false, reason: "rejected", message: error instanceof Error ? error.message : String(error) };
    }
  }

  receive(m: MirrorInbound): MirrorInboundResult {
    const { store, room } = this.o;
    const who = this.authorize(m);
    if (!who.ok) return who;
    const member = who.member;

    const id = `${MIRROR_ID_PREFIX}${m.platform}:${m.externalMessageId}`;
    if (this.o.postById(id)) return { ok: true, postId: id, duplicate: true };

    let text = m.text;
    if (m.replyToExternalId) {
      const repliedTo = store.postIdOf(m.platform, m.pondId, m.replyToExternalId);
      const row = repliedTo ? this.o.postById(repliedTo) : null;
      if (row?.authorKind === "agent" && row.sessionId) {
        const duck = room.senderName(row);
        if (!mentions(text, duck)) text = `@${duck} ${text}`;
      }
    }
    let reply: ReturnType<MirrorRoomPort["replyRef"]> | null = null;
    // A reply to a person's message (what the bot posted for them) stays in that message's thread, never goes to a Duck.
    if (!m.threadRootPostId && m.replyToExternalId) {
      const repliedTo = store.postIdOf(m.platform, m.pondId, m.replyToExternalId);
      const row = repliedTo ? this.o.postById(repliedTo) : null;
      if (row?.authorKind === "person" && row.level === "room") reply = room.replyRef(m.pondId, row.id);
    }
    if (m.threadRootPostId) {
      const root = this.o.postById(m.threadRootPostId);
      if (root && root.projectId === m.pondId) {
        reply = room.replyRef(m.pondId, root.id);
        // A thread opened on a Duck's message is a thread with that Duck: it is called by name, like a reply to it.
        if (root.authorKind === "agent" && root.sessionId) {
          const duck = room.senderName(root);
          if (!mentions(text, duck)) text = `@${duck} ${text}`;
        }
      }
    }
    try {
      // The mapping goes in first: the Room announces the post synchronously, and a reply to it must resolve.
      store.setMessage(m.platform, m.pondId, id, m.externalMessageId);
      const row = room.post({
        projectId: m.pondId,
        author: { kind: "person", id: member.memberId, name: m.externalUser.name },
        kind: "message",
        level: "room",
        text,
        id,
        ...(reply ?? {}),
      });
      return { ok: true, postId: row.id, duplicate: false };
    } catch (error) {
      return { ok: false, reason: "rejected", message: error instanceof Error ? error.message : String(error) };
    }
  }
}
