import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NATIVE_ROUTES, type ListedRoute } from "./routes/route-list.test-fixture.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

/**
 * Route coverage (spec 04, slice 04.4): every route the NativeServer answers is listed in
 * `routes/route-list.test-fixture.ts`, the router's table and the ladder routes that stay. This test fails when the
 * router serves a route that is not listed, when a listed router route is gone, and when the ladder in `server.ts`
 * gains a branch this file does not know, so a route cannot be added without being listed and token-gated.
 */

// Every top-level branch of the ladder (`NativeServer.route`), in source order: its condition, and the routes it serves
// (none for a guard, which only answers for forms no route serves). A new branch fails until it is added here AND to
// the list in the fixture.
const LADDER_BRANCHES: Array<{ condition: string; serves: string[] }> = [
  {
    condition: `area === "sessions" && id && sub === "ducklings" && parts.length === 6 && parts[5] === "stop"`,
    serves: [],
  },
  {
    condition: `area === "projects" && id && sub === "ducks" && parts.length === 4 && !store.getProject(id)`,
    serves: [],
  },
  {
    condition: `area === "sessions" && id && sub === "interrupt" && method === "POST"`,
    serves: ["POST /native/sessions/:id/interrupt/** token"],
  },
  {
    condition: `area === "sessions" && id && sub === "mode" && method === "POST"`,
    serves: ["POST /native/sessions/:id/mode/** token"],
  },
  { condition: `area === "sessions" && id && sub === "comments" && !store.getSession(id)`, serves: [] },
  {
    condition: `area === "sessions" && id && sub === "stream" && method === "GET"`,
    serves: ["GET /native/sessions/:id/stream/** token"],
  },
  {
    condition: `area === "projects" && id && id !== "clone" && (sub === "prefs" || sub === "icon") && parts.length === 4`,
    serves: ["GET /native/projects/:id/icon token", "PUT /native/projects/:id/icon token"],
  },
  {
    condition: `area === "projects" && id && sub === "room" && parts[4] === "attachments" && parts.length === 6`,
    serves: ["GET /native/projects/:id/room/attachments/:attachment token"],
  },
  {
    condition: `area === "projects" && id && sub === "room" && parts[4] === "tasks" && parts.length === 6`,
    serves: [],
  },
  {
    condition: `area === "projects" && id && sub === "room" && (parts.length === 4 || parts.length === 5)`,
    serves: ["GET /native/projects/:id/room/stream token"],
  },
  {
    condition: `area === "show-requests" && id === "stream" && parts.length === 3 && method === "GET"`,
    serves: ["GET /native/show-requests/stream token"],
  },
  {
    condition: `area === "repo-events" && id === "stream" && parts.length === 3 && method === "GET"`,
    serves: ["GET /native/repo-events/stream token"],
  },
  {
    condition: `area === "projects" && id && sub === "artifacts" && parts[4] === "stream" && parts.length === 5 && method === "GET"`,
    serves: ["GET /native/projects/:id/artifacts/stream token"],
  },
  {
    condition: `area === "projects" && id && (sub === "notebook" || sub === "canvases") && parts.length === 4`,
    serves: [],
  },
  {
    condition: `area === "canvases" && id === "stream" && parts.length === 3 && method === "GET"`,
    serves: ["GET /native/canvases/stream token"],
  },
  {
    condition: `area === "projects" && id && sub === "workspaces" && method === "GET"`,
    serves: ["GET /native/projects/:id/workspaces/** token"],
  },
  {
    condition: `area === "projects" && id && sub === "workspaces" && method === "POST"`,
    serves: ["POST /native/projects/:id/workspaces/** token"],
  },
  { condition: `area === "projects" && id && sub === "settings" && parts.length === 4`, serves: [] },
  { condition: `area === "workspaces" && id`, serves: [] },
  { condition: `mount && parts[1] === "ponds"`, serves: ["ANY /native/ponds/** token"] },
];

/** The conditions of the ladder's top-level `if` branches, read from `server.ts`, whitespace collapsed. */
function ladderConditions(): string[] {
  const source = fs.readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  const start = source.indexOf("  private async route(");
  const end = source.indexOf("  private async createSession(");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const body = source.slice(start, end);
  const found: string[] = [];
  for (const m of body.matchAll(/^ {4}if \((.*)\) \{$|^ {4}if \(\n([\s\S]*?)\n {4}\) \{$/gm)) {
    found.push((m[1] ?? m[2] ?? "").replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim());
  }
  return found;
}

let dir: string;
let server: NativeServer;
let host: SessionHost;
let port: number;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-cover-"));
  const store = new NativeStore(":memory:");
  host = new SessionHost({ store, runnerFactory: () => ({}) as never });
  server = new NativeServer({
    host,
    store,
    workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
    tokenPath: path.join(dir, "hook-token"),
    port: 0,
    routines: false,
    supportDir: dir,
    commandsHome: dir,
  });
  port = await server.start();
});

afterAll(async () => {
  await server.stop();
  await host.stop();
});

function status(method: string, url: string): Promise<{ status: number; cors: boolean }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: url, method }, (res) => {
      res.resume();
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          cors: Object.keys(res.headers).some((h) => h.startsWith("access-control-")),
        }),
      );
    });
    r.on("error", reject);
    r.end();
  });
}

const lines = (via: ListedRoute["via"]): string[] => NATIVE_ROUTES.filter((r) => r.via === via).map((r) => r.route);

describe("NativeServer route coverage", () => {
  it("lists every route the router serves, and nothing it does not", () => {
    const served = server.routeTable().map((r) => `${r.method} ${r.pattern} ${r.auth}`);
    expect(served.sort()).toEqual(lines("router").sort());
  });

  it("knows every branch of the ladder, and the routes each serves are the listed ladder routes", () => {
    expect(
      ladderConditions(),
      "a ladder branch was added or changed: list it in route-coverage.test.ts and the fixture",
    ).toEqual(LADDER_BRANCHES.map((b) => b.condition));
    const served = LADDER_BRANCHES.flatMap((b) => b.serves).filter((r) => !r.startsWith("POST /mcp"));
    expect(served.sort()).toEqual(
      lines("ladder")
        .filter((r) => !r.startsWith("POST /mcp"))
        .sort(),
    );
  });

  it("knows the MCP entry in handle, the only route that is not token-gated by the control token", () => {
    const source = fs.readFileSync(new URL("./server.ts", import.meta.url), "utf8");
    expect(source.match(/\^\\\/mcp\\\//g)).toHaveLength(1);
    expect(lines("ladder").filter((r) => r.includes(" bearer"))).toEqual(["POST /mcp/:session bearer"]);
  });

  it("gives every listed route one entry, with a reason for each ladder route", () => {
    const all = NATIVE_ROUTES.map((r) => r.route);
    expect(new Set(all).size).toBe(all.length);
    for (const r of NATIVE_ROUTES) if (r.via === "ladder") expect(r.why, r.route).toBeTruthy();
  });

  it("refuses every listed route without its credential, with no CORS header", async () => {
    const open: string[] = [];
    for (const { route } of NATIVE_ROUTES) {
      const [method, pattern, access] = route.split(" ") as [string, string, string];
      const url = pattern.replace(/\/\*\*$/, "/x/y").replace(/:[A-Za-z0-9_]+/g, "x");
      const reply = await status(method === "ANY" ? "GET" : method, url);
      if (reply.status !== 401 || reply.cors)
        open.push(`${route} answered ${reply.status}${reply.cors ? " with CORS" : ""}`);
      expect(access === "token" || access === "bearer").toBe(true);
    }
    expect(open).toEqual([]);
  });
});
