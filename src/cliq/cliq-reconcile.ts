import { logger } from "../utils/logger.js";
import type { MirrorStore } from "../mirror/mirror-store.js";
import { HISTORY_OP, type CliqBridge, type HistoryMessage, type HistoryThread } from "./cliq-bridge.js";
import { CLIQ_PLATFORM, type CliqMirrorService } from "./cliq-mirror.js";
import { parseCliqTarget, type EchoGuard } from "./cliq-mirror-adapter.js";
import { canonicalMessageId } from "./inbox.js";
import { JOURNAL_WINDOW_MS } from "./cliq-inbound.js";

export const RECONCILE_LOOKBACK_MS = JOURNAL_WINDOW_MS;
/** The regular pass. */
export const RECONCILE_EVERY_MS = 10 * 60_000;
/** A message this young is still the live path's (and an own post's id may not be recorded yet). */
const SETTLE_MS = 60_000;
const PAGE = 100;
const MAX_READS = 30;
const RETRY_FIRST_MS = 30_000;

/** Why a pass ran. Outbound reconcile (Room to Cliq) hangs off the same triggers through `onReconcile`. */
export type ReconcileReason = "start" | "version" | "timer" | "manual";

export interface ReconcileReport {
  /** Person messages that had no Room post and were imported. */
  imported: number;
  /** Already in the Room (a mirror_message row), the bot's own, or Squeak's own post: nothing to do. */
  skipped: number;
  /** Heard but not importable (not linked, not a member): logged by reason, never text. */
  refused: number;
  /** Channels whose history could not be read this pass. */
  failed: number;
}

export interface CliqReconcileState {
  cursor(pondId: string, chatId: string): number | null;
  advance(pondId: string, chatId: string, through: number): void;
}

export interface CliqReconcilerOptions {
  bridge: Pick<CliqBridge, "run">;
  store: Pick<MirrorStore, "listBindings" | "postIdOf" | "threadsWithChat">;
  state?: CliqReconcileState;
  preparePeople?(pondId: string): Promise<void>;
  /** The same service a live inbound message goes through, so routing (Pond, thread, quote-reply, Member) is identical. */
  service: Pick<CliqMirrorService, "receive">;
  echoes?: Pick<EchoGuard, "inFlight" | "isOwn">;
  ownerId: string;
  now?: () => number;
  intervalMs?: number;
  /** False while the pasted handler cannot read history (a stale contract): a pass reads nothing; the gate triggers one once it can. */
  ready?: () => boolean;
}

/**
 * Inbound reconcile (ADR 0017): reads each bound channel's history through the bridge (the webhook's key cannot read
 * history) and imports every person message the Room does not have, once. The Room is the record: "has it" is the
 * mirror_message row for the message's canonical id, and `receive` is idempotent behind it, so running twice imports
 * nothing new. The bot's messages and Squeak's own posts are never imported.
 *
 * Each chat has its own checkpoint from the last fully handled time range. A newer live post cannot skip a gap.
 * The channel thread directory supplies the parent IDs and thread chats even when the mirror never heard the first reply.
 */
export class CliqReconciler {
  private readonly now: () => number;
  private running: Promise<ReconcileReport> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private failures = 0;
  private stopped = true;
  private readonly hooks = new Set<(reason: ReconcileReason) => Promise<void> | void>();

  constructor(private readonly o: CliqReconcilerOptions) {
    this.now = o.now ?? Date.now;
  }

  /** The seam outbound reconcile uses: called after the inbound pass of every trigger. Returns the unsubscribe. */
  onReconcile(hook: (reason: ReconcileReason) => Promise<void> | void): () => void {
    this.hooks.add(hook);
    return () => this.hooks.delete(hook);
  }

