import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { routeLines } from "../../shared/route-coverage.test-fixture.js";
import { HookIngressServer } from "../hook-ingress.js";
import { buildControlTables } from "./tables.js";

/**
 * Route coverage for HookIngress (spec 04, slice 04.6), like `native/route-coverage.test.ts`: every route the ingress
 * answers is listed here, the router tables and the few branches that stay in the ladder, each with its reason. It fails
 * when a table serves a route that is not listed, when a listed route is gone, and when the ladder in `hook-ingress.ts`
 * gains a branch this file does not know, so a route cannot be added without being listed and token-gated.
 */

// Every route the control tables serve, "METHOD pattern access" (a handler answers its own 405 for any other method).
const TABLE_ROUTES = [
  // remote.ts
  "POST /control/remote/account/link token",
  "POST /control/remote/account/settings token",
  "GET /control/remote/account/avatar token",
  "GET /control/remote/account token",
  "POST /control/remote/account/unlink token",
  "GET /control/remote/status token",
  "GET /control/remote/status/:device token",
  "POST /control/remote/approve token",
  "POST /control/remote/approve/:device token",
  "POST /control/remote/reject token",
  "POST /control/remote/reject/:device token",
  "POST /control/remote/revoke token",
  "POST /control/remote/revoke/:device token",
  "POST /control/remote/reset token",
  "POST /control/remote/reset/:device token",
  // cloud.ts
  "GET /control/cloud token",
  "POST /control/cloud token",
  "GET /control/cloud/:first token",
  "POST /control/cloud/:first token",
  "GET /control/cloud/:first/:second token",
  "POST /control/cloud/:first/:second token",
  // chats.ts
  "GET /control/workspaces token",
  "POST /control/chats token",
  "GET /control/workspace-repos token",
  "POST /control/workspace-action token",
  "GET /control/models token",
  // flags.ts
  "GET /control/flags token",
  // power.ts
  "GET /control/power/rule token",
  "POST /control/power token",
  "GET /control/heat/fan-rule token",
  "GET /control/keep-awake/lid-rule token",
  "POST /control/keep-awake token",
  // hooks.ts
  "GET /control/hooks token",
  "POST /control/hooks/install token",
  "POST /control/hooks/uninstall token",
  // machine.ts
  "POST /control/hotspot token",
  "GET /control/hands/grants token",
  // usage.ts
  "POST /control/usage/claude-refresh token",
  // settings.ts
  "GET /control/claude-accounts token",
  "POST /control/claude-accounts token",
  "GET /control/notify token",
  "POST /control/notify token",
  "GET /control/send-default token",
  "POST /control/send-default token",
  "GET /control/presets token",
  "POST /control/presets token",
  // voice.ts
  "POST /control/voice/preview token",
  "GET /control/voice/natural/setup token",
  "POST /control/voice/natural/setup token",
  "POST /control/voice/natural/remove token",
  "GET /control/voice/busy token",
  "GET /control/voice/calls token",
  "GET /control/voice/gateway token",
  "POST /control/voice/gateway/pair token",
  "POST /control/voice/gateway/approve token",
  "POST /control/voice/gateway/claim token",
  "POST /control/voice/gateway/update token",
  "POST /control/voice/gateway/check token",
  "GET /control/voice token",
  "POST /control/voice token",
  // channels.ts
  "POST /control/telegram/avatar token",
  "GET /control/cliq/handlers token",
  "POST /control/cliq/handlers/regenerate token",
  "POST /control/cliq/handlers/retry token",
  "GET /control/cliq/mirror token",
  "POST /control/cliq/mirror/check token",
  "POST /control/cliq/mirror/bind token",
  "POST /control/cliq/mirror/unbind token",
  "GET /control/cliq/wizard token",
  "POST /control/cliq/wizard/start token",
  "POST /control/cliq/wizard/host token",
  "POST /control/cliq/wizard/bot token",
  "POST /control/cliq/wizard/bot-settings token",
  "POST /control/cliq/wizard/connection token",
  "POST /control/cliq/wizard/token token",
  "POST /control/cliq/wizard/owner token",
  "POST /control/cliq/wizard/pond/link token",
  "POST /control/cliq/wizard/pond/unlink token",
  "POST /control/cliq/wizard/disconnect token",
  "POST /control/cliq/wizard/ponds/skip token",
  "POST /control/cliq/wizard/check token",
  "GET /control/cliq/pond token",
  "POST /control/cliq/pond/link token",
  "POST /control/cliq/pond/pause token",
  "POST /control/cliq/pond/unlink token",
  "POST /control/cliq/pond/repair token",
  "GET /control/cliq/links token",
  "POST /control/cliq/links/unlink token",
  "GET /control/channels token",
  "GET /control/telegram/candidates token",
  "POST /control/telegram/test token",
  // session-detail.ts
  "GET /control/session/:id/subagent/:task/activity token",
  "GET /control/session/:id/queue token",
  "POST /control/session/:id/queue/:message/promote token",
  "POST /control/session/:id/queue/:message/cancel token",
  "POST /control/session/:id/project token",
  "POST /control/session/:id/archive token",
  "GET /control/session/:id/changes token",
  "GET /control/session/:id/changes/file token",
  // session.ts
  "GET /control/session/:id/message token",
  "GET /control/session/:id/activity token",
  "GET /control/session/:id/question token",
  "GET /control/session/:id/transcript token",
  "POST /control/session/:id/reply token",
  "POST /control/session/:id/answer token",
  "POST /control/session/:id/stop token",
  "POST /control/session/:id/setup token",
  "POST /control/session/:id/pr token",
  "POST /control/session/:id/stop-retrying token",
];

