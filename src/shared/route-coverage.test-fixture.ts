// Test helper for any server built on src/shared/router.ts: pins the route table and proves token gating by iterating
// it. Test-only (excluded from the build); never imported by production code.
import { expect } from "vitest";
import type { Router } from "./router.js";

/** The sorted table, one line per route: "METHOD pattern access". */
export function routeLines(router: Router): string[] {
  return router
    .describe()
    .map((r) => `${r.method} ${r.pattern} ${r.auth}`)
    .sort();
}

/** Fails when the table differs from `expected` (order ignored), naming added and removed routes. */
export function expectRouteTable(router: Router, expected: string[]): void {
  expect(routeLines(router)).toEqual([...expected].sort());
}

/**
 * Sends every non-`none` route a request with no credential and requires 401. Params are filled with "x"; a route
 * that answers anything else is named in the failure.
 */
export async function expectTokenGated(router: Router): Promise<void> {
  const open: string[] = [];
  for (const route of router.describe()) {
    if (route.auth === "none") {
      continue;
    }
    const path = route.pattern.replace(/:[A-Za-z0-9_]+/g, "x");
    const reply = await router.handle({ method: route.method, path, headers: {}, body: null });
    if (reply.status !== 401) {
      open.push(`${route.method} ${route.pattern} answered ${reply.status}`);
    }
  }
  expect(open, "gated routes that answer without credentials").toEqual([]);
}
