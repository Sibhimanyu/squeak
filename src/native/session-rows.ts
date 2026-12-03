// Owns the list row a chat is served as (`/native/sessions`): the stored row plus what the host knows live.
// Pure: every input is passed in; it reads no store, disk or clock, so the host decides what to look up.
import { helpersKeepWorking } from "../fleet/ducklings.js";
import { needsYouReason } from "../fleet/needs-you.js";
import { toFleetState } from "../fleet/observers/squeak-native.js";
import { chatStatusWire, classify, isBusyStatus, type StalledDuckling } from "../shared/chat-status.js";
import type { ChatSize } from "./api-wait.js";
import type { ContextUsage } from "./context-usage.js";
import type { Ducklings } from "./ducklings.js";
import type { StreamMissing } from "./stream-missing.js";
import type { SessionRow } from "./types.js";

export interface ListRowInputs {
  now: number;
  /** The last turn failed by a lost connection and has not been sent again. */
  retryable: boolean;
  /** The chat's folder is gone (already null for a busy chat). */
  streamMissing: StreamMissing | null;
  /** `chatSize(...)` for a Claude chat with a known context; null otherwise. */
  size: ChatSize | null;
  /** The chat's compaction point (null = off); only a Claude chat carries it. */
  autoCompactAt: number | null;
  /** Background work alive, net of a Duck's own waits. */
  backgroundCount: number;
  ducklings: Ducklings | null | undefined;
  context: ContextUsage | null;
  /** The runner reports a turn in flight (`activity().busy`). */
  runnerBusy: boolean;
  /** The newest failure's words, read only when the chat needs you for a failure. */
  failureText: () => string | null;
  /** The one stall clock (`stalledOf`), already decided for this chat. */
  stalled: boolean;
  /** A running Duckling silent past the limit while the Duck's own turn is not running (its own stall). */
  stalledDuckling?: StalledDuckling;
}

export function listRowOf(s: SessionRow, i: ListRowInputs): SessionRow {
  const { ducklings, size } = i;
  const row: SessionRow = {
    ...(s.status === "error" && i.retryable ? { retryable: true } : {}),
    ...(i.streamMissing ? { streamMissing: i.streamMissing } : {}),
    ...(size?.large && size.reason
      ? { large: { reason: size.reason, transcriptBytes: size.transcriptBytes, compacting: size.compacting } }
      : {}),
    ...(s.agent === "claude" ? { autoCompactAt: i.autoCompactAt } : {}),
    ...(i.backgroundCount > 0 && isBusyStatus(s.status) ? { ...s, background: { count: i.backgroundCount } } : s),
    ...(ducklings && ducklings.items.length > 0 ? { ducklings } : {}),
    ...(i.context ? { context: i.context } : {}),
    ...(!isBusyStatus(s.status) && helpersKeepWorking(ducklings, i.now) ? { helpersWorking: true } : {}),
  };
  const busy = isBusyStatus(s.status) || i.runnerBusy;
  const reason = needsYouReason(
    { state: toFleetState(s.status, s.lastTurnEndedAt), errorSeenAt: s.errorSeenAt, updatedAt: s.updatedAt },
    i.now,
  );
  if (reason) {
    const text = reason === "failed" ? (i.failureText() ?? undefined) : undefined;
    row.needsYou = { reason, ...(text ? { text } : {}) };
  }
  // The one rule, beside the old fields. Inputs: status, errorSeenAt, updatedAt (as for `needsYou` above) and the
  // Ducklings that keep the chat working, and `stalled` (the one clock). No asks or looping input today.
  const helpers = helpersKeepWorking(ducklings, i.now) ? Math.max(1, ducklings?.running ?? 0) : 0;
  const c = classify(
    {
      status: s.status,
      errorSeenAt: s.errorSeenAt,
      updatedAt: s.updatedAt,
      ducklingsRunning: helpers,
      stalled: i.stalled,
      stalledDuckling: i.stalledDuckling,
    },
    { nowMs: i.now },
  );
  row.chatStatus = chatStatusWire(c);
  return busy ? { ...row, busy: true } : row;
}