// Every top-level branch of the ladder (`handle`, then `handleControl`), in source order, with why it did not move to a
// table. A new branch fails until it is added here. `serves` is what it answers (none for a guard).
const LADDER_BRANCHES: Array<{ condition: string; serves: string; why: string }> = [
  {
    condition: `request.method === "GET" && (request.url === "/state" || request.url?.startsWith("/state?"))`,
    serves: "GET /state (no token, loopback only)",
    why: "open on purpose and long-polls (`?wait=<etag>`), a stream a one-shot handler cannot be",
  },
  {
    condition: `request.url?.startsWith("/control/")`,
    serves: "every /control/ route",
    why: "the hand-off to `handleControl`: token gate, 503 without a control, the tables, the add-on routes",
  },
  {
    condition: `request.method !== "POST" || !request.url?.startsWith("/hook")`,
    serves: "404 for anything that is not a hook",
    why: "a guard",
  },
  {
    condition: `!provided || !safeEquals(provided, this.token)`,
    serves: "403 for a hook without the token",
    why: "a guard: hooks must never block, so the ack comes before any parse",
  },
  { condition: `!agent`, serves: "400 unknown agent", why: "a guard on `POST /hook`" },
  {
    condition: `this.options.acceptEvents && !this.options.acceptEvents()`,
    serves: "200 ok while no external add-on is on",
    why: "`POST /hook`: acknowledged and dropped, never an error to somebody's agent",
  },
  {
    condition: `!provided || !this.token || !safeEquals(provided, this.token)`,
    serves: "403 forbidden for every /control/ route",
    why: "the one token gate, before any table, so a stranger learns nothing about a route",
  },
  { condition: `!control`, serves: "503 control unavailable", why: "a guard: nothing is wired yet" },
  {
    condition: `addonMatches.length > 0`,
    serves: "ANY /control/<add-on path> token",
    why: "registered by add-ons at run time, with `:params` and each add-on's own methods: a static table cannot list them",
  },
];

/** The conditions of the ladder's top-level `if` branches in `handle` and `handleControl`, whitespace collapsed. */
function ladderConditions(): string[] {
  const source = fs.readFileSync(new URL("../hook-ingress.ts", import.meta.url), "utf8");
  const start = source.indexOf("  private handle(");
  const end = source.indexOf("  private readonly stateWaiters");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const found: string[] = [];
  for (const m of source.slice(start, end).matchAll(/^ {4}if \((.*)\) \{$|^ {4}if \(\n([\s\S]*?)\n {4}\) \{$/gm)) {
    found.push((m[1] ?? m[2] ?? "").replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim());
  }
  return found;
}

let server: HookIngressServer;
let port = 0;
let token = "";
let dir = "";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const found = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(found));
    });
  });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ingress-coverage-"));
  port = await freePort();
  server = new HookIngressServer({ port, tokenPath: path.join(dir, "hook-token"), onEvent: () => undefined });
  server.setControl({ sessionMessage: () => null, reply: () => Promise.resolve(null) });
  await server.start();
  token = fs.readFileSync(path.join(dir, "hook-token"), "utf8").trim();
});

