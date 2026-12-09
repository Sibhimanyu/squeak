import { decide, type PondPolicy } from "../shared/pond-policy.js";
import type { Role } from "../shared/pond-wire.js";
import { logger } from "../utils/logger.js";
import { mentions, toRoomPost, type NewRoomPost, type RoomPost } from "../native/room.js";
import { isPondLine } from "../native/room.js";
import { asksForTask } from "../native/room-tasks.js";
import type { TaskOrigin } from "../native/room-task-types.js";
import { feedShows, type FeedRuleDeps } from "../native/room-view.js";
import { ROOM_MEMBER_POSTS_PER_HOUR } from "../flotilla/room-sync.js";
import { Quota } from "../utils/quota.js";
import type { RoomPostRow } from "../native/store.js";
import type { WorkCard } from "../native/room-work-card.js";
import type { WorkReader } from "../native/work-state/index.js";
import {
  taskDoneLineText,
  taskProgressText,
  taskFailedText,
  taskHandoffText,
  taskRestartText,
  taskNeedText,
  taskResultText,
  taskStartText,
  taskWaitingText,
} from "./task-card-text.js";
import {
  REPLACED_TEXT,
  suggestionButtons,
  suggestionOutcomeText,
  suggestionPostId,
  suggestionText,
  type SuggestionFacts,
  type SuggestionOutcome,
} from "./suggestion-card.js";
import { askButtons, askEndedText, askPostId, askText, type AskFacts, type AskResolution } from "./ask-card.js";
import { MirrorStore, OUTBOX_WINDOW_MS, type MirrorKind, type OutboxOp, type OutboxRow } from "./mirror-store.js";
import {
  PermanentRefusal,
  PostAnswerLost,
  type BatchOutcome,
  type MirrorAdapter,
  type MirrorMessage,
  type MirrorButton,
  type MirrorSender,
  type MirrorThreadRef,
} from "./mirror-types.js";
import { controlButtons, controlPostId, controlText, type ControlsView } from "./task-control-card.js";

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
  /** The colour seed of the Duck that wrote a post, or null/absent when unknown. */
  colourSeedOf?(row: RoomPostRow): string | null;
  /** The wire form of posts the Mac draws (summary, the shown author, attachments, the card under the `roomCards` flag). `Room` has it. */
  toPosts?(projectId: string, rows: RoomPostRow[]): RoomPost[];
  /** The Task whose thread a post is in, and who holds it now (the Room's own rule). `Room` has it. */
  taskThreadOf?(row: Pick<RoomPostRow, "replyTo" | "threadOf">): { cardId: string; holder: string | null } | null;
}

/**
 * What a Member's post needs of the Room's Tasks: runs the post so a Task it makes by phrase knows who asked and whether
 * that person may start a Duck (the approval gate). `RoomTasks` fits. Absent: a Member's task phrase is refused unless
 * they may start (fail closed), never made ungated.
 */
export interface MirrorMemberTasksPort {
  withMemberPost<T>(postId: string, origin: TaskOrigin, fn: () => T): T;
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

/** The name an updatable (Room) card is posted under, since an edit cannot keep a custom sender. Tasks never use it. */
export const CARD_SENDER_NAME = "Squeak";

/** A post the Room updates in place (a milestone card). Everything else is a chat line: sent once, never edited. */
export function isUpdatableCard(post: Pick<RoomPost, "card">): boolean {
  return post.card !== undefined;
}

/** The post id a Task's first line is kept under (its later lines add `#<state>`): not a Room post, so it never collides with one. */
export const TASK_CARD_ID_PREFIX = "task:";

/**
 * Where a Task's card comes from: WorkState's change feed says a Task moved, and the same projection the Room card is
 * built from (`WorkCards.project`) gives its content. The mirror reads no Room post to learn a Task's state.
 */
export interface MirrorTaskCardsPort {
  watch: WorkReader["watch"];
  /** The Task's card now, or null/undefined when it has none (a thread turn, a proposed or sub-Task). */
  card(taskId: string): WorkCard | null | undefined;
  /**
   * The Task's live Suggestion (proposed, waiting, not dropped or taken up) as the daemon holds it, or null/undefined: it
   * has none. Gives the Suggested card (`suggestion-card.ts`); a Suggestion has no work card until a person takes it up.
   */
  suggestion?(taskId: string): SuggestionFacts | null | undefined;
  /** How a Suggestion left (taken up, dropped, covered), so its card does not stay live. Absent: the card is left as it was. */
  suggestionOutcome?(taskId: string): SuggestionOutcome | null | undefined;
  /** The Task's open question or approval while it waits (`ask-card.ts`): gives the card with its buttons under the Duck's line. */
  ask?(taskId: string): AskFacts | null | undefined;
  /** How an ask ended and by whom, once the Task stamped it; null before that. */
  askResolved?(taskId: string, requestId: string): AskResolution | null | undefined;
  /** What the Task's work card offers (Ship it, Ask for changes, Retry) and the words for a card whose controls are gone (`task-control-card.ts`). */
  controls?(taskId: string): ControlsView;
}

export interface RoomMirrorOptions {
  /** Absent: Task cards are not mirrored (the Room's chat lines still are). */
  taskCards?: MirrorTaskCardsPort;
  /** A Duck's picture for chat, from its `colourSeed` (what the Mac colours it from), a public https URL. Absent: none. */
  duckImageUrl?(colourSeed: string): string | undefined;
  room: MirrorRoomPort;
  /** The feed rule's inputs: the same rule a person's Room page reads through (`readerRows`). */
  feed: FeedRuleDeps;
  store: MirrorStore;
  adapters: MirrorAdapter[];
  members: MirrorMembersPort;
  /** Resolves an outside user (never by email) to the Squeak account they linked, or null: not linked. */
  accounts: MirrorAccountsPort;
  postById(id: string): RoomPostRow | null;
  /** A linked person's Squeak photo, only when it is a public https URL. Absent: none. */
  personAvatarUrl?(pondId: string, row: RoomPostRow): string | undefined;
  /** The tasks gate for a Member's post (see `MirrorMemberTasksPort`). */
  tasks?: MirrorMemberTasksPort;
  /** The per-Member hourly post limit, shared with the Mac path when given (`take(key, at)`); default: its own. */
  memberSlots?: Pick<Quota, "take">;
  /** Waits between the quick retries of one send; tests pass an instant one. */
  sleep?(ms: number): Promise<void>;
  /** The clock (ms epoch) for queue ages and backoff; tests pass their own. */
  now?(): number;
  /** Runs `fn` after `ms` and returns a cancel; the long backoff between rounds of retries. Tests drive it by hand. */
  timer?(fn: () => void, ms: number): () => void;
  /** Whether a binding's channel has threads on (what the platform's setup learned). Absent: yes, when the adapter has threads. */
  threadsOn?(pondId: string, platform: string): boolean;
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
  /** When the person sent it outside (ms epoch). Absent: the Room stamps the time it arrives. A late catch-up keeps its own time. */
  sentAt?: number;
}

export type MirrorInboundResult =
  | { ok: true; postId: string; duplicate: boolean }
  | { ok: false; reason: "not-bound" | "not-linked" | "not-member" | "refused" | "rejected"; message: string };

export type Op = { kind: OutboxOp; as: MirrorKind; postId: string; msg: MirrorMessage };

/** What a second feed needs of the mirror (see `RoomMirror.sink`). */
export interface MirrorSink {
  bindings(pondId: string): Array<{ pondId: string; platform: string; target: string }>;
  adapter(platform: string): MirrorAdapter | undefined;
  threadsOn(pondId: string, platform: string): boolean;
  duckSender(name: string, seed: string | null): MirrorSender;
  enqueue(adapter: MirrorAdapter, op: Op): void;
  /** The Task projection owns its request even when the Duck thread sees it first. */
  taskOwnsAsk?(pondId: string, requestId: string, taskId?: string): boolean;
  members: MirrorMembersPort;
  accounts: MirrorAccountsPort;
}
interface Lane {
  running: Promise<void> | null;
  /** The queue rows being sent now (one, or a batch): a change to the same post waits behind them instead of merging into one. */
  inflight: number[];
  cancelTimer: (() => void) | null;
}

/** Quick retries of one send, with the short waits between them. */
const ATTEMPTS = 3;
/** After a failed round the lane waits this long (doubling each round, capped) and tries again, until the 7-day window ends. */
const BACKOFF_FIRST_MS = 30_000;
const BACKOFF_MAX_MS = 30 * 60_000;
const PROGRESS_EDIT_MS = 30_000;
/** A post with no id is only called missing once the platform has had this long to show it in its history. */
const LOST_SETTLE_MS = 60_000;
const progressId = (taskId: string): string => `progress:${taskId}`;
type DeliveryRead = Awaited<ReturnType<NonNullable<MirrorAdapter["readDelivery"]>>>;

const laneKey = (platform: string, pondId: string): string => `${platform}\u0000${pondId}`;
const backoffMs = (round: number): number => Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.max(0, round - 1));

