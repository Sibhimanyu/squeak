import { describe, expect, it } from "vitest";

import { defaultGit } from "./git.js";
import { GIT_SPAWN_CAP, SpawnQueue, gitSpawnQueue } from "./spawn-queue.js";

describe("SpawnQueue", () => {
  it("never runs more than its cap at once, however large the burst", async () => {
    const queue = new SpawnQueue(4);
    let live = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const tasks = Array.from({ length: 60 }, (_, i) =>
      queue.run(async () => {
        live += 1;
        peak = Math.max(peak, live);
        await new Promise<void>((resolve) => releases.push(resolve));
        live -= 1;
        return i;
      }),
    );
    // Let every task that can start, start; then finish them one by one.
    for (let finished = 0; finished < 60; finished++) {
      await Promise.resolve();
      expect(queue.active).toBeLessThanOrEqual(4);
      while (releases.length === 0) await Promise.resolve();
      releases.shift()!();
    }
    expect(await Promise.all(tasks)).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect(peak).toBe(4);
    expect(queue.maxRunning).toBe(4);
    expect(queue.started).toBe(60);
    expect(queue.active).toBe(0);
    expect(queue.queued).toBe(0);
  });

  it("starts waiting tasks in order and frees the slot when a task fails", async () => {
    const queue = new SpawnQueue(1);
    const order: number[] = [];
    const results = await Promise.allSettled([
      queue.run(async () => {
        order.push(1);
        throw new Error("boom");
      }),
      queue.run(async () => order.push(2)),
      queue.run(async () => order.push(3)),
    ]);
    expect(order).toEqual([1, 2, 3]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
    expect(queue.active).toBe(0);
  });

  it("is what the shared runner goes through, with the host-wide cap", async () => {
    expect(gitSpawnQueue.cap).toBe(GIT_SPAWN_CAP);
    const before = gitSpawnQueue.started;
    const results = await Promise.all(Array.from({ length: 12 }, () => defaultGit.run(process.cwd(), ["--version"])));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(gitSpawnQueue.started - before).toBe(12);
    expect(gitSpawnQueue.maxRunning).toBeLessThanOrEqual(GIT_SPAWN_CAP);
  });
});