afterAll(async () => {
  await server.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

const PARAMS: Record<string, string> = {
  id: "s1",
  device: "d1",
  task: "abcdefgh",
  message: "m1",
  first: "a",
  second: "b",
};

async function ask(route: string, withToken: boolean): Promise<{ status: number; text: string; cors: boolean }> {
  const [method, pattern] = route.split(" ") as [string, string];
  const url = pattern.replace(/:([a-z]+)/g, (_all, name: string) => PARAMS[name] ?? "x");
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    headers: withToken ? { "x-squeak-token": token } : {},
    ...(method === "POST" ? { body: "{}" } : {}),
  });
  let cors = false;
  res.headers.forEach((_value, name) => {
    if (name.startsWith("access-control-")) cors = true;
  });
  return { status: res.status, text: await res.text(), cors };
}

describe("HookIngress route coverage", () => {
  const tables = buildControlTables({ token: () => "t", control: () => null });
  const all = [...tables.beforeAddons, ...tables.afterAddons];

  it("lists every route the control tables serve, and nothing they do not", () => {
    const served = all.flatMap((table) => routeLines(table.router));
    expect(served.sort()).toEqual([...TABLE_ROUTES].sort());
    expect(new Set(served).size, "a route is registered twice").toBe(served.length);
  });

  it("gates every listed route behind the token and none answers a CORS header", () => {
    for (const route of TABLE_ROUTES) expect(route.endsWith(" token"), route).toBe(true);
  });

  it("refuses every listed route without the token with 403 forbidden and no CORS header", async () => {
    const open: string[] = [];
    for (const route of TABLE_ROUTES) {
      const answer = await ask(route, false);
      if (answer.status !== 403 || answer.text !== "forbidden" || answer.cors) {
        open.push(`${route} answered ${answer.status} ${answer.text}${answer.cors ? " with CORS" : ""}`);
      }
    }
    expect(open).toEqual([]);
  });

  it("serves every listed route with the token: none falls through to the ladder's not found", async () => {
    const lost: string[] = [];
    for (const route of TABLE_ROUTES) {
      const answer = await ask(route, true);
      if ((answer.status === 404 && answer.text === "not found") || answer.cors) lost.push(route);
    }
    expect(lost).toEqual([]);
  });

  it("knows every branch left in the ladder, each with its reason", () => {
    expect(
      ladderConditions(),
      "a ladder branch was added or changed: list it in ingress-route-coverage.test.ts, with why it is not a table",
    ).toEqual(LADDER_BRANCHES.map((branch) => branch.condition));
    for (const branch of LADDER_BRANCHES) expect(branch.why, branch.condition).toBeTruthy();
  });

  it("asks the tables before the add-on routes and the rest after them, then answers 404", () => {
    const source = fs.readFileSync(new URL("../hook-ingress.ts", import.meta.url), "utf8");
    const before = source.indexOf("this.tables.beforeAddons");
    const addons = source.indexOf("const addonMatches");
    const after = source.indexOf("this.tables.afterAddons");
    const notFound = source.indexOf('respond(response, 404, "not found")', after);
    expect(before).toBeGreaterThan(0);
    expect(addons).toBeGreaterThan(before);
    expect(after).toBeGreaterThan(addons);
    expect(notFound).toBeGreaterThan(after);
    expect(source.match(/this\.tables\.beforeAddons/g)).toHaveLength(1);
    expect(source.match(/this\.tables\.afterAddons/g)).toHaveLength(1);
  });

  it("answers 500 `internal error`, not a crash, when a moved route's dependency throws at once", async () => {
    const thrower = (): never => {
      throw new Error("secret detail");
    };
    server.setControl({
      sessionMessage: () => null,
      reply: () => Promise.resolve(null),
      flags: thrower,
      notify: { read: thrower, apply: thrower },
      projectCorrection: thrower,
    });
    try {
      for (const route of [
        "GET /control/flags",
        "GET /control/notify",
        "POST /control/notify",
        "POST /control/session/:id/project",
      ]) {
        const answer = await ask(route, true);
        expect([answer.status, answer.text], route).toEqual([500, "internal error"]);
      }
    } finally {
      server.setControl({ sessionMessage: () => null, reply: () => Promise.resolve(null) });
    }
  });

  it("keeps the interface deleted: no source file names IngressControl", () => {
    const here = new URL(".", import.meta.url);
    for (const file of fs.readdirSync(here)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      expect(fs.readFileSync(new URL(file, here), "utf8"), file).not.toMatch(/\bIngressControl\b/);
    }
    expect(fs.readFileSync(new URL("../hook-ingress.ts", import.meta.url), "utf8")).not.toMatch(/\bIngressControl\b/);
  });
});
