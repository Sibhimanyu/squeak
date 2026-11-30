import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { SQUEAK_SLASH_BUILTINS, compactRequest } from "./slash-commands.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

describe("compactRequest", () => {
  it("matches /compact with or without instructions, and nothing longer", () => {
    expect(compactRequest("/compact")).toEqual({ instructions: "" });
    expect(compactRequest("  /compact  keep decisions \n")).toEqual({ instructions: "keep decisions" });
    expect(compactRequest("/compactfoo")).toBeNull();
    expect(compactRequest("please /compact")).toBeNull();
  });
});

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slash-list-"));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const cwd = path.join(dir, "proj");
  fs.mkdirSync(path.join(cwd, ".claude", "commands"), { recursive: true });
  fs.writeFileSync(path.join(cwd, ".claude", "commands", "foo.md"), "---\ndescription: Do foo\n---\nbody\n");
  fs.writeFileSync(path.join(cwd, ".claude", "commands", "compact.md"), "---\ndescription: Mine\n---\nbody\n");
  const store = new NativeStore(":memory:");
  const sent: string[] = [];
  const host = new SessionHost({
    store,
    runnerFactory: () =>
      ({ canSteer: false, send: async (t: string) => void sent.push(t), close: async () => {} }) as never,
  });
  const workspaces = new WorkspaceManager({ store, root: path.join(dir, "ws") } as never);
  const tokenPath = path.join(dir, "token");
  const server = new NativeServer({
    host,
    store,
    workspaces,
    tokenPath,
    port: 0,
    routines: false,
    supportDir: dir,
    commandsHome: home,
  });
  const port = await server.start();
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const call = (method: string, url: string, body?: string): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const r = http.request(
        {
          host: "127.0.0.1",
          port,
          path: url,
          method,
          headers: { "x-squeak-token": token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        },
        (res) => {
          let b = "";
          res.on("data", (c: Buffer) => (b += c.toString()));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
        },
      );
      r.on("error", reject);
      r.end(body);
    });
  return { dir, cwd, store, host, server, sent, call };
}

describe("GET /native/sessions/:id/commands", () => {
  it("serves compact first, before and after a turn, then a Claude chat's disk skills without a duplicate compact", async () => {
    const t = await setup();
    try {
      const s = t.store.createSession({ cwd: t.cwd, agent: "claude", model: "m", permissionMode: "default" });
      const names = async (): Promise<string[]> =>
        (
          JSON.parse((await t.call("GET", `/native/sessions/${s.id}/commands`)).body).commands as { name: string }[]
        ).map((c) => c.name);
      const before = await names();
      expect(before[0]).toBe("compact");
      expect(before.filter((n) => n === "compact")).toHaveLength(1);
      expect(before).toContain("foo");
      const first = JSON.parse((await t.call("GET", `/native/sessions/${s.id}/commands`)).body).commands[0];
      expect(first).toEqual(SQUEAK_SLASH_BUILTINS[0]);
      await t.host.send(s.id, "hello");
      expect(await names()).toEqual(before);
    } finally {
      await t.server.stop();
    }
  });

  it("gives a Codex chat only the built-ins, and 404s an unknown chat", async () => {
    const t = await setup();
    try {
      const s = t.store.createSession({ cwd: t.cwd, agent: "codex", model: "m", permissionMode: "default" });
      const r = await t.call("GET", `/native/sessions/${s.id}/commands`);
      expect(JSON.parse(r.body)).toEqual({ commands: SQUEAK_SLASH_BUILTINS });
      expect((await t.call("GET", "/native/sessions/nope/commands")).status).toBe(404);
    } finally {
      await t.server.stop();
    }
  });
});

describe("POST /native/sessions/:id/compact", () => {
  it("passes the instructions, takes no body, and refuses a non-string", async () => {
    const t = await setup();
    try {
      const s = t.store.createSession({ cwd: t.cwd, agent: "claude", model: "m", permissionMode: "default" });
      const bad = await t.call("POST", `/native/sessions/${s.id}/compact`, JSON.stringify({ instructions: 5 }));
      expect(bad.status).toBe(400);
      const ok = await t.call(
        "POST",
        `/native/sessions/${s.id}/compact`,
        JSON.stringify({ instructions: "  keep decisions " }),
      );
      expect(JSON.parse(ok.body)).toEqual({ ok: true, queued: false });
      expect(t.sent.at(-1)).toBe("/compact keep decisions");
      // the chat is working now: a body-less compact queues instead of 409
      const none = await t.call("POST", `/native/sessions/${s.id}/compact`);
      expect(none.status).toBe(200);
      expect(JSON.parse(none.body)).toEqual({ ok: true, queued: true });
    } finally {
      await t.server.stop();
    }
  });
});
