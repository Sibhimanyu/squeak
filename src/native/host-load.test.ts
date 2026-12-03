import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { driveMacs, formatReport, startHost, type RunningHost } from "./host-load-driver.test-fixture.js";
import { buildLoadFixture, TEST_SIZE, type LoadFixture } from "./host-load.test-fixture.js";

// The real `squeak host` (a child process) on a fixture store of real git repos in a temp dir, under the Mac's poll mix
// replayed 6x faster. The budgets are generous on purpose (a busy CI box is several times slower than the owner's Mac):
// they catch the regression that matters, a synchronous call that freezes the loop for seconds, not a slow afternoon.
// Run `npx tsx scripts/host-load.ts` for the full-size numbers.
const BUDGET = {
  /** Event-loop delay while polled, ms. The owner's host stalled for seconds; a healthy one stays in tens. */
  loopP99Ms: 750,
  loopMaxMs: 4_000,
  /** Start-up: nothing may hold the loop for as long as the old synchronous stream check did (~14 s at 120 streams). */
  startupMaxMs: 6_000,
  /** The routes the Mac polls every 2 to 15 s and that never wait on git. */
  cheapRouteP95Ms: 2_500,
};
const CHEAP = [
  "GET /native/sessions",
  "GET /native/directory",
  "GET /native/pond-streams",
  "GET /native/projects/:id/ducks",
];

let fixtureDir = "";
let host: RunningHost | undefined;
afterAll(async () => {
  await host?.stop();
  if (fixtureDir) fs.rmSync(fixtureDir, { recursive: true, force: true });
});

describe("the session host under the Mac's poll mix", () => {
  it("keeps the event loop and the cheap routes inside their budgets", async () => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-load-test-"));
    const fixture: LoadFixture = buildLoadFixture(fixtureDir, TEST_SIZE);
    host = await startHost({ fixture });
    const report = await driveMacs(host, fixture, { macs: 2, seconds: 15, speed: 6, extraBurstAtStart: true });
    const text = formatReport(report);
    console.log(text);

    expect(report.loop, text).not.toBeNull();
    expect(report.loop!.p99, text).toBeLessThan(BUDGET.loopP99Ms);
    expect(report.loop!.max, text).toBeLessThan(BUDGET.loopMaxMs);
    expect(report.loop!.startup?.max ?? 0, text).toBeLessThan(BUDGET.startupMaxMs);
    for (const route of CHEAP) {
      const stat = report.routes.find((r) => r.route === route);
      expect(stat, `${route} was not driven\n${text}`).toBeDefined();
      expect(stat!.errors, `${route} errored\n${text}`).toBe(0);
      expect(stat!.p95, `${route} p95\n${text}`).toBeLessThan(BUDGET.cheapRouteP95Ms);
    }
    // The poll mix itself is part of the contract: if the Mac starts asking much more often, this moves.
    expect(report.requestsPerMinutePerMac).toBeGreaterThan(20);
  }, 300_000);
});
