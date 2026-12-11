// Live-ish: runs `tick` every `ms` while the tab is visible, once on start, and straight away when the tab comes
// back. Never overlaps itself: a slow tick delays the next one. Returns a stop function. The Pond page's tick holds one
// request open on the relay (long-poll, cli/docs/adr/0003-catalyst-usage.md), so `ms` there is only the gap between holds.

export interface PollDoc {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export function startPolling(
  tick: () => Promise<void>,
  ms: number,
  doc: PollDoc,
  timers: { set: (f: () => void, ms: number) => unknown; clear: (t: unknown) => void } = {
    set: (f, m) => setTimeout(f, m),
    clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  },
): () => void {
  let stopped = false;
  let timer: unknown = null;
  let running = false;
  const schedule = () => {
    if (stopped || doc.hidden) return;
    timer = timers.set(run, ms);
  };
  const run = async () => {
    timer = null;
    if (stopped || doc.hidden || running) return;
    running = true;
    try {
      await tick();
    } catch {
      // a failed tick is tried again next time
    }
    running = false;
    schedule();
  };
  const onVisible = () => {
    if (doc.hidden) {
      if (timer !== null) timers.clear(timer);
      timer = null;
    } else if (timer === null && !running) void run();
  };
  doc.addEventListener("visibilitychange", onVisible);
  void run();
  return () => {
    stopped = true;
    if (timer !== null) timers.clear(timer);
    doc.removeEventListener("visibilitychange", onVisible);
  };
}
