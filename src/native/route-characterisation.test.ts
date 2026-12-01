import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { GitHubAdapter } from "./git-pond.js";
import { SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

/**
 * Characterisation of the NativeServer's HTTP surface (spec 04, slice 04.2): every route in `route()`'s ladder with its
 * status without and with the token, plus the exact bytes of the sessions and ducks routes. Written against the ladder
 * and kept unchanged while the routes move into `routes/*`: it must stay green, so the move changes nothing on the wire.
 */

// [method, path with `{id}` for an id nothing has, send a `{}` JSON body, status with the token]
type Probe = [string, string, boolean, number];
const PROBES: Probe[] = [
  ["GET", "/native/search?q=x", false, 200],
  ["GET", "/native/commands", false, 200],
  ["GET", "/native/sessions/{id}/commands", false, 404],
  ["GET", "/native/disk-cleanup", false, 200],
  ["POST", "/native/disk-cleanup", true, 400],
  ["GET", "/native/sessions", false, 200],
  ["POST", "/native/sessions", true, 400],
  ["GET", "/native/sessions/{id}", false, 404],
  ["GET", "/native/sessions/{id}/ducklings/d1", false, 404],
  ["POST", "/native/sessions/{id}/ducklings/d1/stop", true, 404],
  ["GET", "/native/sessions/{id}/messages", false, 404],
  ["POST", "/native/sessions/{id}/messages", true, 400],
  ["GET", "/native/projects/{id}/ducks", false, 404],
  ["POST", "/native/projects/{id}/ducks", true, 404],
  ["GET", "/native/projects/{id}/changes", false, 404],
  ["PATCH", "/native/ducks/{id}", true, 404],
  ["DELETE", "/native/ducks/{id}", false, 404],
  ["POST", "/native/ducks/{id}/state", true, 404],
  ["POST", "/native/ducks/{id}/place", true, 404],
  ["POST", "/native/sessions/{id}/recover-stream", true, 404],
  ["PATCH", "/native/sessions/{id}/duck", true, 404],
  ["POST", "/native/sessions/{id}/state", true, 404],
  ["GET", "/native/sessions/{id}/timeline", false, 404],
  ["GET", "/native/sessions/{id}/turns/t1", false, 404],
  ["GET", "/native/focus", false, 200],
  ["POST", "/native/focus", true, 400],
  ["POST", "/native/sessions/{id}/warm", true, 404],
  ["POST", "/native/sessions/{id}/keep-waiting", true, 404],
  ["POST", "/native/sessions/{id}/interrupt", true, 404],
  ["POST", "/native/sessions/{id}/compact", true, 404],
  ["POST", "/native/sessions/{id}/dismiss-error", true, 404],
  ["POST", "/native/sessions/{id}/retry", true, 404],
  ["POST", "/native/sessions/{id}/handoff-draft", true, 404],
  ["POST", "/native/sessions/{id}/handoff", true, 400],
  ["POST", "/native/sessions/{id}/mode", true, 400],
  ["POST", "/native/sessions/{id}/title", true, 404],
  ["POST", "/native/sessions/{id}/archive", true, 404],
  ["POST", "/native/sessions/{id}/unarchive", true, 404],
  ["POST", "/native/sessions/{id}/model", true, 400],
  ["GET", "/native/sessions/{id}/requests", false, 404],
  ["GET", "/native/sessions/{id}/comments", false, 404],
  ["POST", "/native/sessions/{id}/comments", true, 404],
  ["POST", "/native/sessions/{id}/comments/c1/resolve", true, 404],
  ["GET", "/native/sessions/{id}/rules", false, 404],
  ["DELETE", "/native/sessions/{id}/rules/r1", false, 404],
  ["GET", "/native/sessions/{id}/pending", false, 404],
  ["DELETE", "/native/sessions/{id}/pending/q1", false, 404],
  ["PATCH", "/native/sessions/{id}/pending/q1", true, 400],
  ["POST", "/native/sessions/{id}/pending/q1/steer", true, 404],
  ["POST", "/native/sessions/{id}/pending/q1/send-now", true, 404],
  ["GET", "/native/sessions/{id}/queue", false, 404],
  ["DELETE", "/native/sessions/{id}/queue/q1", false, 404],
  ["PATCH", "/native/sessions/{id}/queue/q1", true, 400],
  ["POST", "/native/sessions/{id}/queue/q1/steer", true, 404],
  ["GET", "/native/sessions/{id}/turns", false, 404],
  ["POST", "/native/sessions/{id}/revert", true, 400],
  ["POST", "/native/sessions/{id}/fork", true, 404],
  ["POST", "/native/sessions/{id}/edit", true, 400],
  ["GET", "/native/sessions/{id}/git", false, 404],
  ["POST", "/native/sessions/{id}/actions/merge", true, 400],
  ["POST", "/native/sessions/{id}/actions/commit", true, 404],
  ["GET", "/native/sessions/{id}/stream", false, 404],
  ["POST", "/native/requests/{id}", true, 400],
  ["GET", "/native/projects", false, 200],
  ["POST", "/native/projects", true, 400],
  ["GET", "/native/pond-streams", false, 200],
  ["GET", "/native/directory", false, 200],
  ["GET", "/native/agent-settings", false, 200],
  ["PUT", "/native/agent-settings", true, 200],
  ["GET", "/native/pond-order", false, 200],
  ["PUT", "/native/pond-order", true, 400],
  ["GET", "/native/labels", false, 200],
  ["PATCH", "/native/projects/{id}/prefs", true, 400],
  ["GET", "/native/projects/{id}/icon", false, 404],
  ["PUT", "/native/projects/{id}/icon", true, 400],
  ["DELETE", "/native/projects/{id}/icon", false, 200],
  ["DELETE", "/native/projects/{id}", false, 404],
  ["GET", "/native/projects/{id}/history", false, 404],
  ["POST", "/native/projects/{id}/history", true, 404],
  ["GET", "/native/github/status", false, 200],
  ["POST", "/native/projects/{id}/git-pond", true, 404],
  ["GET", "/native/projects/{id}/room/attachments/a1", false, 404],
  ["POST", "/native/projects/{id}/room/tasks", true, 404],
  ["POST", "/native/projects/{id}/room/tasks/t1", true, 404],
  ["GET", "/native/projects/{id}/room/moments", false, 404],
  ["GET", "/native/projects/{id}/room", false, 404],
  ["POST", "/native/projects/{id}/room", true, 404],
  ["GET", "/native/projects/{id}/room/stream", false, 404],
  ["GET", "/native/projects/{id}/threads", false, 404],
  ["GET", "/native/show-requests/stream", false, 200],
  ["POST", "/native/show-requests/{id}/ack", true, 200],
  ["GET", "/native/projects/{id}/artifacts/stream", false, 404],
  ["GET", "/native/projects/{id}/artifacts", false, 404],
  ["GET", "/native/projects/{id}/roles", false, 404],
  ["GET", "/native/projects/{id}/notebook", false, 404],
  ["PUT", "/native/projects/{id}/notebook", true, 404],
  ["GET", "/native/projects/{id}/canvases", false, 404],
  ["POST", "/native/projects/{id}/canvases", true, 404],
  ["GET", "/native/canvases/stream", false, 400],
  ["PUT", "/native/canvases/artboard", true, 400],
  ["POST", "/native/canvases/manage", true, 400],
  ["GET", "/native/canvases", false, 400],
  ["GET", "/native/projects/{id}/workspaces", false, 200],
  ["POST", "/native/projects/{id}/workspaces", true, 400],
  ["GET", "/native/projects/{id}/branches", false, 400],
  ["GET", "/native/projects/{id}/pulls", false, 400],
  ["GET", "/native/projects/{id}/issues", false, 400],
  ["POST", "/native/projects/clone", true, 400],
  ["GET", "/native/projects/{id}/suggest-stream", false, 404],
  ["GET", "/native/projects/{id}/backlog", false, 404],
  ["POST", "/native/projects/{id}/backlog", true, 404],
  ["GET", "/native/projects/{id}/routines", false, 404],
  ["POST", "/native/projects/{id}/routines", true, 404],
  ["DELETE", "/native/backlog/{id}", false, 404],
  ["POST", "/native/backlog/{id}/start", true, 404],
  ["PATCH", "/native/routines/{id}", true, 404],
  ["DELETE", "/native/routines/{id}", false, 404],
  ["POST", "/native/routines/{id}/run", true, 404],
  ["GET", "/native/projects/{id}/settings", false, 404],
  ["PATCH", "/native/projects/{id}/settings", true, 404],
  ["GET", "/native/workspaces/{id}/log", false, 404],
  ["GET", "/native/workspaces/{id}/changes", false, 404],
  ["GET", "/native/workspaces/{id}/changes/file", false, 404],
  ["GET", "/native/workspaces/{id}/git", false, 404],
  ["POST", "/native/workspaces/{id}/actions/commit", true, 404],
  ["POST", "/native/workspaces/{id}/actions/merge", true, 404],
  ["GET", "/native/workspaces/{id}/run", false, 404],
  ["POST", "/native/workspaces/{id}/run", true, 404],
  ["POST", "/native/workspaces/{id}/archive", true, 404],
  ["POST", "/native/workspaces/{id}/delete-branch", true, 404],
  ["GET", "/native/ponds/x", false, 404],
  ["GET", "/native/unknown", false, 404],
  ["GET", "/elsewhere", false, 404],
];

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

let dir: string;
let server: NativeServer;
let store: NativeStore;
let host: SessionHost;
let port: number;
let token: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-char-"));
  store = new NativeStore(":memory:");
  host = new SessionHost({
    store,
    runnerFactory: () =>
      ({
        canSteer: false,
        send: async () => {},
        steer: async () => false,
        interrupt: async () => {},
        setPermissionMode: async () => {},
        close: async () => {},
      }) as never,
  });
  const tokenPath = path.join(dir, "hook-token");
  const github = {
    status: async () => ({ ok: false, reason: "not signed in" }),
    visibility: async () => undefined,
  } as unknown as GitHubAdapter;
  server = new NativeServer({
    host,
    store,
    workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
    tokenPath,
    port: 0,
    routines: false,
    supportDir: dir,
    commandsHome: dir,
    github,
  });
  port = await server.start();
  token = fs.readFileSync(tokenPath, "utf8").trim();
});

