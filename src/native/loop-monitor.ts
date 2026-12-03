import { monitorEventLoopDelay } from "node:perf_hooks";

export interface LoopWindow {
  p99Ms: number;
  maxMs: number;
}

/**
 * Says so when the host's event loop stalls: every `everyMs` it looks at the longest and the p99 delay since the last look
 * and calls `warn` when either is over its limit. "slow request" lines only show the symptom (a route queued behind
 * something synchronous); this names the stall itself, and how long it was, so the next one is found from the log.
 */
export function startLoopMonitor(o: {
  warn: (message: string, data: LoopWindow) => void;
  everyMs?: number;
  p99LimitMs?: number;
  maxLimitMs?: number;
}): () => void {
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  const timer = setInterval(() => {
    const window: LoopWindow = {
      p99Ms: Math.round(histogram.percentile(99) / 1e6),
      maxMs: Math.round(histogram.max / 1e6),
    };
    histogram.reset();
    if (window.p99Ms >= (o.p99LimitMs ?? 100) || window.maxMs >= (o.maxLimitMs ?? 1000)) {
      o.warn(
        `[squeak host] event loop stalled: p99 ${window.p99Ms} ms, longest ${window.maxMs} ms in the last minute`,
        window,
      );
    }
  }, o.everyMs ?? 60_000);
  timer.unref();
  return () => {
    clearInterval(timer);
    histogram.disable();
  };
}