  /** Runs now (the host just started), then every ten minutes; a failed pass is retried sooner, backing off. */
  start(): () => void {
    this.stopped = false;
    void this.run("start");
    return () => this.stop();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One pass, single-flight: a trigger while one runs shares it. */
  trigger(reason: ReconcileReason): Promise<ReconcileReport> {
    return this.running ?? this.run(reason);
  }

  private run(reason: ReconcileReason): Promise<ReconcileReport> {
    if (this.o.ready && !this.o.ready()) {
      this.schedule();
      return Promise.resolve({ imported: 0, skipped: 0, refused: 0, failed: 0 });
    }
    this.running = this.pass(reason)
      .then(async (report) => {
        for (const hook of this.hooks) {
          try {
            await hook(reason);
          } catch (error) {
            logger.warn("cliq reconcile hook failed", { error: String(error) });
          }
        }
        return report;
      })
      .finally(() => {
        this.running = null;
        this.schedule();
      });
    return this.running;
  }

  private schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const every = this.o.intervalMs ?? RECONCILE_EVERY_MS;
    const delay = this.failures === 0 ? every : Math.min(RETRY_FIRST_MS * 2 ** (this.failures - 1), every);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run("timer");
    }, delay);
    this.timer.unref?.();
  }

  private async pass(reason: ReconcileReason): Promise<ReconcileReport> {
    const report: ReconcileReport = { imported: 0, skipped: 0, refused: 0, failed: 0 };
    const bound = this.o.store.listBindings(CLIQ_PLATFORM).filter((b) => b.enabled);
    // An Owner post is still going out: its id is not known yet, and reading now could import it a second time.
    if (bound.length === 0 || (this.o.echoes?.inFlight() ?? 0) > 0) return report;
    const through = this.now() - SETTLE_MS;
    for (const binding of bound) {
      const { pondId } = binding;
      try {
        const { chatId, unique } = parseCliqTarget(binding.target);
        await this.o.preparePeople?.(pondId);
        await this.readChat(pondId, chatId, through, report);
        const known = this.o.store
          .threadsWithChat(CLIQ_PLATFORM, pondId)
          .flatMap((t) => (t.threadChatId ? [{ chatId: t.threadChatId, parentMessageId: t.externalRootId }] : []));
        const discovery = `threads:${chatId}`;
        let listed: HistoryThread[] | null = null;
        try {
          listed = await this.discover(chatId, unique, this.startOf(pondId, discovery), through);
        } catch (error) {
          report.failed += 1;
          logger.warn("cliq reconcile could not discover threads", { reason, error: String(error) });
        }
        const threads = new Map([...known, ...(listed ?? [])].map((t) => [t.chatId, t]));
        let complete = listed !== null;
        for (const t of threads.values()) {
          try {
            await this.readChat(pondId, t.chatId, through, report, { parentChatId: chatId, ...t });
          } catch (error) {
            complete = false;
            report.failed += 1;
            logger.warn("cliq reconcile could not read a thread's history", { reason, error: String(error) });
          }
        }
        if (complete) this.o.state?.advance(pondId, discovery, through);
      } catch (error) {
        report.failed += 1;
        logger.warn("cliq reconcile could not read history", { reason, error: String(error) });
      }
    }
    this.failures = report.failed > 0 ? this.failures + 1 : 0;
    if (report.imported > 0 || report.refused > 0 || report.failed > 0)
      logger.info("cliq reconcile", { reason, ...report });
    return report;
  }

  private startOf(pondId: string, chatId: string): number {
    const floor = this.now() - RECONCILE_LOOKBACK_MS;
    const cursor = this.o.state?.cursor(pondId, chatId);
    return cursor == null ? floor : Math.max(floor, cursor + 1);
  }

  private async discover(chat: string, unique: string, from: number, through: number): Promise<HistoryThread[] | null> {
    if (from > through) return [];
    const threads: HistoryThread[] = [];
    let nexttoken = "";
    for (let page = 0; page < MAX_READS; page++) {
      const result = await this.o.bridge.run(HISTORY_OP, {
        chat,
        discover: unique,
        fromtime: String(from - 1),
        totime: String(through + 1),
        limit: String(PAGE),
        ...(nexttoken ? { nexttoken } : {}),
      });
      if (!result.historyThreads) return null; // An older paste still supports ordinary history.
      threads.push(...result.historyThreads);
      if (!result.historyNextToken) return threads;
      if (result.historyNextToken === nexttoken) break;
      nexttoken = result.historyNextToken;
    }
    throw new Error("The thread directory did not finish paging.");
  }

  /** Saturated responses are split by time, oldest half first, so Cliq's ordering cannot skip an older unseen row. */
  private async readChat(
    pondId: string,
    chatId: string,
    through: number,
    report: ReconcileReport,
    thread?: { parentChatId: string; parentMessageId: string },
  ): Promise<void> {
    const from = this.startOf(pondId, chatId);
    if (from > through) return;
    const ranges: Array<{ first: number; last: number }> = [{ first: from, last: through }];
    for (let reads = 0; ranges.length && reads < MAX_READS; reads++) {
      const { first, last } = ranges.pop()!;
      const result = await this.o.bridge.run(HISTORY_OP, {
        chat: chatId,
        fromtime: String(first - 1),
        totime: String(last + 1),
        limit: String(PAGE),
      });
      if (!result.history) throw new Error("The Cliq handler returned no history.");
      if (result.history.length >= PAGE) {
        if (first >= last) throw new Error("Too many Cliq messages share one timestamp.");
        const middle = Math.floor((first + last) / 2);
        ranges.push({ first: middle + 1, last }, { first, last: middle });
        continue;
      }
      const rows = result.history
        .filter((m) => Number(m.time) >= first && Number(m.time) <= last)
        .sort((a, b) => Number(a.time) - Number(b.time));
      for (const m of rows) await this.importOne(pondId, chatId, m, report, thread);
      this.o.state?.advance(pondId, chatId, last);
    }
    if (ranges.length) throw new Error("More Cliq history remains to be read.");
  }

  private async importOne(
    pondId: string,
    chatId: string,
    m: HistoryMessage,
    report: ReconcileReport,
    thread?: { parentChatId: string; parentMessageId: string },
  ): Promise<void> {
    const id = canonicalMessageId(m.id);
    const sentAt = Number(m.time);
    // The bot, and anything without a person behind it; in the channel's own history a thread's replies are not read (they
    // are read from the thread's chat, below).
    if (!id || m.senderType === "bot" || !m.senderId || (!thread && (m.chatType === "thread" || m.parentMessageId))) {
      report.skipped += 1;
      return;
    }
    if (this.o.store.postIdOf(CLIQ_PLATFORM, pondId, id) || this.o.echoes?.isOwn(id)) {
      report.skipped += 1;
      return;
    }
    if (Number.isFinite(sentAt) && this.now() - sentAt < SETTLE_MS) {
      report.skipped += 1;
      return;
    }
    const result = await this.o.service.receive({
      chatId,
      messageId: id,
      orgId: "",
      userId: m.senderId,
      name: m.senderName,
      text: m.text,
      ...(m.replyToId ? { replyToId: m.replyToId } : {}),
      ...(m.truncated ? { truncated: true } : {}),
      ...(Number.isFinite(sentAt) && sentAt > 0 ? { sentAt } : {}),
      ...(thread
        ? {
            thread: {
              parentChatId: thread.parentChatId,
              title: "",
              parentMessageId: canonicalMessageId(m.parentMessageId) ?? thread.parentMessageId,
            },
          }
        : {}),
    });
    if (result.ok) {
      if (result.duplicate) report.skipped += 1;
      else report.imported += 1;
    } else if (result.reason === "retry") throw new Error(result.message);
    else if (result.reason === "ignored" && /^our own/.test(result.message)) report.skipped += 1;
    else {
      report.refused += 1;
      logger.info("cliq reconcile: a message was not imported", { reason: result.reason });
    }
  }
}
