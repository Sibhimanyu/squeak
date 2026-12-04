import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FleetMonitor, type FleetMonitorDependencies } from "./fleet-monitor.js";
import { FleetStore } from "./fleet-store.js";

const stores: FleetStore[] = [];
const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-idle-"));
  dirs.push(dir);
  const store = new FleetStore(path.join(dir, "bridge.db"));
  store.init();
  stores.push(store);
  const observe = vi.fn(() => []);
  const deps: FleetMonitorDependencies = {
    store,
    claude: { observe } as unknown as FleetMonitorDependencies["claude"],
    codex: { observe: () => [] } as unknown as FleetMonitorDependencies["codex"],
    liveness: { observe: async () => [] } as unknown as FleetMonitorDependencies["liveness"],
  };
  return { deps, observe };
}

describe("FleetMonitor poll back-off", () => {
  it("polls every 5 s while someone reads, every 30 s after 60 s of nobody, and snaps back on a reader", async () => {
    vi.useFakeTimers();
    const h = harness();
    const monitor = new FleetMonitor(h.deps, { now: () => Date.now() });
    monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.observe).toHaveBeenCalledTimes(1);

    // Read every 10 s for a minute: the base cadence holds (5 s ticks -> a refresh per tick).
    for (let i = 0; i < 6; i++) {
      monitor.noteReader();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    const afterBusy = h.observe.mock.calls.length;
    expect(afterBusy).toBeGreaterThanOrEqual(12);

    // Nobody reads for 60 s (still 5 s polls while the 60 s runs out), then 30 s polls.
    await vi.advanceTimersByTimeAsync(60_000);
    const afterQuiet = h.observe.mock.calls.length;
    h.observe.mockClear();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(afterQuiet).toBeGreaterThan(afterBusy);
    expect(h.observe.mock.calls.length).toBe(4); // 120 s / 30 s, not 24

    // A reader after the quiet spell is answered with a refresh now, not at the next 30 s mark.
    await vi.advanceTimersByTimeAsync(10_000);
    h.observe.mockClear();
    monitor.noteReader();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.observe).toHaveBeenCalledTimes(1);

    // And the base cadence is back.
    h.observe.mockClear();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.observe.mock.calls.length).toBeGreaterThanOrEqual(4);
    monitor.stop();
  });

  it("a hook event ends the back-off", async () => {
    vi.useFakeTimers();
    const h = harness();
    const monitor = new FleetMonitor(h.deps, { now: () => Date.now() });
    monitor.start();
    await vi.advanceTimersByTimeAsync(120_000);
    monitor.ingestHookEvent({
      agent: "claude",
      event: "Notification",
      sessionId: "abc",
      cwd: null,
      transcriptPath: null,
      message: null,
      receivedAt: new Date().toISOString(),
    } as never);
    await vi.advanceTimersByTimeAsync(0);
    h.observe.mockClear();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.observe.mock.calls.length).toBeGreaterThanOrEqual(4);
    monitor.stop();
  });
});