const instant = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Mirrors a Pond's Room into an outside chat, both ways. It knows no platform: an adapter sends and edits, and the
 * caller hands inbound messages to `receive`. The Room stays the record; this only follows it. Not started by default.
 */
/** What a post of only pictures or files says in place of words: "[image] shot.png", never an empty body. */
function attachmentLine(post: RoomPost): string {
  const a = post.attachments ?? [];
  if (a.length === 0) return post.text;
  return a.map((f) => `[${f.kind === "image" ? "image" : "file"}]${f.name ? ` ${f.name}` : ""}`).join("\n");
}

export class RoomMirror {
  private readonly lanes = new Map<string, Lane>();
  private readonly progressTimers = new Map<string, () => void>();
  private readonly byPlatform: Map<string, MirrorAdapter>;
  private readonly slots: Pick<Quota, "take">;
  private enqueueCounter: { n: number } | null = null;

  constructor(private readonly o: RoomMirrorOptions) {
    this.byPlatform = new Map(o.adapters.map((a) => [a.platform, a]));
    this.slots = o.memberSlots ?? new Quota(ROOM_MEMBER_POSTS_PER_HOUR, 3_600_000);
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
    // Sends that were waiting when the last run ended (a restart, a network that stayed down) go on now, in order.
    for (const l of this.o.store.outboxLanes()) this.kick(l.platform, l.pondId, true);
    return () => {
      this.o.room.off("post", onPost);
      this.o.room.off("post-updated", onUpdated);
      unwatch?.();
      for (const lane of this.lanes.values()) lane.cancelTimer?.();
      for (const cancel of this.progressTimers.values()) cancel();
      this.progressTimers.clear();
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
    // The Mac's own live-feed rule (`RoomView.shows`), so a Duck's reply in a thread reaches the channel as it reaches the Mac.
    if (!feedShows(this.o.feed, row)) return false;
    // The deliberate difference: a Duck's working and finished lines in a Task's thread are the Task's own lines here.
    return !(row.threadOf && row.authorKind === "agent" && (row.kind === "done" || row.kind === "working"));
  }

  /** The post as the Mac draws it (`Room.toPosts`): summary, the shown author, attachments, a card only under `roomCards`. */
  private wirePost(row: RoomPostRow): RoomPost {
    return this.o.room.toPosts?.(row.projectId, [row])[0] ?? toRoomPost(row);
  }

  /** A Duck as a sender: its picture comes only from its own colour seed, through `duckImageUrl`. */
  private duckSender(name: string, seed: string | null): MirrorSender {
    const image = seed ? this.o.duckImageUrl?.(seed) : undefined;
    return { kind: "duck", name, ...(seed ? { colourSeed: seed } : {}), ...(image ? { avatarUrl: image } : {}) };
  }

  private senderOf(row: RoomPostRow, shown?: string): MirrorSender {
    // The author as the Room shows them ("Asha (left)", "Former member"), when the Room says so.
    const name = this.o.room.toPosts && shown ? shown : this.o.room.senderName(row);
    if (row.authorKind === "agent") {
      return this.duckSender(name, this.o.room.colourSeedOf?.(row) ?? null);
    }
    if (row.authorKind === "person") {
      // The Owner speaks as themselves; anyone else is spoken for by the bot, named as who they are and how.
      if ((row.authorId ?? "owner") === "owner") return { kind: "person", name, self: true };
      const avatarUrl = this.o.personAvatarUrl?.(row.projectId, row);
      return { kind: "person", name: `${name} \u00b7 via Squeak`, ...(avatarUrl ? { avatarUrl } : {}) };
    }
    return { kind: "room", name: isPondLine(row) ? "Squeak" : name };
  }

  /** The Room deleted a post this mirror sent: it is deleted on the platform too (a platform that cannot, leaves it). */
  private deleted(row: RoomPostRow, onlyPlatform?: string): void {
    if (row.id.startsWith(MIRROR_ID_PREFIX)) return;
    for (const b of this.bindingsFor(row.projectId, onlyPlatform)) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter?.delete) continue;
      const pending = this.o.store.outboxPending(b.platform, b.pondId, row.id);
      if (!this.o.store.externalIdOf(b.platform, b.pondId, row.id) && !pending) continue;
      // A reconciled tombstone which finished deleting has no remaining ids to send.
      if (onlyPlatform && this.o.store.kindOf(b.platform, b.pondId, row.id) === null) continue;
      const thread = this.threadRefOf(b.platform, b.pondId, row);
      const msg: MirrorMessage = {
        pondId: row.projectId,
        postId: row.id,
        text: "",
        sender: { kind: "room", name: CARD_SENDER_NAME },
        ...(thread ? { thread } : {}),
      };
      this.enqueue(adapter, {
        kind: "delete",
        as: this.o.store.kindOf(b.platform, b.pondId, row.id) ?? "line",
        postId: row.id,
        msg,
      });
    }
  }

  /**
   * A Duck's or Member's line was edited. The platform cannot change it in place without dropping its sender, so the new
   * text goes as a reply in that line's thread, "Edited: <text>", from the same sender, once per edit version.
   */
  private editedNotice(
    adapter: MirrorAdapter,
    pondId: string,
    row: RoomPostRow,
    who: MirrorSender,
    body: string,
  ): void {
    const platform = adapter.platform;
    const root = this.o.store.externalIdOf(platform, pondId, row.id);
    if (!root || row.editedAt == null) return;
    if (!this.o.store.markTaskState(platform, pondId, `line-edit:${row.id}`, String(row.editedAt))) return;
    const own = this.threadRefOf(platform, pondId, row);
    const threads = adapter.capabilities.threads === true && (this.o.threadsOn?.(pondId, platform) ?? true);
    const thread =
      own ??
      (threads
        ? { rootExternalId: root, chatId: this.o.store.threadByRoot(platform, pondId, row.id)?.threadChatId ?? null }
        : null);
    const line = `Edited: ${body}`;
    const postId = `${row.id}#edited:${row.editedAt}`;
    const msg: MirrorMessage = {
      pondId,
      postId,
      text: adapter.capabilities.customSender ? line : `**${who.name}:** ${line}`,
      sender: who,
      ...(thread ? { thread } : {}),
    };
    this.enqueue(adapter, { kind: "post", as: "line", postId, msg });
  }

  private bindingsFor(pondId: string, onlyPlatform?: string) {
    const all = this.o.store.enabledBindings(pondId);
    return onlyPlatform ? all.filter((b) => b.platform === onlyPlatform) : all;
  }

  private outbound(row: RoomPostRow, updated: boolean, onlyPlatform?: string, reconcile = false): void {
    if (updated && row.deletedAt !== null) {
      this.deleted(row, onlyPlatform);
      return;
    }
    const bindings = this.bindingsFor(row.projectId, onlyPlatform);
    if (bindings.length === 0 || !this.mirrorable(row)) return;
    const post = this.wirePost(row);
    const who = this.senderOf(row, post.author.name);
    const handoff = row.authorKind === "agent" && (row.kind === "handoff" || row.toSessionId !== null);
    const full = (post.fullBody ?? post.text).trim();
    const body =
      handoff && post.summary?.trim() && post.summary.trim() !== full
        ? `${post.summary.trim()}

${full}`
        : full || post.summary?.trim() || attachmentLine(post);
    for (const b of bindings) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter) continue;
      const sent = this.o.store.kindOf(b.platform, b.pondId, row.id);
      const pending = this.o.store.outboxKind(b.platform, b.pondId, row.id);
      if (pending && (!updated || reconcile)) continue;
      if (sent && !updated && !reconcile) continue;
      const as: MirrorKind = sent ?? pending ?? (isUpdatableCard(post) ? "card" : "line");
      const parts = this.o.store.deliveryParts(b.platform, b.pondId, row.id);
      const before = parts[0]?.source;
      const editable = as === "card" || who.self === true || who.kind === "room" || parts.length > 1;
      let sender = who;
      let text = body;
      if (as === "card") {
        sender = { kind: "room", name: CARD_SENDER_NAME };
        text =
          who.kind === "room"
            ? body
            : `**${who.name}**
${body}`;
      } else if (!adapter.capabilities.customSender && who.kind !== "room") {
        text = `**${who.name}:** ${body}`;
      }
      if (sent === "line" && !editable && row.editedAt != null && (!before || before.text !== text)) {
        this.editedNotice(adapter, b.pondId, row, who, body);
        if (!reconcile) continue;
      }
      if ((sent || pending) && as === "line" && !editable && (!handoff || sent) && !reconcile && row.editedAt == null)
        continue;
      if (sent && before?.text === text && !reconcile) continue;
      if (sent === "line" && who.self && !this.o.store.externalIdOf(b.platform, b.pondId, row.id) && !reconcile)
        continue;
      if (sent && reconcile && !adapter.readDelivery && (!before || before.text === text)) continue;
      const threads = adapter.capabilities.threads === true && (this.o.threadsOn?.(b.pondId, b.platform) ?? true);
      const root = this.o.room.taskThreadOf?.(row)?.cardId ?? row.threadOf;
      const msg: MirrorMessage = {
        pondId: row.projectId,
        postId: row.id,
        text: sent && !editable && row.editedAt != null && before ? before.text : text,
        sender,
        ...(threads && root ? { threadUnder: root } : {}),
        ...(row.replyTo ? { quoteUnder: row.replyTo } : {}),
      };
      const kind = !sent && !pending ? "post" : reconcile && adapter.readDelivery ? "check" : "edit";
      this.enqueue(adapter, { kind, as, postId: row.id, msg });
    }
  }

  /**
   * The outside thread a reply belongs to: the root's outside message (and the thread's chat once known). Null for a
   * post that is not a reply, or whose root never reached the platform (it then goes to the channel as a plain line).
   */
  private threadRefOf(platform: string, pondId: string, row: RoomPostRow): MirrorThreadRef | null {
    // The Room's own answer for a Task's thread (its root is the Task's source post), else the post's own thread.
    const root = this.o.room.taskThreadOf?.(row)?.cardId ?? row.threadOf;
    if (!root) return null;
    const known = this.o.store.threadByRoot(platform, pondId, root);
    const rootExternal = known?.externalRootId ?? this.o.store.externalIdOf(platform, pondId, root);
    if (!rootExternal) return null;
    return { rootExternalId: rootExternal, chatId: known?.threadChatId ?? null };
  }

  /**
   * A Task moved. It never goes out as an edited card: the Duck says it in its own name and picture, each state at most
   * once (kept in the store, so a restart does not repeat it). The first line is "On it: <title>"; later states are lines
   * in a thread under it (threads on) or plain channel lines (threads off); the result is the Duck's words, in the thread
   * with a one-line "Done: <title>" in the channel, or one line in the channel when threads are off.
   */
  private taskCard(pondId: string, taskId: string, onlyPlatform?: string): void {
    const bindings = this.bindingsFor(pondId, onlyPlatform);
    if (bindings.length === 0) return;
    this.suggestionCard(pondId, taskId, onlyPlatform);
    const root = `${TASK_CARD_ID_PREFIX}${taskId}`;
    const card = this.o.taskCards?.card(taskId);
    if (!card) {
      this.askCards(pondId, taskId, root, onlyPlatform);
      this.controlCards(pondId, taskId, root, onlyPlatform);
      return;
    }
    const seed = card.duck.colourSeed ?? card.duck.duckId;
    const sender = this.duckSender(card.duck.name, seed);
    for (const b of bindings) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter) continue;
      const threads = adapter.capabilities.threads === true && (this.o.threadsOn?.(b.pondId, b.platform) ?? true);
      const put = (postId: string, text: string, under: boolean): void => {
        const msg: MirrorMessage = {
          pondId,
          postId,
          text: !adapter.capabilities.customSender ? `**${sender.name}:** ${text}` : text,
          sender,
          ...(under && threads ? { threadUnder: root } : {}),
        };
        this.enqueue(adapter, { kind: "post", as: "line", postId, msg });
      };
      // Each round of work (a first run, a retry, a "changes" round) announces its own Started / Done / Failed: the ledger
      // key carries the round, and round 1 keeps the keys it always had, so an upgrade repeats nothing.
      const { run, handedOver } = this.phaseOf(b.platform, b.pondId, taskId, card);
      const fresh = (state: string): boolean =>
        this.o.store.markTaskState(b.platform, b.pondId, taskId, run === 1 ? state : `${state}@${run}`);
      if (run === 1) {
        if (fresh("started")) put(root, taskStartText(card), false);
      } else if (fresh("started")) put(`${root}#started@${run}`, taskRestartText(card), true);
      if (handedOver) put(`${root}#handoff:${handedOver}`, taskHandoffText(card), true);
      this.progressCard(b.platform, pondId, taskId, card);
      if (card.need?.kind === "failures") {
        if (fresh(`blocked:${card.need.reason}`))
          put(
            `${root}#blocked${run === 1 ? "" : `@${run}`}:${card.need.count}:${card.need.reason}`,
            taskWaitingText(card),
            true,
          );
        continue;
      }
      switch (card.status) {
        case "asking": {
          const rid = card.need && "requestId" in card.need ? card.need.requestId : "";
          const key = `asking:${rid}`;
          if (this.o.store.markTaskState(b.platform, b.pondId, taskId, key))
            put(`${root}#${key}`, taskNeedText(card), true);
          break;
        }
        case "waiting":
          // Only a wait with a reason is news: a Task just handed over is "waiting" for a moment too.
          if (card.need && fresh("waiting"))
            put(`${root}#waiting${run === 1 ? "" : `@${run}`}`, taskWaitingText(card), true);
          break;
        case "failed":
          if (fresh("failed")) put(`${root}#failed${run === 1 ? "" : `@${run}`}`, taskFailedText(card), true);
          break;
        case "done":
          if (fresh("done")) {
            const at = run === 1 ? "" : `@${run}`;
            put(`${root}#done${at}`, taskResultText(card), true);
            if (threads) put(`${root}#done-line${at}`, taskDoneLineText(card), false);
          }
          break;
        default:
          break;
      }
    }
    this.askCards(pondId, taskId, root, onlyPlatform);
    this.controlCards(pondId, taskId, root, onlyPlatform);
  }

  private progressCard(platform: string, pondId: string, taskId: string, card: WorkCard): void {
    const adapter = this.byPlatform.get(platform);
    if (!adapter?.capabilities.edit) return;
    const postId = progressId(taskId);
    const key = `${laneKey(platform, pondId)}\u0000${postId}`;
    const sent = this.o.store.deliveryParts(platform, pondId, postId)[0];
    const text = taskProgressText(card, !!sent);
    if (!text || sent?.source?.text === text) return;
    const now = this.now();
    const pending = this.o.store.outboxPending(platform, pondId, postId);
    const delay = pending ? PROGRESS_EDIT_MS : sent ? sent.at + PROGRESS_EDIT_MS - now : 0;
    if (delay > 0) {
      if (this.progressTimers.has(key)) return;
      const cancel = this.timer(() => {
        this.progressTimers.delete(key);
        this.safely(() => {
          const latest = this.o.taskCards?.card(taskId);
          if (latest && this.o.store.getBinding(pondId, platform)?.enabled)
            this.progressCard(platform, pondId, taskId, latest);
        });
      }, delay);
      this.progressTimers.set(key, cancel);
      return;
    }
    // Progress uses the channel's known address so its first edit works before anyone joins the Task thread.
    const msg: MirrorMessage = { pondId, postId, text, sender: { kind: "room", name: CARD_SENDER_NAME } };
    this.enqueue(adapter, { kind: sent ? "edit" : "post", as: "card", postId, msg });
  }

  /** Find the Task's live ask even when the Duck thread's watcher fires before WorkState's Task watcher. */
  private taskOwnerOfAsk(pondId: string, requestId: string, taskId?: string): string | undefined {
    const read = this.o.taskCards?.ask;
    if (!read || !requestId) return undefined;
    const ids = new Set(this.o.feed.store.roomTaskRows(pondId).map((row) => row.id));
    if (taskId) ids.add(taskId);
    for (const id of ids) {
      const ask = read(id);
      if (ask?.requestId === requestId) return ask.taskId;
    }
    return undefined;
  }

  /**
   * The Task's projected controls are ONE Squeak card per work-card
   * version, in the Task's thread. A new version posts its card and edits the older ones to "Replaced" with their buttons
   * off; controls that are gone (used on the Mac or here, the Task moved on) end the newest card with who did what.
   */
  private controlCards(pondId: string, taskId: string, root: string, onlyPlatform?: string): void {
    const view = this.o.taskCards?.controls?.(taskId);
    if (!view) return;
    const sender: MirrorSender = { kind: "room", name: CARD_SENDER_NAME };
    const edit = (adapter: MirrorAdapter, postId: string, text: string, buttons: MirrorButton[]): void =>
      this.enqueue(adapter, { kind: "edit", as: "card", postId, msg: { pondId, postId, text, sender, buttons } });
    for (const b of this.bindingsFor(pondId, onlyPlatform)) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter) continue;
      const versions = (): number[] =>
        this.o.store
          .taskStates(b.platform, pondId, taskId)
          .filter((st) => /^ctl:v\d+$/.test(st))
          .map((st) => Number(st.slice("ctl:v".length)));
      const f = view.live;
      if (f) {
        if (!this.o.store.markTaskState(b.platform, pondId, taskId, `ctl:v${f.version}`)) continue;
        const threads = adapter.capabilities.threads === true && (this.o.threadsOn?.(b.pondId, b.platform) ?? true);
        const post = controlPostId(taskId, f.version);
        const msg: MirrorMessage = {
          pondId,
          postId: post,
          text: controlText(f),
          sender,
          buttons: controlButtons(f),
          ...(threads && !f.pending ? { threadUnder: root } : {}),
        };
        this.enqueue(adapter, { kind: "post", as: "card", postId: post, msg });
        for (const v of versions().filter((n) => n < f.version)) {
          if (this.o.store.markTaskState(b.platform, pondId, taskId, `ctl:gone:v${v}`))
            edit(adapter, controlPostId(taskId, v), REPLACED_TEXT, []);
        }
      } else {
        const latest = Math.max(0, ...versions());
        if (latest > 0 && this.o.store.markTaskState(b.platform, pondId, taskId, `ctl:gone:v${latest}`))
          edit(adapter, controlPostId(taskId, latest), view.ended, []);
      }
    }
  }

  /**
   * Which round of work the Task is in on a binding, and whether it just changed hands. A new round starts when the Task
   * leaves done or failed for work, or ends again at a new time (a "changes" round that finished while we looked away);
   * a hand-off is the holder changing inside a round. Kept in the store, so a restart repeats nothing.
   */
  private phaseOf(
    platform: string,
    pondId: string,
    taskId: string,
    card: WorkCard,
  ): { run: number; handedOver: number | null } {
    const settled = card.status === "done" || card.status === "failed";
    const last = this.o.store.taskPhase(platform, pondId, taskId);
    let run = last?.run ?? 1;
    let handoffs = last?.handoffs ?? 0;
    let handedOver: number | null = null;
    const endedAt = settled ? (card.endedAt ?? null) : null;
    const lastSettled = last?.status === "done" || last?.status === "failed";
    const newRound =
      last !== null &&
      ((lastSettled && !settled) || (lastSettled && settled && endedAt !== null && endedAt !== last.endedAt));
    if (newRound) {
      run += 1;
      handoffs = 0;
    } else if (last?.holder && last.holder !== card.duck.duckId) {
      handoffs += 1;
      handedOver = handoffs;
    }
    this.o.store.setTaskPhase(platform, pondId, taskId, {
      run,
      status: card.status,
      endedAt: settled ? endedAt : null,
      holder: card.duck.duckId,
      handoffs,
    });
    return { run, handedOver };
  }

  /**
   * What the Task's Duck waits on (a question or a permission request) is ONE Squeak card in the Task's thread, under the
   * Duck's own line: a button per option and Reply, or Allow and Deny. It posts once per request; once the request is over
   * the card is edited to who decided ("Allowed by Asha") and its buttons come off. A request nobody stamped (answered in
   * the chat, withdrawn) ends as a plain "Answered" and is named later if the Task stamps it.
   */
  private askCards(pondId: string, taskId: string, root: string, onlyPlatform?: string): void {
    const ask = this.o.taskCards?.ask?.(taskId);
    const sender: MirrorSender = { kind: "room", name: CARD_SENDER_NAME };
    for (const b of this.bindingsFor(pondId, onlyPlatform)) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter) continue;
      const threads = adapter.capabilities.threads === true && (this.o.threadsOn?.(b.pondId, b.platform) ?? true);
      if (
        ask &&
        this.taskOwnerOfAsk(pondId, ask.requestId, taskId) === taskId &&
        this.o.store.markTaskState(
          b.platform,
          pondId,
          taskId,
          `ask:${ask.kind === "question" ? "q" : "p"}:${ask.requestId}`,
        )
      ) {
        const post = askPostId(taskId, ask.requestId);
        const msg: MirrorMessage = {
          pondId,
          postId: post,
          text: askText(ask),
          sender,
          buttons: askButtons(ask),
          ...(threads ? { threadUnder: root } : {}),
        };
        this.enqueue(adapter, { kind: "post", as: "card", postId: post, msg });
      }
      const states = this.o.store.taskStates(b.platform, pondId, taskId);
      for (const st of states) {
        const m = /^ask:([qp]):(.+)$/.exec(st);
        if (!m || m[2] === ask?.requestId) continue;
        const [, letter, rid] = m as unknown as [string, string, string];
        if (states.includes(`askby:${rid}`)) continue;
        const done = this.o.taskCards?.askResolved?.(taskId, rid) ?? null;
        // Named once the Task has stamped who decided; until then (or if it never does) a plain ending, once.
        if (!this.o.store.markTaskState(b.platform, pondId, taskId, done ? `askby:${rid}` : `askend:${rid}`)) continue;
        const legacy = `ask:${taskId}:${rid}`;
        const post =
          this.o.store.kindOf(b.platform, pondId, legacy) || this.o.store.outboxPending(b.platform, pondId, legacy)
            ? legacy
            : askPostId(taskId, rid);
        const text = askEndedText(letter === "q" ? "question" : "approval", done);
        this.enqueue(adapter, {
          kind: "edit",
          as: "card",
          postId: post,
          msg: { pondId, postId: post, text, sender, buttons: [] },
        });
      }
    }
  }

  /** The last text queued for each Suggested card post (per binding), so a change in its words is an edit and a repeat is nothing. */
  private readonly suggestionSent = new Map<string, string>();

  /**
   * A Suggestion stands (or moved). Each version is ONE Squeak card (the platform's own identity, so it can be edited in
   * place) with Go / New Duck / Drop. A new version posts its card first, then edits every earlier version's card to
   * "Replaced" and takes their buttons off where the platform lets (a tap on an old card is refused by the version in its
   * button id either way). The same version whose words changed (its "Goes to" was picked after it was posted) is an edit.
   * The state read is the daemon's (`taskCards.suggestion`), never a Room post.
   */
  private suggestionCard(pondId: string, taskId: string, onlyPlatform?: string): void {
    const s = this.o.taskCards?.suggestion?.(taskId);
    if (!s) {
      this.suggestionLeft(pondId, taskId, onlyPlatform);
      return;
    }
    const text = suggestionText(s);
    const sender: MirrorSender = { kind: "room", name: CARD_SENDER_NAME };
    for (const b of this.bindingsFor(pondId, onlyPlatform)) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter) continue;
      const post = suggestionPostId(taskId, s.version);
      const key = `${b.platform}\u0000${pondId}\u0000${post}`;
      const version = (state: string): number => Number(state.slice("suggest:v".length));
      if (this.o.store.markTaskState(b.platform, pondId, taskId, `suggest:v${s.version}`)) {
        const older = this.o.store
          .taskStates(b.platform, pondId, taskId)
          .filter((st) => /^suggest:v\d+$/.test(st) && version(st) < s.version)
          .map(version);
        this.suggestionSent.set(key, text);
        const msg: MirrorMessage = { pondId, postId: post, text, sender, buttons: suggestionButtons(s) };
        this.enqueue(adapter, { kind: "post", as: "card", postId: post, msg });
        for (const v of older) {
          const prior = suggestionPostId(taskId, v);
          this.suggestionSent.delete(`${b.platform}\u0000${pondId}\u0000${prior}`);
          const gone: MirrorMessage = { pondId, postId: prior, text: REPLACED_TEXT, sender, buttons: [] };
          this.enqueue(adapter, { kind: "edit", as: "card", postId: prior, msg: gone });
        }
      } else if (this.suggestionSent.has(key) && this.suggestionSent.get(key) !== text) {
        this.suggestionSent.set(key, text);
        const msg: MirrorMessage = { pondId, postId: post, text, sender, buttons: suggestionButtons(s) };
        this.enqueue(adapter, { kind: "edit", as: "card", postId: post, msg });
      }
    }
  }

  /**
   * The Suggestion is gone (taken up on the Mac, dropped, covered by another Task): its newest card must not stay live. It is
   * edited, once, to the outcome with the buttons off; a tap on it would be refused anyway (its version is no longer live).
   */
  private suggestionLeft(pondId: string, taskId: string, onlyPlatform?: string): void {
    const outcome = this.o.taskCards?.suggestionOutcome?.(taskId);
    if (!outcome) return;
    const sender: MirrorSender = { kind: "room", name: CARD_SENDER_NAME };
    for (const b of this.bindingsFor(pondId, onlyPlatform)) {
      const adapter = this.byPlatform.get(b.platform);
      if (!adapter) continue;
      const states = this.o.store.taskStates(b.platform, pondId, taskId);
      const versions = states
        .filter((st) => /^suggest:v\d+$/.test(st))
        .map((st) => Number(st.slice("suggest:v".length)));
      if (versions.length === 0) continue;
      const latest = Math.max(...versions);
      if (!this.o.store.markTaskState(b.platform, pondId, taskId, `suggest:left:v${latest}`)) continue;
      const post = suggestionPostId(taskId, latest);
      this.suggestionSent.delete(`${b.platform}\u0000${pondId}\u0000${post}`);
      const text = suggestionOutcomeText(outcome);
      this.enqueue(adapter, {
        kind: "edit",
        as: "card",
        postId: post,
        msg: { pondId, postId: post, text, sender, buttons: [] },
      });
    }
  }

  /**
   * Squeak says `text` under a card: a reply in the card's thread when the platform has threads on for the channel, else a
   * channel line quoting `quote` (the card's title). Sent through the same durable queue as every other post; `id` makes it
   * one post however many times it is asked (a redelivered tap).
   */
  say(o: {
    platform: string;
    pondId: string;
    id: string;
    cardMessageId: string | null;
    text: string;
    quote?: string | null;
  }): void {
    const adapter = this.byPlatform.get(o.platform);
    if (!adapter || !this.o.store.getBinding(o.pondId, o.platform)?.enabled) return;
    const threads = adapter.capabilities.threads === true && (this.o.threadsOn?.(o.pondId, o.platform) ?? true);
    const root = o.cardMessageId ? this.o.store.postIdOf(o.platform, o.pondId, o.cardMessageId) : null;
    const known = root ? this.o.store.threadByRoot(o.platform, o.pondId, root) : null;
    const inThread = threads && o.cardMessageId !== null;
    const quoted = !inThread && o.quote ? `> ${o.quote}\n${o.text}` : o.text;
    const postId = `say:${o.id}`;
    const msg: MirrorMessage = {
      pondId: o.pondId,
      postId,
      text: quoted,
      sender: { kind: "room", name: CARD_SENDER_NAME },
      ...(inThread
        ? { thread: { rootExternalId: o.cardMessageId as string, chatId: known?.threadChatId ?? null } }
        : {}),
    };
    this.enqueue(adapter, { kind: "post", as: "line", postId, msg });
  }

  /**
   * The Room post a mirrored thread hangs from. A Task's "On it:" line is kept under `task:<id>` and is no Room post:
   * its thread is the Task's own, rooted at the message the Task grew from (the card's `postId`), which is where the
   * Room routes a reply to the Duck holding the Task.
   */
  private threadRootPost(id: string): RoomPostRow | null {
    if (/^task:[^#]+$/.test(id)) {
      const card = this.o.taskCards?.card(id.slice(TASK_CARD_ID_PREFIX.length));
      return card ? this.o.postById(card.postId) : null;
    }
    return this.o.postById(id);
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  /**
   * The seam a second feed goes out through (the Duck-thread feed, `duck-thread-mirror.ts`): the same outbox, lanes, retries
   * and sender rules as every Room post, nothing of its own.
   */
  sink(): MirrorSink {
    return {
      bindings: (pondId) => this.o.store.enabledBindings(pondId),
      adapter: (platform) => this.byPlatform.get(platform),
      threadsOn: (pondId, platform) => this.o.threadsOn?.(pondId, platform) ?? true,
      duckSender: (name, seed) => this.duckSender(name, seed),
      enqueue: (adapter, op) => this.enqueue(adapter, op),
      taskOwnsAsk: (pondId, requestId) => this.taskOwnerOfAsk(pondId, requestId) !== undefined,
      members: this.o.members,
      accounts: this.o.accounts,
    };
  }

  /** Whether the live mirror's feed rule shows this Room post. */
  shouldMirror(row: RoomPostRow): boolean {
    return this.mirrorable(row);
  }

  /** Whether this Room post is a reply in a Room or Task thread. */
  isThreadReply(row: RoomPostRow): boolean {
    return Boolean(this.o.room.taskThreadOf?.(row)?.cardId ?? row.threadOf ?? row.replyTo);
  }

  /** Enqueues a missed Room post through the live mirror's own outbox path; returns what kind was queued, or null. */
  reconcilePost(platform: string, row: RoomPostRow): "post" | "thread" | null {
    if (!this.mirrorable(row) && row.deletedAt === null) return null;
    if (this.o.store.outboxPending(platform, row.projectId, row.id)) return null;
    const counter = { n: 0 };
    const prev = this.enqueueCounter;
    this.enqueueCounter = counter;
    try {
      this.outbound(row, true, platform, true);
    } finally {
      this.enqueueCounter = prev;
    }
    if (counter.n === 0) return null;
    return this.isThreadReply(row) ? "thread" : "post";
  }

  /** Check cards and Duck-thread items whose current projection did not already enqueue a change. */
  reconcileDeliveries(platform: string, pondId: string, since: number): void {
    const adapter = this.byPlatform.get(platform);
    if (!adapter?.readDelivery) return;
    for (const postId of this.o.store.deliveredPosts(platform, pondId, since)) {
      if (this.o.postById(postId) || this.o.store.outboxPending(platform, pondId, postId)) continue;
      const sent = this.o.store.deliveryParts(platform, pondId, postId)[0];
      const as = this.o.store.kindOf(platform, pondId, postId);
      if (!sent?.source || !as) continue;
      if (postId.startsWith("progress:") && this.now() - sent.at < PROGRESS_EDIT_MS) continue;
      this.enqueue(adapter, { kind: "check", as, postId, msg: sent.source });
    }
  }

  /** Whether an un-mirrored Task or Suggestion exists and belongs in the reconcile window (`since`). */
  taskInWindow(taskId: string, since: number, fallbackAt?: number): boolean {
    const card = this.o.taskCards?.card(taskId);
    if (card) return card.startedAt >= since;
    if (this.o.taskCards?.suggestion?.(taskId)) return fallbackAt === undefined || fallbackAt >= since;
    return false;
  }

  /** Reconciles a Task's cards (Task lines, Suggested card, ask cards) through the live path; returns items enqueued. */
  reconcileTask(platform: string, pondId: string, taskId: string): number {
    const counter = { n: 0 };
    const prev = this.enqueueCounter;
    this.enqueueCounter = counter;
    try {
      this.taskCard(pondId, taskId, platform);
    } finally {
      this.enqueueCounter = prev;
    }
    return counter.n;
  }

  private laneOf(platform: string, pondId: string): Lane {
    const key = laneKey(platform, pondId);
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { running: null, inflight: [], cancelTimer: null };
      this.lanes.set(key, lane);
    }
    return lane;
  }

  /**
   * Adds a send to the binding's durable queue (a table in the state db). A waiting send for the same post takes the
   * newer text instead of queueing again. The lane sends in order and survives a restart.
   */
  private enqueue(adapter: MirrorAdapter, op: Op): void {
    const pondId = op.msg.pondId;
    if (this.enqueueCounter) this.enqueueCounter.n += 1;
    const lane = this.laneOf(adapter.platform, pondId);
    this.o.store.outboxEnqueue(
      { platform: adapter.platform, pondId, postId: op.postId, op: op.kind, as: op.as, msg: JSON.stringify(op.msg) },
      this.now(),
      lane.inflight,
    );
    this.kick(adapter.platform, pondId, false);
  }

  /** Starts the lane's drain unless it is running. `force` ignores a backoff wait (a restart, a manual retry). */
  private kick(platform: string, pondId: string, force: boolean): void {
    const adapter = this.byPlatform.get(platform);
    if (!adapter) return;
    const lane = this.laneOf(platform, pondId);
    if (lane.running) return;
    // A platform that cannot be written to yet keeps the queue as it is; `resume` starts it again.
    if (adapter.ready && !adapter.ready()) return;
    lane.cancelTimer?.();
    lane.cancelTimer = null;
    lane.running = this.drain(lane, adapter, pondId, force).finally(() => {
      lane.running = null;
      // A send queued while the drain was finishing (after it saw an empty queue, before it was marked done) is not lost: a
      // head that is due is drained now. A head waiting out a backoff has its own timer.
      try {
        const head = this.o.store.outboxHead(platform, pondId);
        if (head && head.nextAt <= this.now() && !lane.cancelTimer) this.kick(platform, pondId, false);
      } catch {
        // The queue is unreadable: the next send or the restart picks it up, as in `drain`.
      }
    });
  }

  /** A platform that was not ready is: its lanes send what waited, in order (the handler was pasted again). */
  resume(platform: string): void {
    for (const l of this.o.store.outboxLanes()) if (l.platform === platform) this.kick(l.platform, l.pondId, true);
  }

  /** Retries every lane now, backoff or not (tests, and a later "try again"). */
  retryNow(): void {
    for (const l of this.o.store.outboxLanes()) this.kick(l.platform, l.pondId, true);
  }

  private async drain(lane: Lane, adapter: MirrorAdapter, pondId: string, force: boolean): Promise<void> {
    const platform = adapter.platform;
    const reads = new Map<string, Promise<DeliveryRead>>();
    for (let first = true; ; first = false) {
      let row: OutboxRow | null;
      try {
        row = this.o.store.outboxHead(platform, pondId);
      } catch (error) {
        logger.warn("room mirror queue unreadable", { error: String(error) });
        return;
      }
      if (!row) return;
      const now = this.now();
      if (now - row.queuedAt > OUTBOX_WINDOW_MS) {
        // One line, no text and no ids: the post stays in the Room, it just never reached the platform.
        logger.warn("room mirror gave up on a queued send after 7 days", { platform, op: row.op });
        this.o.store.outboxDead(row, "Delivery retry window expired after 7 days", now);
        continue;
      }
      if (row.nextAt > now && !(force && first)) {
        this.armTimer(lane, platform, pondId, row.nextAt - now);
        return;
      }
      const binding = this.o.store.getBinding(pondId, platform);
      if (!binding?.enabled) {
        // Switched off or unlinked while the send waited: it is not sent.
        this.o.store.outboxDone(row.id);
        continue;
      }
      const group = adapter.batch ? this.batchFrom(adapter, row, now) : [];
      lane.inflight = group.length > 1 ? group.map((g) => g.row.id) : [row.id];
      try {
        if (group.length > 1) {
          await this.sendBatch(adapter, binding.target, group);
        } else {
          await this.send(adapter, binding.target, row, reads);
          this.o.store.outboxDone(row.id);
        }
      } catch (error) {
        if (error instanceof PermanentRefusal) {
          // Refused for good: kept with its reason, out of the lane, so the sends behind it go on.
          logger.warn("room mirror: the platform refused a send for good; moved to dead letters", {
            platform,
            op: row.op,
            reason: error.reason,
          });
          this.o.store.outboxDead(row, error.reason, this.now());
          continue;
        }
        const round = row.attempts + 1;
        const wait = backoffMs(round);
        this.o.store.outboxFailed(row.id, round, this.now() + wait);
        // Logged on the first failed round only: a long outage must not fill the log.
        if (round === 1) logger.warn("room mirror send failed; will retry", { platform, error: String(error) });
        this.armTimer(lane, platform, pondId, wait);
        return;
      } finally {
        lane.inflight = [];
      }
      if (adapter.ready && !adapter.ready()) return;
    }
  }

  private timer(fn: () => void, ms: number): () => void {
    if (this.o.timer) return this.o.timer(fn, ms);
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  }

  private armTimer(lane: Lane, platform: string, pondId: string, ms: number): void {
    lane.cancelTimer?.();
    lane.cancelTimer = this.timer(() => {
      lane.cancelTimer = null;
      this.kick(platform, pondId, true);
    }, ms);
  }

  private threadUnder(platform: string, pondId: string, root: string): MirrorThreadRef | undefined {
    const known = this.o.store.threadByRoot(platform, pondId, root);
    const rootExternalId = known?.externalRootId ?? this.o.store.externalIdOf(platform, pondId, root);
    return rootExternalId ? { rootExternalId, chatId: known?.threadChatId ?? null } : undefined;
  }

  /** The send as it goes out now: the message with its thread and quote filled in from what the mirror has learned. */
  private resolve(adapter: MirrorAdapter, row: OutboxRow) {
    const msg = JSON.parse(row.msg) as MirrorMessage;
    const { platform, pondId, postId } = row;
    const store = this.o.store;
    const getThread = (id: string | undefined): MirrorThreadRef | undefined =>
      id ? this.threadUnder(platform, pondId, id) : undefined;
    const parts = store.deliveryParts(platform, pondId, postId);
    const first = parts[0];
    const quote = msg.quoteUnder ?? first?.source?.quoteUnder;
    const quotedId = quote ? store.externalIdOf(platform, pondId, quote) : null;
    if (quotedId) msg.replyToExternalId = quotedId;
    const quoteThread =
      adapter.capabilities.threads && (this.o.threadsOn?.(pondId, platform) ?? true) ? getThread(quote) : undefined;
    const thread =
      getThread(msg.threadUnder ?? first?.source?.threadUnder) ?? quoteThread ?? msg.thread ?? first?.msg.thread;
    if (thread) msg.thread = thread;
    const known = store.externalIdOf(platform, pondId, postId);
    const op: Op = { kind: row.op, as: row.as, postId, msg };
    return { msg, thread, parts, known, op, quote };
  }

  /**
   * The lane's due sends that go out as one call, starting with `head`: only first sends of a single-part post the platform
   * says may be batched, in queue order. The batch ends before a post whose thread root or quote is another post of it
   * (that root's id is not known until the batch is answered). Fewer than two: the head goes the ordinary way.
   */
  private batchFrom(adapter: MirrorAdapter, head: OutboxRow, now: number) {
    const batch = adapter.batch!;
    const group: Array<{ row: OutboxRow; msg: MirrorMessage; want: MirrorMessage; op: Op }> = [];
    const inBatch = new Set<string>();
    for (const row of this.o.store.outboxFront(adapter.platform, head.pondId, batch.limit)) {
      if (row.id !== head.id && (row.nextAt > now || now - row.queuedAt > OUTBOX_WINDOW_MS)) break;
      if (row.op !== "post" || row.posted) break;
      const { msg, parts, known, op } = this.resolve(adapter, row);
      if (parts.length || known) break;
      const under = [msg.threadUnder, msg.quoteUnder];
      if (under.some((id) => id !== undefined && inBatch.has(id))) break;
      const desired = adapter.split?.(msg) ?? [msg];
      const want = desired[0];
      if (desired.length !== 1 || !want || !batch.accepts(want)) break;
      group.push({ row, msg, want, op });
      inBatch.add(row.postId);
    }
    return group;
  }

  /**
   * Sends a group as one call and settles each post by its own outcome, exactly as a single send would: an id is
   * remembered, a refusal is a dead letter, a post the call did not reach stays queued for the next batch. A lost answer
   * records every post as sent with no id: the delivery check (ADR 0017) finds each one in the channel's history, and posts
   * again only what is truly missing.
   */
  private async sendBatch(
    adapter: MirrorAdapter,
    target: string,
    group: Array<{ row: OutboxRow; msg: MirrorMessage; want: MirrorMessage; op: Op }>,
  ): Promise<void> {
    const store = this.o.store;
    let outcomes: BatchOutcome[];
    try {
      outcomes = await adapter.batch!.send(
        target,
        group.map((g) => g.want),
      );
    } catch (error) {
      if (!(error instanceof PostAnswerLost)) throw error;
      logger.warn("room mirror took a batch as sent: the platform's answer was lost; the delivery check will find it", {
        platform: adapter.platform,
        ops: group.length,
      });
      outcomes = group.map(() => ({ id: null }));
    }
    if (outcomes.length === 0) throw new Error("The platform ran none of the batch");
    for (const [index, outcome] of outcomes.entries()) {
      const item = group[index];
      if (!item) break;
      if ("refused" in outcome) {
        logger.warn("room mirror: the platform refused a send for good; moved to dead letters", {
          platform: adapter.platform,
          op: item.row.op,
          reason: outcome.refused,
        });
        store.outboxDead(item.row, outcome.refused, this.now());
        continue;
      }
      store.outboxPosted(item.row.id, outcome.id);
      this.rememberPost(adapter, item.op, outcome.id);
      store.recordDelivery(adapter.platform, item.msg, [
        { part: 0, id: outcome.id, msg: item.want, at: this.now() },
      ]);
      store.outboxDone(item.row.id);
    }
  }

  private async send(
    adapter: MirrorAdapter,
    target: string,
    row: OutboxRow,
    reads: Map<string, Promise<DeliveryRead>>,
  ): Promise<void> {
    const { platform, pondId, postId } = row;
    const store = this.o.store;
    const { msg, thread, parts, known, op } = this.resolve(adapter, row);
    if (op.kind === "edit" && !known && !parts.length && !store.kindOf(platform, pondId, postId)) return;
    if (op.kind === "delete") {
      const remaining = parts.length ? parts : known ? [{ part: 0, id: known, msg, at: 0 }] : [];
      // Keep each successful deletion durable, then forget the primary address once the whole post is gone.
      while (remaining.length) {
        const part = remaining.at(-1)!;
        await this.retry(async () => {
          if (part.id && adapter.delete && !(await adapter.delete(target, part.id, thread)))
            throw new PermanentRefusal("The platform refused to delete a mirrored part");
        });
        remaining.pop();
        store.recordDelivery(platform, msg, remaining);
      }
      store.forgetMessage(platform, pondId, postId);
      return;
    }

    const desired = adapter.split?.(msg) ?? [msg];
    const progress = postId.startsWith("progress:");
    const inspect = op.kind === "check" && adapter.readDelivery && (!thread || thread.chatId);
    let delivery: DeliveryRead = null;
    if (inspect) {
      const key = thread?.chatId ?? "";
      let read = reads.get(key);
      if (!read) {
        read = adapter.readDelivery!(target, thread, this.now() - OUTBOX_WINDOW_MS).catch(() => null);
        reads.set(key, read);
      }
      delivery = await read;
    }
    const state = { posted: row.posted, id: row.postedId, mapped: false };
    for (const [index, want] of desired.entries()) {
      const last = parts[index];
      const id = last ? last.id : index === 0 ? known : null;
      const wrongThread = !!(last?.msg.thread && thread && last.msg.thread.rootExternalId !== thread.rootExternalId);
      const actual = id ? delivery?.messages.get(id) : undefined;
      const at = last?.at ?? this.o.postById(postId)?.at;
      const missing = !!(id && at !== undefined && delivery?.covers(at) && actual === undefined);
      const matches = actual !== undefined && delivery!.matches(actual, want);
      const sameText = last?.msg.text === want.text;
      const sameButtons = JSON.stringify(last?.msg.buttons) === JSON.stringify(want.buttons);
      const unchanged = sameText && sameButtons && !wrongThread;
      const checked = op.kind === "check";
      // A post whose answer was lost has no id yet: the history is where it is found (ADR 0017), by its text among the
      // messages the mirror has no id for. Found: it has its id now. Not there once the platform had time to show it:
      // it never arrived, and goes out again.
      let lostMissing = false;
      if (checked && delivery && last && !last.id && !wrongThread) {
        const taken = store.knownExternalIds(platform, pondId);
        const hit = [...delivery.messages].find(([mid, text]) => !taken.has(mid) && delivery!.matches(text, want));
        if (hit) {
          parts[index] = { ...last, id: hit[0] };
          if (index === 0) this.rememberPost(adapter, op, hit[0]);
          store.recordDelivery(platform, msg, parts);
          continue;
        }
        if (!(delivery.covers(last.at) && this.now() - last.at > LOST_SETTLE_MS)) continue;
        lostMissing = true;
      }
      if (checked && progress && last && this.now() - last.at < PROGRESS_EDIT_MS) return;
      if (!checked && unchanged) continue;
      if (checked && !missing && !wrongThread && !lostMissing) {
        if (matches && sameButtons) {
          if (!unchanged) {
            parts[index] = { part: index, id, msg: want, at: at ?? this.now() };
            store.recordDelivery(platform, msg, parts);
          }
          continue;
        }
        if (actual === undefined && unchanged) continue;
        // An inconclusive read on an old mapping is insufficient evidence to resend it.
        if (index === 0 && !last && actual === undefined && !state.posted) return;
      }
      let accepted = false;
      let acceptedId: string | null = null;
      const deliverPart = async (): Promise<string | null> => {
        if (index === 0 && state.posted) return state.id;
        if (accepted) return acceptedId;
        if (id && !wrongThread && adapter.capabilities.edit && (op.kind !== "post" || last)) {
          if (await adapter.edit(target, id, want)) return id;
        }
        return this.postId(adapter, target, want, (externalId) => {
          accepted = true;
          acceptedId = externalId;
          if (index !== 0) return;
          state.posted = true;
          state.id = externalId;
          store.outboxPosted(row.id, externalId);
          if (externalId) {
            this.rememberPost(adapter, op, externalId);
            state.mapped = true;
          }
        });
      };
      const deliver = async (): Promise<void> => {
        const externalId = await deliverPart();
        if (index === 0 && !state.mapped && (!id || id !== externalId || state.posted))
          this.rememberPost(adapter, op, externalId);
        parts[index] = { part: index, id: externalId, msg: want, at: this.now() };
        store.recordDelivery(platform, msg, parts);
        if (index > 0 && externalId === null)
          throw new PermanentRefusal(`Continuation ${index + 1} has no platform message id`);
      };
      try {
        await this.retry(deliver);
      } catch (error) {
        if (index === 0 || error instanceof PermanentRefusal) throw error;
        throw new PermanentRefusal(
          `Continuation ${index + 1} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    // A shorter edit removes the parts which are no longer in the Room text.
    while (parts.length > desired.length) {
      const part = parts.at(-1)!;
      await this.retry(async () => {
        if (part.id && adapter.delete && !(await adapter.delete(target, part.id, thread)))
          throw new PermanentRefusal("The platform refused to delete an obsolete continuation");
      });
      parts.pop();
      store.recordDelivery(platform, msg, parts);
    }
  }

  private async retry<T>(run: () => Promise<T>): Promise<T> {
    const sleep = this.o.sleep ?? instant;
    for (let attempt = 1; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        if (error instanceof PermanentRefusal || attempt >= ATTEMPTS) throw error;
        await sleep(500 * 2 ** (attempt - 1));
      }
    }
  }

  /**
   * Posts a part. A post the platform may have taken but whose answer was lost is recorded as sent without an id (never
   * posted twice, never guessed from recent messages): the delivery check finds it in the platform's history later.
   */
  private async postId(
    adapter: MirrorAdapter,
    target: string,
    msg: MirrorMessage,
    accepted: (id: string | null) => void,
  ): Promise<string | null> {
    let id: string | null;
    try {
      id = await adapter.post(target, msg);
    } catch (error) {
      if (!(error instanceof PostAnswerLost)) throw error;
      logger.warn("room mirror took a post as sent: the platform's answer was lost; the delivery check will find it", {
        platform: adapter.platform,
      });
      accepted(null);
      return null;
    }
    accepted(id);
    return id;
  }

  private rememberPost(adapter: MirrorAdapter, op: Op, id: string | null): void {
    // Even with no id the kind is kept, so a later update of this post is not taken for a first send.
    this.o.store.setMessage(adapter.platform, op.msg.pondId, op.postId, id ?? "", op.as);
    const trackedRoot = this.o.store.threadByRoot(adapter.platform, op.msg.pondId, op.postId);
    if (id && trackedRoot && !op.msg.thread) this.o.store.setThread(adapter.platform, op.msg.pondId, op.postId, id);
    // A reply into a thread whose chat is not known yet: the pair is kept so the thread's first inbound record finds it.
    const thread = op.msg.thread;
    // A Task's first line opens the thread its later lines go into; so does a Duck thread's own root line.
    if (id && /^(task|dt-root):[^#]+$/.test(op.postId)) {
      this.o.store.setThread(adapter.platform, op.msg.pondId, op.postId, id);
      // One root per Task: the Room's thread of the Task is rooted at its source post (`taskThreadOf`), so a reply written on
      // the Mac there lands under this same line, with the Duck's own Task lines.
      const source = op.postId.startsWith(TASK_CARD_ID_PREFIX)
        ? this.o.taskCards?.card(op.postId.slice(TASK_CARD_ID_PREFIX.length))?.postId
        : undefined;
      if (source) this.o.store.setThread(adapter.platform, op.msg.pondId, source, id);
    }
    // A line sent under a root (`threadUnder`) keeps the pair, so the thread's first inbound record finds its root.
    if (thread && op.msg.threadUnder)
      this.o.store.setThread(adapter.platform, op.msg.pondId, op.msg.threadUnder, thread.rootExternalId);
    const root =
      thread && !op.msg.threadUnder ? (this.o.postById(op.postId)?.threadOf ?? op.msg.quoteUnder) : undefined;
    if (thread && root) this.o.store.setThread(adapter.platform, op.msg.pondId, root, thread.rootExternalId);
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
    // A Member (never the Owner) goes through the same gate the Room's own Member path uses (`flotilla/room-sync.ts`): the
    // hourly limit, and a Task their phrase makes is held for approval unless they may start a Duck.
    let origin: TaskOrigin | null = null;
    if (member.memberId !== "owner" && member.role !== "owner") {
      const policy = this.o.members.policyOf(m.pondId);
      const actor = { kind: "human" as const, memberId: member.memberId, role: member.role };
      origin = {
        memberId: member.memberId,
        name: m.externalUser.name,
        canStart: decide(actor, "start-duck", { via: "room" }, policy).ok,
      };
      if (!this.o.tasks && !origin.canStart && asksForTask(m.text))
        return {
          ok: false,
          reason: "refused",
          message: "Only the owner can start work from here. Ask in the Room on the Mac.",
        };
      if (!this.slots.take(`${m.pondId}:${member.memberId}`, m.sentAt ? Math.min(m.sentAt, this.now()) : undefined))
        return { ok: false, reason: "refused", message: "That is a lot of messages. Try again in a while." };
    }
    let reply: ReturnType<MirrorRoomPort["replyRef"]> | null = null;
    // A reply to a person's message (what the bot posted for them) stays in that message's thread, never goes to a Duck.
    if (!m.threadRootPostId && m.replyToExternalId) {
      const repliedTo = store.postIdOf(m.platform, m.pondId, m.replyToExternalId);
      const row = repliedTo ? this.o.postById(repliedTo) : null;
      if (row?.authorKind === "person" && row.level === "room") reply = room.replyRef(m.pondId, row.id);
    }
    if (m.threadRootPostId) {
      const root = this.threadRootPost(m.threadRootPostId);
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
      const write = (): RoomPostRow =>
        room.post({
          projectId: m.pondId,
          author: { kind: "person", id: member.memberId, name: m.externalUser.name },
          kind: "message",
          level: "room",
          text,
          id,
          // A message that waited (the Mac was offline) keeps the time it was sent in Cliq, never later than now.
          ...(m.sentAt ? { at: Math.min(m.sentAt, this.now()) } : {}),
          ...(reply ?? {}),
        });
      const row = origin && this.o.tasks ? this.o.tasks.withMemberPost(id, origin, write) : write();
      return { ok: true, postId: row.id, duplicate: false };
    } catch (error) {
      return { ok: false, reason: "rejected", message: error instanceof Error ? error.message : String(error) };
    }
  }
}
