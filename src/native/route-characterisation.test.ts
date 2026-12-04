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
  ["POST", "/native/ponds/{id}/streams/clean-landed", true, 404],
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
  ["GET", "/native/repo-events/stream", false, 200],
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
      const authed = await send(method, url, {
        ...body,
        headersOnly: url.endsWith("/show-requests/stream") || url.endsWith("/repo-events/stream"),
      });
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
      "200 keys:postThreads,posts,latestSeq,threads,turns,counts,tasks",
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
      "200 keys:postThreads,posts,latestSeq,threads,turns,counts,tasks",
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
      '400 {"error":"action must be go, new, drop, allow, deny, reroute, approve or continue"}',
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
        "postThreads",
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
      body: { error: "action must be go, new, drop, allow, deny, reroute, approve or continue" },
    });
    expect(await json("POST", `${base}/t1`, { action: "go" })).toMatchObject({ status: 404 });
    expect(await json("POST", `${base}/%zz`, {})).toMatchObject({ status: 500 });
    const plain = await send("POST", base, { body: "{}", type: "text/plain" });
    expect([plain.status, JSON.parse(plain.text)]).toEqual([415, { error: "JSON only" }]);
  });
});

// Slice 04.4: the canvases, artifacts, settings, notebook, roles, backlog, routines, preferences, directory and Stream
// (`/native/workspaces/:id/*`) routes, every method on every path, against an id nothing has and, where one is safe to
// use, a real thing. "Real" says what to seed: a pond, a backlog item or a routine.
type RealKind = "pond" | "backlog" | "routine" | null;
const PATHS_REST: Array<[string, RealKind]> = [
  ["/native/search", null],
  ["/native/search/", null],
  ["/native/search/x", null],
  ["/native/commands", null],
  ["/native/commands/x", null],
  ["/native/disk-cleanup", null],
  ["/native/disk-cleanup/x", null],
  ["/native/focus", null],
  ["/native/focus/x", null],
  ["/native/requests/{p}", null],
  ["/native/requests/{p}/extra", null],
  ["/native/sessions/{p}/ducklings/d1/stop", null],
  ["/native/sessions/{p}/ducklings/d1/stop/extra", null],
  ["/native/directory", null],
  ["/native/directory/x", null],
  ["/native/agent-settings", null],
  ["/native/agent-settings/x", null],
  ["/native/pond-order", null],
  ["/native/pond-order/x", null],
  ["/native/labels", null],
  ["/native/labels/x", null],
  ["/native/projects/{p}/prefs", "pond"],
  ["/native/projects/{p}/prefs/extra", "pond"],
  ["/native/projects/{p}/icon", "pond"],
  ["/native/projects/{p}/icon/extra", "pond"],
  ["/native/projects/clone/prefs", null],
  ["/native/projects/clone/icon", null],
  ["/native/projects/clone", null],
  ["/native/projects/{p}", "pond"],
  ["/native/github/status", null],
  ["/native/github/status/extra", null],
  ["/native/show-requests/{p}/ack", null],
  ["/native/show-requests/{p}/ack/extra", null],
  ["/native/projects/{p}/artifacts", "pond"],
  ["/native/projects/{p}/artifacts/extra", "pond"],
  ["/native/projects/{p}/artifacts/stream/extra", "pond"],
  ["/native/projects/{p}/roles", "pond"],
  ["/native/projects/{p}/roles/extra", "pond"],
  ["/native/projects/{p}/notebook", "pond"],
  ["/native/projects/{p}/notebook/extra", "pond"],
  ["/native/projects/{p}/canvases", "pond"],
  ["/native/projects/{p}/canvases/extra", "pond"],
  ["/native/canvases", null],
  ["/native/canvases/stream", null],
  ["/native/canvases/artboard", null],
  ["/native/canvases/manage", null],
  ["/native/canvases/other", null],
  ["/native/canvases/artboard/extra", null],
  ["/native/projects/{p}/backlog", "pond"],
  ["/native/projects/{p}/backlog/extra", "pond"],
  ["/native/projects/{p}/routines", "pond"],
  ["/native/projects/{p}/routines/extra", "pond"],
  ["/native/backlog/{p}", "backlog"],
  ["/native/backlog/{p}/start", null],
  ["/native/backlog/{p}/extra", null],
  ["/native/backlog/{p}/start/extra", null],
  ["/native/routines/{p}", "routine"],
  ["/native/routines/{p}/run", null],
  ["/native/routines/{p}/extra", null],
  ["/native/routines/{p}/run/extra", null],
  ["/native/projects/{p}/settings", "pond"],
  ["/native/projects/{p}/settings/extra", "pond"],
  ["/native/workspaces/{p}", null],
  ["/native/workspaces/{p}/log", null],
  ["/native/workspaces/{p}/log/extra", null],
  ["/native/workspaces/{p}/changes", null],
  ["/native/workspaces/{p}/changes/file", null],
  ["/native/workspaces/{p}/changes/other", null],
  ["/native/workspaces/{p}/changes/file/extra", null],
  ["/native/workspaces/{p}/git", null],
  ["/native/workspaces/{p}/actions", null],
  ["/native/workspaces/{p}/actions/commit", null],
  ["/native/workspaces/{p}/actions/merge", null],
  ["/native/workspaces/{p}/actions/commit/extra", null],
  ["/native/workspaces/{p}/run", null],
  ["/native/workspaces/{p}/archive", null],
  ["/native/workspaces/{p}/delete-branch", null],
  ["/native/workspaces/{p}/other", null],
];
// "status body" per method (GET POST PUT PATCH DELETE HEAD), first for an id nothing has, then for the real one.
const EXPECTED_REST: Record<string, string[][]> = {
  "/native/search": [
    [
      "200 keys:results",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/search/": [
    [
      "200 keys:results",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/search/x": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/commands": [
    [
      "200 keys:commands",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/commands/x": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/disk-cleanup": [
    [
      "200 keys:items,reclaimableBytes,scannedAt",
      '400 {"error":"items must be a list"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/disk-cleanup/x": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/focus": [
    [
      "200 keys:sessionId",
      '400 {"error":"sessionId must be a string or null"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/focus/x": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/requests/{p}": [
    [
      '404 {"error":"not found"}',
      '400 {"error":"decision must be allow, deny or allowEditsForChat"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/requests/{p}/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/sessions/{p}/ducklings/d1/stop": [
    [
      '405 {"error":"POST only"}',
      '404 {"error":"no such session"}',
      '405 {"error":"POST only"}',
      '405 {"error":"POST only"}',
      '405 {"error":"POST only"}',
      "405",
    ],
  ],
  "/native/sessions/{p}/ducklings/d1/stop/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/directory": [
    [
      "200 keys:schema,ponds,order,threads,other,pondOwnThreads,ducksOwnBranch",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/directory/x": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/agent-settings": [
    [
      "200 keys:claudeAiConnectors,deciderModel",
      '404 {"error":"not found"}',
      "200 keys:claudeAiConnectors,deciderModel",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/agent-settings/x": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/pond-order": [
    [
      "200 keys:mode,order",
      '404 {"error":"not found"}',
      '400 {"error":"nothing to change"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/pond-order/x": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/labels": [
    [
      "200 keys:labels",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/labels/x": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/prefs": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '400 {"error":"nothing to change"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '400 {"error":"nothing to change"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/prefs/extra": [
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
  "/native/projects/{p}/icon": [
    [
      '404 {"error":"no icon"}',
      '404 {"error":"not found"}',
      '400 {"error":"icon must be a data URI"}',
      '404 {"error":"not found"}',
      "200 keys:hidden,labels",
      "404",
    ],
    [
      '404 {"error":"no icon"}',
      '404 {"error":"not found"}',
      '400 {"error":"icon must be a data URI"}',
      '404 {"error":"not found"}',
      "200 keys:hidden,labels",
      "404",
    ],
  ],
  "/native/projects/{p}/icon/extra": [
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
  "/native/projects/clone/prefs": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/clone/icon": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/clone": [
    [
      '404 {"error":"not found"}',
      '400 {"error":"url is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "200 keys:ok",
      "404",
    ],
  ],
  "/native/github/status": [
    [
      "200 keys:ok,reason",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/github/status/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/show-requests/{p}/ack": [
    [
      '404 {"error":"not found"}',
      "200 keys:ok",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/show-requests/{p}/ack/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/artifacts": [
    [
      '404 {"error":"no such project"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:artifacts",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/artifacts/extra": [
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
  "/native/projects/{p}/artifacts/stream/extra": [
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
  "/native/projects/{p}/roles": [
    [
      '404 {"error":"no such project"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:roles,invalid",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/roles/extra": [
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
  "/native/projects/{p}/notebook": [
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      "200 keys:entries,maxEntries,maxChars",
      '404 {"error":"not found"}',
      '400 {"error":"entries must be a list of text"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/notebook/extra": [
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
  "/native/projects/{p}/canvases": [
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      "200 keys:canvases",
      '400 {"error":"title is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/canvases/extra": [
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
  "/native/canvases": [
    [
      '400 {"error":"path is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/canvases/stream": [
    [
      '400 {"error":"path is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/canvases/artboard": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '400 {"error":"path is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/canvases/manage": [
    [
      '404 {"error":"not found"}',
      '400 {"error":"path is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/canvases/other": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/canvases/artboard/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/backlog": [
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:backlog",
      '400 {"error":"prompt is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/backlog/extra": [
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
  "/native/projects/{p}/routines": [
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
    [
      "200 keys:routines",
      '400 {"error":"prompt is required"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/routines/extra": [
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
  "/native/backlog/{p}": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"no such backlog item"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "200 keys:ok",
      "404",
    ],
  ],
  "/native/backlog/{p}/start": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such backlog item"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/backlog/{p}/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/backlog/{p}/start/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/routines/{p}": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"no such routine"}',
      '404 {"error":"no such routine"}',
      "404",
    ],
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "200 keys:routine",
      "200 keys:ok",
      "404",
    ],
  ],
  "/native/routines/{p}/run": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"no such routine"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/routines/{p}/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/routines/{p}/run/extra": [
    [
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/settings": [
    [
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      '404 {"error":"no such project"}',
      "404",
    ],
    [
      "200 keys:settings,effective,sources,defaultPrompts",
      '404 {"error":"not found"}',
      '404 {"error":"not found"}',
      "200 keys:settings,effective,sources,defaultPrompts",
      '404 {"error":"not found"}',
      "404",
    ],
  ],
  "/native/projects/{p}/settings/extra": [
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
  "/native/workspaces/{p}": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/log": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/log/extra": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/changes": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/changes/file": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/changes/other": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/changes/file/extra": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/git": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/actions": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/actions/commit": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/actions/merge": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/actions/commit/extra": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/run": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/archive": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/delete-branch": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
  "/native/workspaces/{p}/other": [
    [
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      '404 {"error":"no such stream"}',
      "404",
    ],
  ],
};

describe("NativeServer canvases, settings, notebook, planner and Stream routes, every method on every path", () => {
  it.each(PATHS_REST.map((m) => [m[0], m[1]] as const))("%s", async (pattern, real) => {
    const answers: string[][] = [];
    for (const who of real === null ? ["nope"] : ["nope", "real"]) {
      let id = who;
      if (who === "real") {
        const pond = store.createProject({
          name: "matrix",
          rootPath: fs.mkdtempSync(path.join(dir, "matrix-")),
          defaultBranch: "main",
          kind: "folder",
        });
        id = pond.id;
        if (real === "backlog") {
          const made = await send("POST", `/native/projects/${pond.id}/backlog`, { body: '{"prompt":"p"}' });
          id = JSON.parse(made.text).item.id;
        }
        if (real === "routine") {
          const made = await send("POST", `/native/projects/${pond.id}/routines`, {
            body: '{"prompt":"p","schedule":{"kind":"daily","at":"09:00"},"agent":"claude","model":"m"}',
          });
          id = JSON.parse(made.text).routine.id;
        }
      }
      const url = pattern.replaceAll("{p}", id);
      const got: string[] = [];
      for (const method of METHODS) {
        const body = method === "POST" || method === "PUT" || method === "PATCH" ? { body: "{}" } : {};
        got.push(shapeOf(await send(method, url, body)).replaceAll(id, "{p}"));
      }
      answers.push(got);
    }
    expect(answers).toEqual(EXPECTED_REST[pattern]);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are read loosely in tests */
describe("NativeServer canvases, settings, notebook, planner and Stream routes, bodies and headers", () => {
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
  /** Every JSON answer is `application/json` with no cache-control and no CORS header. */
  const plainJson = (r: Reply): void => {
    expect(r.headers["content-type"]).toBe("application/json");
    expect(r.headers["cache-control"]).toBeUndefined();
    expect(Object.keys(r.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
  };

  it("answers search, the slash list, disk clean-up and focus", async () => {
    const found = await json("GET", "/native/search?q=zzz&limit=5");
    expect(found).toMatchObject({ status: 200, body: { results: [] } });
    plainJson(found.r);
    const commands = await json("GET", "/native/commands");
    expect(commands.status).toBe(200);
    expect(Object.keys(commands.body)).toEqual(["commands"]);
    plainJson(commands.r);
    const scan = await json("GET", "/native/disk-cleanup");
    expect(scan.status).toBe(200);
    plainJson(scan.r);
    expect(await json("POST", "/native/disk-cleanup", {})).toMatchObject({
      status: 400,
      body: { error: "items must be a list" },
    });
    expect(await json("POST", "/native/disk-cleanup", { items: [{}] })).toMatchObject({
      status: 400,
      body: { error: "each item needs an id" },
    });
    expect(await json("POST", "/native/disk-cleanup", { items: new Array(501).fill({ id: "a" }) })).toMatchObject({
      status: 400,
      body: { error: "items must be a list" },
    });
    expect(await json("GET", "/native/focus")).toMatchObject({ status: 200, body: { sessionId: null } });
    expect(await json("POST", "/native/focus", {})).toMatchObject({
      status: 400,
      body: { error: "sessionId must be a string or null" },
    });
    expect(await json("POST", "/native/focus", { sessionId: "s1", extra: 1 })).toMatchObject({ status: 400 });
    expect(await json("POST", "/native/focus", { sessionId: "" })).toMatchObject({ status: 400 });
    expect(await json("POST", "/native/focus", { sessionId: "s1" })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await json("GET", "/native/focus")).body).toEqual({ sessionId: "s1" });
    expect(await json("POST", "/native/focus", { sessionId: null })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await json("GET", "/native/focus")).body).toEqual({ sessionId: null });
  });

  it("answers a permission request and a Duckling stop with the ladder's sentences", async () => {
    expect(await json("POST", "/native/requests/r1", { decision: "maybe" })).toMatchObject({
      status: 400,
      body: { error: "decision must be allow, deny or allowEditsForChat" },
    });
    expect(await json("POST", "/native/requests/r1", { decision: "allow", scope: "forever" })).toMatchObject({
      status: 400,
      body: { error: "scope must be session" },
    });
    expect(await json("POST", "/native/requests/r1", { decision: "allow", rule: {} })).toMatchObject({
      status: 400,
      body: { error: "rule needs scope session" },
    });
    const plain = await send("POST", "/native/requests/r1", { body: "{}", type: "text/plain" });
    expect([plain.status, JSON.parse(plain.text)]).toEqual([415, { error: "JSON only" }]);
    const unknown = await json("POST", "/native/requests/r1", { decision: "deny" });
    expect(unknown.body).toHaveProperty("error");
    expect(await json("POST", "/native/sessions/nope/ducklings/d1/stop", {})).toMatchObject({ status: 404 });
    const wrong = await send("GET", "/native/sessions/nope/ducklings/d1/stop");
    expect([wrong.status, JSON.parse(wrong.text)]).toEqual([405, { error: "POST only" }]);
  });

  it("reads the directory, the agent's settings, the pond order and the labels", async () => {
    const dirReply = await json("GET", "/native/directory");
    expect(dirReply.status).toBe(200);
    expect(Object.keys(dirReply.body).sort()).toContain("ponds");
    plainJson(dirReply.r);
    const settings = await json("GET", "/native/agent-settings");
    expect(settings.status).toBe(200);
    plainJson(settings.r);
    const saved = await json("PUT", "/native/agent-settings", {});
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual(settings.body);
    const bad = await json("PUT", "/native/agent-settings", { instructions: 5 });
    expect(bad.status).toBe(400);
    expect(typeof bad.body.error).toBe("string");
    const order = await json("GET", "/native/pond-order");
    expect(order.status).toBe(200);
    expect(Object.keys(order.body).sort()).toEqual(["mode", "order"]);
    expect(await json("PUT", "/native/pond-order", {})).toMatchObject({ status: 400 });
    const set = await json("PUT", "/native/pond-order", { mode: "manual", order: ["a", "b"] });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ mode: "manual", order: ["a", "b"] });
    expect((await json("GET", "/native/pond-order")).body.mode).toBe("manual");
    await json("PUT", "/native/pond-order", { mode: "recent", order: [] });
    expect(await json("GET", "/native/labels")).toMatchObject({ status: 200, body: { labels: [] } });
  });

  it("keeps a pond's preferences and icon, and removes a pond", async () => {
    const pond = pondOf();
    const base = `/native/projects/${pond.id}`;
    const patched = await json("PATCH", `${base}/prefs`, { hidden: true, labels: ["work"] });
    expect(patched).toMatchObject({ status: 200, body: { hidden: true, labels: ["work"] } });
    plainJson(patched.r);
    expect(await json("GET", "/native/labels")).toMatchObject({ body: { labels: [{ label: "work", count: 1 }] } });
    expect((await json("PATCH", `${base}/prefs`, { hidden: "no" })).status).toBe(400);
    expect(await json("GET", `${base}/icon`)).toMatchObject({ status: 404, body: { error: "no icon" } });
    expect(await json("PUT", `${base}/icon`, {})).toMatchObject({
      status: 400,
      body: { error: "icon must be a data URI" },
    });
    const wrongType = await send("PUT", `${base}/icon`, { body: "x", type: "text/plain" });
    expect([wrongType.status, JSON.parse(wrongType.text)]).toEqual([
      415,
      { error: "JSON { icon } or image/png or image/jpeg" },
    ]);
    const cleared = await json("DELETE", `${base}/icon`);
    expect(cleared).toMatchObject({ status: 200, body: { hidden: true } });
    plainJson(cleared.r);
    const long = "k".repeat(301);
    expect(await json("PATCH", `/native/projects/${long}/prefs`, {})).toMatchObject({
      status: 400,
      body: { error: "bad project key" },
    });
    expect(await json("DELETE", `/native/projects/${long}/icon`)).toMatchObject({
      status: 400,
      body: { error: "bad project key" },
    });
    expect(await json("PATCH", "/native/projects/%zz/prefs", {})).toMatchObject({
      status: 400,
      body: { error: "bad project key" },
    });
    expect(await json("DELETE", "/native/projects/nope")).toMatchObject({
      status: 404,
      body: { error: "no such project" },
    });
    expect(await json("DELETE", "/native/projects/clone")).toMatchObject({ status: 404, body: { error: "not found" } });
    expect(await json("DELETE", "/native/projects/%zz")).toMatchObject({
      status: 400,
      body: { error: "bad project key" },
    });
    const busy = store.createWorkspace({ projectId: pond.id, name: "w", path: pond.rootPath, branch: "w" });
    const chat = store.createSession({
      cwd: pond.rootPath,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      workspaceId: busy.id,
    });
    store.setStatus(chat.id, "working");
    expect(await json("DELETE", base)).toMatchObject({
      status: 409,
      body: { error: "A chat is still working or waiting on you here. Finish or stop it first." },
    });
    store.setStatus(chat.id, "idle");
    const removed = await json("DELETE", base);
    expect(removed).toMatchObject({ status: 200, body: { ok: true } });
    plainJson(removed.r);
    expect(store.getProject(pond.id)).toBeFalsy();
    const other = pondOf();
    expect(await json("DELETE", `/native/projects/${other.id}?cleanup=1`)).toMatchObject({
      status: 200,
      body: { ok: true, cleanup: expect.anything() },
    });
  });

  it("answers GitHub status and the open-in-app acknowledgement", async () => {
    const status = await json("GET", "/native/github/status");
    expect(status).toMatchObject({ status: 200, body: { ok: false, reason: "not signed in" } });
    plainJson(status.r);
    expect((await json("GET", "/native/github/status?repo=a/b")).body).toMatchObject({ ok: false });
    expect(await json("POST", "/native/github/status", {})).toMatchObject({
      status: 404,
      body: { error: "not found" },
    });
    expect(await json("POST", "/native/show-requests/r1/ack", {})).toMatchObject({ status: 200, body: { ok: false } });
    expect(await json("POST", "/native/show-requests/r1/ack", { ok: true, message: "done" })).toMatchObject({
      status: 200,
    });
  });

  it("lists artifacts and roles, and reads and edits the Notebook", async () => {
    const pond = pondOf();
    const base = `/native/projects/${pond.id}`;
    const artifacts = await json("GET", `${base}/artifacts`);
    expect(artifacts.status).toBe(200);
    expect(Object.keys(artifacts.body).sort()).toMatchInlineSnapshot(`
      [
        "artifacts",
      ]
    `);
    plainJson(artifacts.r);
    const roles = await json("GET", `${base}/roles`);
    expect(roles.status).toBe(200);
    expect(Object.keys(roles.body).sort()).toMatchInlineSnapshot(`
      [
        "invalid",
        "roles",
      ]
    `);
    expect(await json("GET", "/native/projects/nope/artifacts")).toMatchObject({
      status: 404,
      body: { error: "no such project" },
    });
    expect(await json("GET", "/native/projects/nope/roles")).toMatchObject({ status: 404 });
    const book = await json("GET", `${base}/notebook`);
    expect(book.status).toBe(200);
    expect(book.body.entries).toEqual([]);
    expect(await json("PUT", `${base}/notebook`, {})).toMatchObject({
      status: 400,
      body: { error: "entries must be a list of text" },
    });
    const put = await json("PUT", `${base}/notebook`, { entries: ["run the tests first"] });
    expect(put.status).toBe(200);
    expect(put.body.entries.map((e: any) => [e.text, e.by])).toEqual([["run the tests first", "owner"]]);
    expect((await json("GET", `${base}/notebook`)).body.entries.map((e: any) => e.text)).toEqual([
      "run the tests first",
    ]);
    expect(await json("PUT", "/native/projects/nope/notebook", { entries: [] })).toMatchObject({
      status: 404,
      body: { error: "no such project" },
    });
  });

  it("makes, reads and edits a canvas", async () => {
    const pond = pondOf();
    const base = `/native/projects/${pond.id}/canvases`;
    expect(await json("GET", base)).toMatchObject({ status: 200, body: { canvases: [] } });
    expect(await json("POST", base, {})).toMatchObject({ status: 400, body: { error: "title is required" } });
    expect(await json("POST", base, { title: "Deck", width: 3 })).toMatchObject({ status: 400 });
    const made = await json("POST", base, { title: "Deck" });
    expect(made.status).toBe(201);
    plainJson(made.r);
    expect(Object.keys(made.body).sort()).toEqual(["canvas", "detail"]);
    const canvas = made.body.canvas.path as string;
    expect((await json("GET", base)).body.canvases.map((c: any) => c.path)).toEqual([canvas]);
    const q = `path=${encodeURIComponent(canvas)}`;
    const read = await json("GET", `/native/canvases?${q}`);
    expect(read.status).toBe(200);
    const first = read.body.canvas.artboards[0].id as string;
    expect(await json("GET", "/native/canvases")).toMatchObject({ status: 400, body: { error: "path is required" } });
    expect(await json("GET", `/native/canvases?path=${encodeURIComponent(dir)}`)).toMatchObject({ status: 404 });
    const added = await json("POST", `/native/canvases/manage?${q}`, { op: "add", name: "Two" });
    expect(added.status).toBe(200);
    expect(added.body.canvas.artboards).toHaveLength(2);
    expect(await json("POST", `/native/canvases/manage?${q}`, { op: "bogus" })).toMatchObject({ status: 400 });
    expect(await json("POST", "/native/canvases/manage", { op: "add" })).toMatchObject({
      status: 400,
      body: { error: "path is required" },
    });
    const saved = await json("PUT", `/native/canvases/artboard?${q}&id=${first}`, { html: "<p>hi</p>" });
    expect(saved).toMatchObject({ status: 200, body: { ok: true } });
    expect(typeof saved.body.modifiedAt).toBe("number");
    expect(await json("PUT", `/native/canvases/artboard?${q}&id=${first}`, { html: 5 })).toMatchObject({ status: 400 });
    expect(await json("PUT", `/native/canvases/artboard?${q}&id=..%2Fx`, { html: "x" })).toMatchObject({ status: 400 });
    // The artboard's own cap (twice the HTML cap) is wider than the ladder's 1 MiB; the other canvas routes keep 1 MiB.
    const wide = await send("PUT", `/native/canvases/artboard?${q}&id=${first}`, {
      body: JSON.stringify({ html: "x".repeat(1024 * 1024 + 10) }),
    });
    expect(wide.status).toBe(400);
    const tooBig = await send("POST", `/native/canvases/manage?${q}`, {
      body: JSON.stringify({ op: "add", name: "x".repeat(1024 * 1024 + 10) }),
    });
    expect([tooBig.status, JSON.parse(tooBig.text)]).toEqual([413, { error: "body too large" }]);
    const plain = await send("PUT", `/native/canvases/artboard?${q}&id=${first}`, { body: "{}", type: "text/plain" });
    expect([plain.status, JSON.parse(plain.text)]).toEqual([415, { error: "JSON only" }]);
    expect((await json("GET", base)).body.canvases[0].artboards).toBe(2);
  });

  it("keeps a pond's backlog and routines", async () => {
    const pond = pondOf();
    const base = `/native/projects/${pond.id}`;
    expect(await json("GET", `${base}/backlog`)).toMatchObject({ status: 200, body: { backlog: [] } });
    expect(await json("POST", `${base}/backlog`, {})).toMatchObject({ status: 400 });
    const item = await json("POST", `${base}/backlog`, { prompt: "write docs" });
    expect(item.status).toBe(201);
    plainJson(item.r);
    expect(item.body.item).toMatchObject({ title: "write docs", prompt: "write docs", projectId: pond.id });
    expect((await json("GET", `${base}/backlog`)).body.backlog.map((b: any) => b.id)).toEqual([item.body.item.id]);
    expect(await json("POST", `/native/backlog/${item.body.item.id}/start`, {})).toMatchObject({ status: 400 });
    expect(await json("DELETE", `/native/backlog/${item.body.item.id}`)).toMatchObject({
      status: 200,
      body: { ok: true },
    });
    expect(await json("GET", `${base}/routines`)).toMatchObject({ status: 200, body: { routines: [] } });
    expect(await json("POST", `${base}/routines`, {})).toMatchObject({ status: 400 });
    const routine = await json("POST", `${base}/routines`, {
      prompt: "check",
      schedule: { kind: "daily", at: "09:00" },
      agent: "claude",
      model: "m",
    });
    expect(routine.status).toBe(201);
    const id = routine.body.routine.id as string;
    expect(routine.body.routine).toMatchObject({ prompt: "check", agent: "claude", enabled: true });
    expect(await json("PATCH", `/native/routines/${id}`, { enabled: false })).toMatchObject({
      status: 200,
      body: { routine: { id, enabled: false } },
    });
    expect(await json("PATCH", `/native/routines/${id}`, { agent: "gpt" })).toMatchObject({
      status: 400,
      body: { error: "agent must be claude or codex" },
    });
    expect(await json("DELETE", `/native/routines/${id}`)).toMatchObject({ status: 200, body: { ok: true } });
    expect(await json("PATCH", `/native/routines/${id}`, {})).toMatchObject({ status: 404 });
    expect(await json("POST", `/native/routines/${id}/run`, {})).toMatchObject({ status: 404 });
    expect(await json("POST", "/native/projects/nope/backlog", { prompt: "x" })).toMatchObject({ status: 404 });
  });

  it("reads and changes a pond's settings", async () => {
    const pond = pondOf();
    const base = `/native/projects/${pond.id}/settings`;
    const read = await json("GET", base);
    expect(read.status).toBe(200);
    plainJson(read.r);
    expect(Object.keys(read.body)).toEqual(["settings", "effective", "sources", "defaultPrompts"]);
    const patched = await json("PATCH", base, { runScript: "npm start" });
    expect(patched.status).toBe(200);
    expect(patched.body.settings.runScript).toBe("npm start");
    expect((await json("GET", base)).body.settings.runScript).toBe("npm start");
    const bad = await json("PATCH", base, { maxWorkingDucks: -1 });
    expect(bad.status).toBe(400);
    expect(typeof bad.body.error).toBe("string");
    const plain = await send("PATCH", base, { body: "{}", type: "text/plain" });
    expect([plain.status, JSON.parse(plain.text)]).toEqual([415, { error: "JSON only" }]);
    expect(await json("GET", "/native/projects/nope/settings")).toMatchObject({
      status: 404,
      body: { error: "no such project" },
    });
  });

  it("reads and acts on a Stream", async () => {
    const pond = pondOf();
    const stream = store.createWorkspace({ projectId: pond.id, name: "s1", path: pond.rootPath, branch: "s1" });
    const base = `/native/workspaces/${stream.id}`;
    const log = await json("GET", `${base}/log`);
    expect(log.status).toBe(200);
    plainJson(log.r);
    expect(Object.keys(log.body)).toMatchInlineSnapshot(`
      [
        "state",
        "log",
      ]
    `);
    expect(await json("GET", `${base}/changes/file`)).toMatchObject({
      status: 400,
      body: { error: "path is required" },
    });
    expect(await json("GET", `${base}/changes/file?path=${"a".repeat(1025)}`)).toMatchObject({
      status: 400,
      body: { error: "path is required" },
    });
    expect(await json("GET", `${base}/changes/file?path=a%00b`)).toMatchObject({
      status: 400,
      body: { error: "path is required" },
    });
    const changes = await json("GET", `${base}/changes`);
    expect(changes).toMatchObject({ status: 404, body: { error: "this stream has no changes to read" } });
    expect(await json("GET", `${base}/run`)).toMatchObject({ status: 200 });
    expect(await json("POST", `${base}/run`, {})).toMatchObject({
      status: 400,
      body: { error: "action must be start or stop" },
    });
    expect(await json("POST", `${base}/actions/merge`, {})).toMatchObject({
      status: 400,
      body: { error: "Merging needs confirm: true." },
    });
    expect(await json("POST", `${base}/actions/bogus`, {})).toMatchObject({
      status: 404,
      body: { error: "no such action" },
    });
    expect(await json("POST", `${base}/actions/commit-push`, {})).toMatchObject({
      status: 400,
      body: { error: "sessionId (the Duck's chat to send to) is required" },
    });
    expect(await json("POST", `${base}/archive`, { force: "yes" })).toMatchObject({
      status: 400,
      body: { error: "force must be true or false" },
    });
    expect(await json("POST", `${base}/delete-branch`, { alsoOnGitHub: "yes" })).toMatchObject({
      status: 400,
      body: { error: "alsoOnGitHub must be true or false" },
    });
    const plain = await send("POST", `${base}/run`, { body: "{}", type: "text/plain" });
    expect([plain.status, JSON.parse(plain.text)]).toEqual([415, { error: "JSON only" }]);
    expect(await json("GET", "/native/workspaces/nope/log")).toMatchObject({
      status: 404,
      body: { error: "no such stream" },
    });
  });
});
