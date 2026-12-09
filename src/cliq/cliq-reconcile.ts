import { logger } from "../utils/logger.js";
import type { MirrorStore } from "../mirror/mirror-store.js";
import { HISTORY_OP, type CliqBridge, type HistoryMessage } from "./cliq-bridge.js";
import { CLIQ_PLATFORM, type CliqMirrorService, type CliqRoomResult } from "./cliq-mirror.js";
import { parseCliqTarget, type EchoGuard } from "./cliq-mirror-adapter.js";
import { canonicalMessageId } from "./inbox.js";

/** How far back history is read: a person's message missed for longer than a day is not chased. */
export const RECONCILE_LOOKBACK_MS = 24 * 60 * 60_000;
/** The regular pass. */
export const RECONCILE_EVERY_MS = 10 * 60_000;
/** A message this young is still the live path's (and an own post's id may not be recorded yet). */
const SETTLE_MS = 60_000;
const PAGE = 100;
const MAX_PAGES = 5;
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

export interface CliqReconcilerOptions {
  bridge: Pick<CliqBridge, "run">;
  store: Pick<MirrorStore, "listBindings" | "postIdOf">;
  /** The same service a live inbound message goes through, so routing (Pond, thread, quote-reply, Member) is identical. */
  service: Pick<CliqMirrorService, "receive">;
  echoes?: Pick<EchoGuard, "inFlight" | "isOwn">;
  ownerId: string;
  now?: () => number;
  intervalMs?: number;
}

/**
 * Inbound reconcile (ADR 0017): reads each bound channel's history through the bridge (the webhook's key cannot read
 * history) and imports every person message the Room does not have, once. The Room is the record: "has it" is the
 * mirror_message row for the message's canonical id, and `receive` is idempotent behind it, so running twice imports
 * nothing new. The bot's messages and Squeak's own posts are never imported.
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
    for (const binding of bound) {
      let chatId: string;
      try {
        chatId = parseCliqTarget(binding.target).chatId;
      } catch {
        continue;
      }
      try {
        const messages = await this.read(chatId);
        for (const m of messages) this.importOne(binding.pondId, chatId, m, report);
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

  /** The channel's messages since the lookback, page by page (the handler gives at most 100 per call). */
  private async read(chatId: string): Promise<HistoryMessage[]> {
    let from = this.now() - RECONCILE_LOOKBACK_MS;
    const all: HistoryMessage[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.o.bridge.run(HISTORY_OP, { chat: chatId, fromtime: String(from), limit: String(PAGE) });
      const rows = result.history ?? [];
      let newest = from;
      let fresh = 0;
      for (const m of rows) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        fresh += 1;
        all.push(m);
        const t = Number(m.time);
        if (Number.isFinite(t) && t > newest) newest = t;
      }
      if (rows.length < PAGE || fresh === 0 || newest <= from) break;
      from = newest;
    }
    return all.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));
  }

  private importOne(pondId: string, chatId: string, m: HistoryMessage, report: ReconcileReport): void {
    const id = canonicalMessageId(m.id);
    const sentAt = Number(m.time);
    // The bot, and anything without a person behind it; a thread's own replies live in the thread's chat.
    if (!id || m.senderType === "bot" || !m.senderId || m.chatType === "thread" || m.parentMessageId) {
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
    const result: CliqRoomResult = this.o.service.receive({
      chatId,
      messageId: id,
      orgId: "",
      userId: m.senderId,
      name: m.senderName,
      text: m.text,
      ...(Number.isFinite(sentAt) && sentAt > 0 ? { sentAt } : {}),
    });
    if (result.ok) {
      if (result.duplicate) report.skipped += 1;
      else report.imported += 1;
    } else if (result.reason === "ignored" && /^our own/.test(result.message)) report.skipped += 1;
    else {
      report.refused += 1;
      logger.info("cliq reconcile: a message was not imported", { reason: result.reason });
    }
  }
}