afterAll(async () => {
  await server.stop();
  await host.stop();
});

function send(
  method: string,
  url: string,
  opts: { token?: string | null; body?: string; type?: string | null; headersOnly?: boolean } = {},
): Promise<Reply> {
  const useToken = opts.token === undefined ? token : opts.token;
  const headers: Record<string, string> = {};
  if (useToken) headers["x-squeak-token"] = useToken;
  if (opts.body !== undefined && opts.type !== null) headers["content-type"] = opts.type ?? "application/json";
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: url, method, headers }, (res) => {
      if (opts.headersOnly) {
        // A live stream never ends: its status line and headers are the answer.
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: "" });
        r.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString() }),
      );
    });
    r.on("error", reject);
    r.end(opts.body);
  });
}

describe("NativeServer route ladder", () => {
  it("lists every probe once", () => {
    const keys = PROBES.map(([m, p]) => `${m} ${p}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(PROBES.map((p) => [`${p[0]} ${p[1]}`, p] as const))(
    "%s: 401 without the token, the pinned status with it",
    async (_name, probe) => {
      const [method, pattern, withBody, expected] = probe;
      const url = pattern.replaceAll("{id}", "nope");
      const body = withBody ? { body: "{}" } : {};
      const anon = await send(method, url, { token: null, ...body });
      expect(anon.status).toBe(401);
      expect(anon.text).toBe("");
      expect(anon.headers["access-control-allow-origin"]).toBeUndefined();
      const authed = await send(method, url, { ...body, headersOnly: url.endsWith("/show-requests/stream") });
      expect(authed.status, authed.text).toBe(expected);
      expect(authed.headers["access-control-allow-origin"]).toBeUndefined();
    },
  );
});

// Every sessions and ducks path (and its odd forms) with each method, against ids nothing has: "status body" per method
// in the order GET POST PUT PATCH DELETE HEAD. Pins what the ladder answers to a method it does not serve, to extra
// segments, trailing and doubled slashes, so the table that replaces it answers the same.
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
const MATRIX: Array<[string, string[]]> = [
  [
    "/native/sessions",
    [
      '200 {"sessions":[]}',
      '400 {"error":"agent must be claude or codex"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/",
    [
      '200 {"sessions":[]}',
      '400 {"error":"agent must be claude or codex"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native//sessions",
    [
      '200 {"sessions":[]}',
      '400 {"error":"agent must be claude or codex"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/commands",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/commands/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/ducklings/d1",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/ducklings/d1/stop",
    [
      '405 {"error":"POST only"}',
      '404 {"error":"no such session"}',
      '405 {"error":"POST only"}',
      '405 {"error":"POST only"}',
      '405 {"error":"POST only"}',
      "405",
    ],
  ],
  [
    "/native/sessions/{id}/ducklings/d1/stop/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/messages",
    [
      '404 {"error":"no such session"}',
      '400 {"error":"text is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/messages/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/recover-stream",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/duck",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/state",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/timeline",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/turns",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/turns/t1",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/turns/t1/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/warm",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/keep-waiting",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/interrupt",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/interrupt/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/compact",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/dismiss-error",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/retry",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/handoff-draft",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/handoff",
    [
      '404 {"error":"not found"}',
      '400 {"error":"summary is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/mode",
    [
      '404 {"error":"not found"}',
      '400 {"error":"permissionMode is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/mode/extra",
    [
      '404 {"error":"not found"}',
      '400 {"error":"permissionMode is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/title",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/archive",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/unarchive",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/model",
    [
      '404 {"error":"not found"}',
      '400 {"error":"model is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/requests",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/comments",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/comments/c1",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/comments/c1/resolve",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      '404 {"error":"no such session"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/rules",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/rules/r1",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/rules/r1/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/pending",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/pending/q1",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '400 {"error":"text or held is required"}',
      '404 {"error":"no such session"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/pending/q1/steer",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/pending/q1/send-now",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/pending/q1/other",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/queue",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/queue/q1",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '400 {"error":"text is required"}',
      '404 {"error":"no such session"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/queue/q1/steer",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/queue/q1/other",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/revert",
    [
      '404 {"error":"not found"}',
      '400 {"error":"turn is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/fork",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/edit",
    [
      '404 {"error":"not found"}',
      '400 {"error":"turn is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/git",
    [
      '404 {"error":"No such session."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/actions",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/actions/merge",
    [
      '404 {"error":"not found"}',
      '400 {"error":"Merging needs confirm: true."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/actions/commit",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such action"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/{id}/stream",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/sessions/%6Eope",
    [
      '404 {"error":"no such session"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{id}/ducks",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
  ],
  [
    "/native/projects/{id}/ducks/",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
  ],
  [
    "/native/projects/{id}/ducks/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/ducks",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/ducks/{id}",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"no such duck"}',
      '404 {"error":"no such duck"}',
      "404",
    ],
  ],
  [
    "/native/ducks/{id}/",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"no such duck"}',
      '404 {"error":"no such duck"}',
      "404",
    ],
  ],
  [
    "/native/ducks/{id}/state",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such duck"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/ducks/{id}/place",
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such duck"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/ducks/{id}/other",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
];

describe("NativeServer sessions and ducks routes, every method on every path", () => {
  it.each(MATRIX.map((m) => [m[0], m[1]] as const))("%s", async (pattern, expected) => {
    const url = pattern.replaceAll("{id}", "nope");
    const got: string[] = [];
    for (const method of METHODS) {
      const body = method === "POST" || method === "PUT" || method === "PATCH" ? { body: "{}" } : {};
      const r = await send(method, url, body);
      got.push(`${r.status} ${r.text}`.trim());
    }
    expect(got).toEqual(expected);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are read loosely in tests */
describe("NativeServer sessions and ducks routes, bodies and headers", () => {
  const json = async (
    method: string,
    url: string,
    body?: unknown,
  ): Promise<{ status: number; body: any; r: Reply }> => {
    const r = await send(method, url, body === undefined ? {} : { body: JSON.stringify(body) });
    return { status: r.status, body: r.text ? JSON.parse(r.text) : null, r };
  };
  const root = (): string => {
    const d = fs.mkdtempSync(path.join(dir, "root-"));
    return d;
  };
  const seed = () => {
    const project = store.createProject({ name: "app", rootPath: root(), defaultBranch: "main", kind: "folder" });
    const session = store.createSession({
      cwd: project.rootPath,
      agent: "claude",
      model: "m",
      permissionMode: "default",
    });
    return { project, session };
  };

  it("answers JSON with exactly content-type application/json and no cache or CORS header", async () => {
    const { session } = seed();
    const { r } = await json("GET", `/native/sessions/${session.id}/requests`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/json");
    expect(r.headers["cache-control"]).toBeUndefined();
    expect(Object.keys(r.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
  });

  it("answers an error as { error } JSON, status from HttpError", async () => {
    const r = await json("GET", "/native/sessions/nope");
    expect(r.status).toBe(404);
    expect(r.r.headers["content-type"]).toBe("application/json");
    expect(r.body).toEqual({ error: "no such session" });
  });

  it("lists and reads sessions, with trailing and doubled slashes tolerated", async () => {
    const { session } = seed();
    const list = await json("GET", "/native/sessions");
    expect(list.status).toBe(200);
    expect(list.body.sessions.map((s: any) => s.id)).toContain(session.id);
    for (const url of [
      `/native/sessions/${session.id}`,
      `/native/sessions/${session.id}/`,
      `/native//sessions//${session.id}`,
    ]) {
      const one = await json("GET", url);
      expect(one.status, url).toBe(200);
      expect(one.body.session.id).toBe(session.id);
    }
  });

  it("reads a session's lists and pages", async () => {
    const { session } = seed();
    const id = session.id;
    expect(await json("GET", `/native/sessions/${id}/messages`)).toMatchObject({ status: 200, body: { messages: [] } });
    expect(await json("GET", `/native/sessions/${id}/messages?before=latest`)).toMatchObject({
      status: 200,
      body: { messages: [] },
    });
    expect(await json("GET", `/native/sessions/${id}/messages?before=abc`)).toMatchObject({
      status: 400,
      body: { error: "before must be a number or latest" },
    });
    expect(await json("GET", `/native/sessions/${id}/requests`)).toMatchObject({ status: 200, body: { requests: [] } });
    expect(await json("GET", `/native/sessions/${id}/rules`)).toMatchObject({ status: 200, body: { rules: [] } });
    expect(await json("GET", `/native/sessions/${id}/pending`)).toMatchObject({ status: 200, body: { pending: [] } });
    expect(await json("GET", `/native/sessions/${id}/queue`)).toMatchObject({ status: 200, body: { queue: [] } });
    expect(await json("GET", `/native/sessions/${id}/turns`)).toMatchObject({ status: 200, body: { turns: [] } });
    expect(await json("GET", `/native/sessions/${id}/turns/t9`)).toMatchObject({
      status: 404,
      body: { error: "no such turn" },
    });
    expect(await json("GET", `/native/sessions/${id}/turns/%zz`)).toMatchObject({ status: 500 });
    const timeline = await json("GET", `/native/sessions/${id}/timeline`);
    expect(timeline.status).toBe(200);
    expect(Object.keys(timeline.body).sort()).toMatchInlineSnapshot(`
      [
        "events",
        "hasEarlier",
        "lastSeq",
      ]
    `);
    expect(await json("GET", `/native/sessions/${id}/timeline?since=x`)).toMatchObject({
      status: 400,
      body: { error: "since must be a number" },
    });
    const commands = await json("GET", `/native/sessions/${id}/commands`);
    expect(commands.status).toBe(200);
    expect(Array.isArray(commands.body.commands)).toBe(true);
    expect(await json("GET", `/native/sessions/${id}/comments`)).toMatchObject({
      status: 200,
      body: { comments: [] },
    });
  });

  it("refuses a body the ladder refuses, with the ladder's sentences", async () => {
    const { session } = seed();
    const url = `/native/sessions/${session.id}/messages`;
    const plain = await send("POST", url, { body: "{}", type: "text/plain" });
    expect([plain.status, JSON.parse(plain.text)]).toEqual([415, { error: "JSON only" }]);
    const bad = await send("POST", url, { body: "{nope" });
    expect([bad.status, JSON.parse(bad.text)]).toEqual([400, { error: "bad JSON" }]);
    const list = await send("POST", url, { body: "[]" });
    expect([list.status, JSON.parse(list.text)]).toEqual([400, { error: "expected a JSON object" }]);
    const big = await send("POST", url, { body: JSON.stringify({ text: "x".repeat(1024 * 1024 + 10) }) });
    expect(big.status).toBe(413);
    expect(JSON.parse(big.text)).toEqual({ error: "body too large" });
    const none = await send("POST", url, { body: "{}" });
    expect([none.status, JSON.parse(none.text)]).toEqual([400, { error: "text is required" }]);
  });

  it("sends, renames, opens and closes a chat", async () => {
    const { session } = seed();
    const id = session.id;
    const sent = await json("POST", `/native/sessions/${id}/messages`, { text: "hello", clientNonce: "n1" });
    expect(sent.status).toBe(200);
    expect(Object.keys(sent.body).sort()).toMatchInlineSnapshot(`
      [
        "queued",
      ]
    `);
    const title = await json("POST", `/native/sessions/${id}/title`, { title: "Renamed" });
    expect(title).toMatchObject({ status: 200, body: { ok: true, title: "Renamed" } });
    expect(await json("POST", `/native/sessions/${id}/title`, { title: "x", extra: 1 })).toMatchObject({
      status: 400,
      body: { error: "unknown key: extra" },
    });
    expect(await json("POST", `/native/sessions/${id}/state`, { open: "yes" })).toMatchObject({
      status: 400,
      body: { error: "open must be true or false" },
    });
    expect(await json("POST", `/native/sessions/${id}/state`, { open: false })).toMatchObject({
      status: 200,
      body: { open: false },
    });
    expect(await json("POST", `/native/sessions/${id}/archive`, { stop: "no" })).toMatchObject({
      status: 400,
      body: { error: "stop must be true or false" },
    });
    expect(await json("POST", `/native/sessions/${id}/unarchive`, {})).toMatchObject({
      status: 200,
      body: { ok: true, archived: false, open: true },
    });
    expect(await json("PATCH", `/native/sessions/${id}/duck`, {})).toMatchObject({
      status: 400,
      body: { error: "name or role is required" },
    });
    expect(await json("POST", `/native/sessions/${id}/revert`, { turn: 1, to: "middle" })).toMatchObject({
      status: 400,
      body: { error: "to must be start or end" },
    });
    expect(await json("POST", `/native/sessions/${id}/model`, { model: "m", effort: 3 })).toMatchObject({
      status: 400,
      body: { error: "effort must be a string or null" },
    });
    expect(await json("POST", `/native/sessions/${id}/comments`, { file: "a.ts", body: "hi", line: 3 })).toMatchObject({
      status: 201,
      body: { comment: { file: "a.ts", line: 3, body: "hi" } },
    });
    expect(await json("POST", `/native/sessions/${id}/comments`, { file: "a.ts" })).toMatchObject({
      status: 400,
      body: { error: "file, a line number from 1 and body are required" },
    });
    expect(await json("POST", `/native/sessions/${id}/actions/merge`, {})).toMatchObject({
      status: 400,
      body: { error: "Merging needs confirm: true." },
    });
    expect(await json("PATCH", `/native/sessions/${id}/pending/q1`, { held: "x" })).toMatchObject({
      status: 400,
      body: { error: "held must be a boolean" },
    });
  });

  it("makes, lists, edits, opens and deletes a Duck", async () => {
    const project = store.createProject({ name: "pond", rootPath: root(), defaultBranch: "main", kind: "folder" });
    const base = `/native/projects/${project.id}/ducks`;
    expect(await json("GET", base)).toMatchObject({ status: 200, body: { ducks: [] } });
    expect(await json("POST", base, { colour: "red" })).toMatchObject({
      status: 400,
      body: { error: "unknown key: colour" },
    });
    const made = await json("POST", base, { name: "Pip" });
    expect(made.status).toBe(201);
    const duckId: string = made.body.duck.id;
    expect(made.body.duck.name).toBe("Pip");
    const listed = await json("GET", base);
    expect(listed.body.ducks.map((d: any) => d.id)).toEqual([duckId]);
    expect(Object.keys(listed.body.counts).sort()).toMatchInlineSnapshot(`
      [
        "closed",
        "needsYou",
        "open",
        "total",
        "working",
      ]
    `);
    expect(await json("PATCH", `/native/ducks/${duckId}`, {})).toMatchObject({
      status: 400,
      body: { error: "name or role is required" },
    });
    const renamed = await json("PATCH", `/native/ducks/${duckId}`, { name: "Pop" });
    expect(renamed).toMatchObject({ status: 200, body: { duck: { id: duckId, name: "Pop" } } });
    expect(await json("POST", `/native/ducks/${duckId}/state`, { open: 1 })).toMatchObject({
      status: 400,
      body: { error: "open must be true or false" },
    });
    const closed = await json("POST", `/native/ducks/${duckId}/state`, { open: false });
    expect(closed.status).toBe(200);
    expect(closed.body.open).toBe(false);
    expect(closed.body.duck.id).toBe(duckId);
    expect(await json("POST", `/native/ducks/${duckId}/place`, { place: { kind: "main" } })).toMatchObject({
      status: 409,
      body: { error: "this duck has no chat to move yet" },
    });
    expect(await json("DELETE", `/native/ducks/${duckId}`)).toMatchObject({
      status: 200,
      body: { ok: true, deleted: true },
    });
    expect(await json("DELETE", `/native/ducks/${duckId}`)).toMatchObject({
      status: 404,
      body: { error: "no such duck" },
    });
  });
});

// Slice 04.3: the projects and streams routes and the Room and Tasks routes. Every path (and its odd forms) with each
// method, once against a pond nothing has and once against a real one: "status body" per method in the order GET POST PUT
// PATCH DELETE HEAD, a 2xx body shown as its top-level keys (its bytes carry ids, paths and times; the bodies are pinned
// below with fixtures). The path's `{p}` is the pond id.
const MATRIX_PONDS: Array<[string, string[], string[]]> = [
  [
    "/native/projects",
    [
      "200 keys:projects",
      '400 {"error":"rootPath is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:projects",
      '400 {"error":"rootPath is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/",
    [
      "200 keys:projects",
      '400 {"error":"rootPath is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:projects",
      '400 {"error":"rootPath is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native//projects",
    [
      "200 keys:projects",
      '400 {"error":"rootPath is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:projects",
      '400 {"error":"rootPath is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/clone",
    [
      '404 {"error":"not found"}',
      '400 {"error":"url is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '400 {"error":"url is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/clone/",
    [
      '404 {"error":"not found"}',
      '400 {"error":"url is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '400 {"error":"url is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/clone/branches",
    [
      '400 {"error":"No such project."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '400 {"error":"No such project."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/pond-streams",
    [
      "200 keys:pondStreams",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:pondStreams",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/pond-streams/",
    [
      "200 keys:pondStreams",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:pondStreams",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/pond-streams/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/changes",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:projectId,ducks,ducksTruncated",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/changes/",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:projectId,ducks,ducksTruncated",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/changes/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/threads",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:total,threads",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/threads/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/history",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"No such pond."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:kind,preview",
      "200 keys:project",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/history/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/git-pond",
    [
      '404 {"error":"not found"}',
      '404 {"error":"No such pond."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '409 {"error":"You\'re not signed in to GitHub on this Mac. Run gh auth login in Terminal, then try again."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/git-pond/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/branches",
    [
      '400 {"error":"No such project."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:branches",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/pulls",
    [
      '400 {"error":"No such project."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:items,available,reason",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/issues",
    [
      '400 {"error":"No such project."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:items,available,reason",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/other",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/suggest-stream",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:title,slug,branch",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/suggest-stream/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      "200 keys:posts,latestSeq,threads,turns,counts,tasks",
      '400 {"error":"text must be text"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      "200 keys:posts,latestSeq,threads,turns,counts,tasks",
      '400 {"error":"text must be text"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/moments",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      "200 keys:pond,latestSeq,asks,blocked,approvals",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/moments/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/tasks",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '400 {"error":"messageId is required."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/tasks/t1",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '400 {"error":"action must be go, new, drop, allow, deny, reroute or approve"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/tasks/t1/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/tasks/%zz",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '500 {"error":"Something went wrong in Squeak\'s session host. Send a message to carry on."}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/other",
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  [
    "/native/projects/{p}/room/stream/extra",
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
];

/** A reply as the matrix pins it: a 2xx JSON body is its top-level keys, anything else its exact text. */
function shapeOf(r: Reply): string {
  if (r.status >= 200 && r.status < 300 && r.text) {
    try {
      return `${r.status} keys:${Object.keys(JSON.parse(r.text)).join(",")}`;
    } catch {
      /* not JSON: pinned as text */
    }
  }
  return `${r.status} ${r.text}`.trim();
}

describe("NativeServer projects, streams, Room and Tasks routes, every method on every path", () => {
  it.each(MATRIX_PONDS.map((m) => [m[0], m[1], m[2]] as const))("%s", async (pattern, missing, real) => {
    const pond = store.createProject({
      name: "matrix",
      rootPath: fs.mkdtempSync(path.join(dir, "matrix-")),
      defaultBranch: "main",
      kind: "folder",
    });
    for (const [who, expected] of [
      ["nope", missing],
      [pond.id, real],
    ] as const) {
      const url = pattern.replaceAll("{p}", who);
      const got: string[] = [];
      for (const method of METHODS) {
        const body = method === "POST" || method === "PUT" || method === "PATCH" ? { body: "{}" } : {};
        got.push(shapeOf(await send(method, url, body)).replaceAll(who, "{p}"));
      }
      expect(got, who).toEqual(expected);
    }
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are read loosely in tests */
describe("NativeServer projects, streams, Room and Tasks routes, bodies and headers", () => {
  const json = async (
    method: string,
    url: string,
    body?: unknown,
  ): Promise<{ status: number; body: any; r: Reply }> => {
    const r = await send(method, url, body === undefined ? {} : { body: JSON.stringify(body) });
    return { status: r.status, body: r.text ? JSON.parse(r.text) : null, r };
  };
  const pondOf = () =>
    store.createProject({
      name: "pond",
      rootPath: fs.mkdtempSync(path.join(dir, "pond-")),
      defaultBranch: "main",
      kind: "folder",
    });

  it("lists ponds with a mainBranch only for a git pond, and adds one by folder", async () => {
    const pond = pondOf();
    const list = await json("GET", "/native/projects");
    expect(list.status).toBe(200);
    expect(list.r.headers["content-type"]).toBe("application/json");
    expect(list.r.headers["cache-control"]).toBeUndefined();
    expect(Object.keys(list.r.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
    const row = list.body.projects.find((p: any) => p.id === pond.id);
    expect(row).toMatchObject({ id: pond.id, name: "pond", rootPath: pond.rootPath, kind: "folder" });
    expect(row.mainBranch).toBeUndefined();
    expect(await json("POST", "/native/projects", {})).toMatchObject({
      status: 400,
      body: { error: "rootPath is required" },
    });
    const added = await json("POST", "/native/projects", {
      rootPath: fs.mkdtempSync(path.join(dir, "added-")),
      name: "Added",
    });
    expect(added.status).toBe(201);
    expect(added.body.project).toMatchObject({ name: "Added" });
    expect(await json("POST", "/native/projects/clone", {})).toMatchObject({
      status: 400,
      body: { error: "url is required" },
    });
    const plain = await send("POST", "/native/projects", { body: "{}", type: "text/plain" });
    expect([plain.status, JSON.parse(plain.text)]).toEqual([415, { error: "JSON only" }]);
    const bad = await send("POST", "/native/projects", { body: "{nope" });
    expect([bad.status, JSON.parse(bad.text)]).toEqual([400, { error: "bad JSON" }]);
  });

  it("reads every pond's streams, a pond's changes, threads and pickers", async () => {
    const pond = pondOf();
    const streams = await json("GET", "/native/pond-streams");
    expect(streams.status).toBe(200);
    expect(Object.keys(streams.body)).toEqual(["pondStreams"]);
    expect(streams.body.pondStreams[pond.id][0]).toMatchObject({ id: "main", name: "Main", branch: "main" });
    expect(await json("GET", `/native/projects/${pond.id}/changes?cached=1`)).toMatchObject({
      status: 200,
      body: { projectId: pond.id, ducks: [], ducksTruncated: false },
    });
    expect(await json("GET", `/native/projects/${pond.id}/changes`)).toMatchObject({
      status: 200,
      body: { projectId: pond.id, ducks: [] },
    });
    expect(await json("GET", `/native/projects/${pond.id}/threads`)).toMatchObject({
      status: 200,
      body: { total: 0, threads: [] },
    });
    for (const n of [1, 2]) {
      store.createSession({
        cwd: pond.rootPath,
        agent: "claude",
        model: "m",
        permissionMode: "default",
        title: `t${n}`,
      });
    }
    const threads = await json("GET", `/native/projects/${pond.id}/threads?limit=1`);
    expect(threads.body.total).toBe(2);
    expect(threads.body.threads).toHaveLength(1);
    expect(Object.keys(threads.body.threads[0]).sort()).toMatchInlineSnapshot(`
      [
        "cwd",
        "key",
        "state",
        "title",
        "updatedAt",
      ]
    `);
    expect(threads.body.threads[0].key).toMatch(/^squeak-native:/);
    expect((await json("GET", `/native/projects/${pond.id}/threads?limit=abc`)).body.threads).toHaveLength(2);
    expect(await json("GET", `/native/projects/${pond.id}/pulls`)).toMatchObject({
      status: 200,
      body: { items: [], available: false, reason: "This pond has no version history" },
    });
    expect(await json("GET", `/native/projects/${pond.id}/issues`)).toMatchObject({
      status: 200,
      body: { items: [], available: false },
    });
    const branches = await json("GET", `/native/projects/${pond.id}/branches`);
    expect(branches.status).toBe(200);
    expect(Object.keys(branches.body)).toEqual(["branches"]);
    const suggest = await json("GET", `/native/projects/${pond.id}/suggest-stream`);
    expect(Object.keys(suggest.body).sort()).toEqual(["branch", "slug", "title"]);
    expect(await json("GET", "/native/projects/nope/branches")).toMatchObject({
      status: 400,
      body: { error: "No such project." },
    });
  });

  it("turns on version history and a Git Pond with the ladder's sentences", async () => {
    const pond = pondOf();
    const base = `/native/projects/${pond.id}`;
    expect(await json("GET", `${base}/history`)).toMatchObject({
      status: 200,
      body: { kind: "folder", preview: { files: 0, bytes: 0, tooBig: false, hasGitignore: false } },
    });
    expect(await json("POST", `${base}/history`, { commit: "yes" })).toMatchObject({
      status: 400,
      body: { error: "commit must be true or false" },
    });
    expect(await json("POST", "/native/projects/nope/history", {})).toMatchObject({
      status: 404,
      body: { error: "No such pond." },
    });
    expect(await json("POST", `${base}/git-pond`, { visibility: "secret" })).toMatchObject({
      status: 400,
      body: { error: "visibility must be private or public" },
    });
    expect(await json("POST", "/native/projects/nope/git-pond", {})).toMatchObject({
      status: 404,
      body: { error: "No such pond." },
    });
    const made = await json("POST", `${base}/history`, {});
    expect(made.status).toBe(200);
    expect(made.body.project.id).toBe(pond.id);
    expect(await json("POST", `${base}/git-pond`, {})).toMatchObject({
      status: 409,
      body: { error: "You're not signed in to GitHub on this Mac. Run gh auth login in Terminal, then try again." },
    });
  });

  it("reads and posts to the Room, and reads its moments", async () => {
    const pond = pondOf();
    const base = `/native/projects/${pond.id}/room`;
    const page = await json("GET", base);
    expect(page.status).toBe(200);
    expect(Object.keys(page.body).sort()).toMatchInlineSnapshot(`
      [
        "counts",
        "latestSeq",
        "posts",
        "tasks",
        "threads",
        "turns",
      ]
    `);
    for (const q of ["since=x", "before=-1", "limit=1.5"]) {
      expect(await json("GET", `${base}?${q}`), q).toMatchObject({
        status: 400,
        body: { error: `${q.split("=")[0]} must be a whole number` },
      });
    }
    expect((await json("GET", `${base}?limit=0`)).status).toBe(200);
    expect(await json("POST", base, { text: "hello", colour: "red" })).toMatchObject({
      status: 400,
      body: { error: "unknown key: colour" },
    });
    expect(await json("POST", base, { text: "hello", level: "everyone" })).toMatchObject({
      status: 400,
      body: { error: "level must be room or agents" },
    });
    expect(await json("POST", base, { text: "hello", replyTo: 3 })).toMatchObject({
      status: 400,
      body: { error: "replyTo must be text" },
    });
    expect(await json("POST", base, {})).toMatchObject({ status: 400, body: { error: "text must be text" } });
    const posted = await json("POST", base, { text: "hello there" });
    expect(posted.status).toBe(201);
    expect(posted.body.post).toMatchObject({ kind: "message", text: "hello there" });
    expect(posted.r.headers["content-type"]).toBe("application/json");
    const after = await json("GET", base);
    expect(after.body.posts.map((p: any) => p.text)).toEqual(["hello there"]);
    const since = await json("GET", `${base}?since=${after.body.latestSeq}`);
    expect(since.body.posts).toEqual([]);
    expect(await json("GET", `${base}/moments`)).toMatchObject({
      status: 200,
      body: { pond: "pond", asks: [], blocked: [], approvals: [] },
    });
    expect(await json("GET", `${base}/moments?since=1x`)).toMatchObject({
      status: 400,
      body: { error: "since must be a whole number" },
    });
    expect(await json("GET", `${base}/moments?since=0`)).toMatchObject({ status: 200 });
  });

  it("answers the Task routes with the ladder's sentences", async () => {
    const pond = pondOf();
    const base = `/native/projects/${pond.id}/room/tasks`;
    expect(await json("POST", base, {})).toMatchObject({ status: 400, body: { error: "messageId is required." } });
    expect(await json("POST", base, { messageId: "m1", extra: 1 })).toMatchObject({
      status: 400,
      body: { error: "unknown key: extra" },
    });
    expect(await json("POST", base, { messageId: "m1" })).toMatchObject({
      status: 404,
      body: { error: "That isn't a message in this pond's room." },
    });
    expect(await json("POST", `${base}/t1`, {})).toMatchObject({
      status: 400,
      body: { error: "action must be go, new, drop, allow, deny, reroute or approve" },
    });
    expect(await json("POST", `${base}/t1`, { action: "go" })).toMatchObject({ status: 404 });
    expect(await json("POST", `${base}/%zz`, {})).toMatchObject({ status: 500 });
    const plain = await send("POST", base, { body: "{}", type: "text/plain" });
    expect([plain.status, JSON.parse(plain.text)]).toEqual([415, { error: "JSON only" }]);
  });
});
