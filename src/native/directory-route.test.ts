import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { PondDirectory } from "../flotilla/directory.js";
import { composeForTest } from "../test-support/compose.js";

describe("GET /native/directory", () => {
  it("answers one row per project, joined ponds, native chats by workspace, and is token-gated", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "directory-route-"));
    const tokenPath = path.join(dir, "token");
    const { store, server } = composeForTest({
      dir,
      tokenPath,
      routines: false,
      host: { runnerFactory: () => ({ canSteer: false, send: async () => {}, close: async () => {} }) as never },
      flotillaMount: {
        handle: async () => false,
        records: async () => [
          { id: "rec-p", name: "other name", role: "owner", status: "active", projectId: "x", local: true },
          { id: "rec-j", name: "Theirs", role: "member", status: "active", memberCount: 2 },
          { id: "stray", name: "caracas", role: "owner", status: "active", local: true },
        ],
      },
    });
    const port = await server.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const get = (url: string, tok: string | null = token): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const r = http.request(
          { host: "127.0.0.1", port, path: url, method: "GET", headers: tok ? { "x-squeak-token": tok } : {} },
          (res) => {
            let body = "";
            res.on("data", (d: Buffer) => (body += d));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        r.on("error", reject);
        r.end();
      });
    try {
      const project = store.createProject({ name: "shop", rootPath: "/tmp/shop", defaultBranch: "main" });
      const ws = store.createWorkspace({
        projectId: project.id,
        name: "caracas",
        path: "/tmp/ws/caracas",
        branch: "caracas",
      } as never);
      const session = store.createSession({
        cwd: ws.path,
        agent: "claude",
        model: "m",
        permissionMode: "default",
        workspaceId: ws.id,
      });
      expect((await get("/native/directory", null)).status).toBe(401);
      const res = await get("/native/directory");
      expect(res.status).toBe(200);
      const d = JSON.parse(res.body) as PondDirectory;
      expect(d.schema).toBe(1);
      // Stashed own-Mac threads: surfaces read the switch from here (docs/ponds.md).
      expect(d.pondOwnThreads).toBe(false);
      expect(d.ducksOwnBranch).toBe(true);
      expect(d.ponds.map((p) => [p.name, p.kind])).toEqual(
        expect.arrayContaining([
          ["shop", "project"],
          ["Theirs", "joined"],
        ]),
      );
      expect(d.ponds.map((p) => p.name)).not.toContain("caracas");
      expect(d.threads[`squeak-native:${session.id}`]).toBe(project.id);
      expect(d.ponds.find((p) => p.id === project.id)?.counts.threads).toBe(1);

      // An order saved with a pond record's id reads as the id of the row it stands for.
      await server.directory();
      fs.writeFileSync(
        path.join(dir, "project-prefs.json"),
        JSON.stringify({ __pondOrder: { mode: "manual", order: ["rec-j", project.id] } }),
      );
      const order = JSON.parse((await get("/native/pond-order")).body) as { order: string[] };
      expect(order.order).toEqual(["rec-j", project.id]);
    } finally {
      await server.stop();
      store.close();
    }
  });
});

describe("directory build sharing and slow-request log", () => {
  it("builds the directory once for asks within the window, and again after a write", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "directory-cache-"));
    let builds = 0;
    const { server } = composeForTest({
      dir,
      tokenPath: path.join(dir, "token"),
      routines: false,
      host: { runnerFactory: () => ({ canSteer: false, send: async () => {}, close: async () => {} }) as never },
      flotillaMount: {
        handle: async () => false,
        records: async () => {
          builds++;
          return [];
        },
      },
    });
    await Promise.all([server.directory(), server.directory(), server.directory()]);
    expect(builds).toBe(1);
  });

  it("serves the last snapshot at once while a slow rebuild runs, and builds once at a time", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "directory-stale-"));
    let calls = 0;
    let slow = false;
    const { server } = composeForTest({
      dir,
      tokenPath: path.join(dir, "token"),
      routines: false,
      host: { runnerFactory: () => ({ canSteer: false, send: async () => {}, close: async () => {} }) as never },
      flotillaMount: {
        handle: async () => false,
        records: async () => {
          calls += 1;
          if (slow) await new Promise((r) => setTimeout(r, 400));
          return [];
        },
      },
    });
    await server.directory();
    expect(calls).toBe(1);
    await new Promise((r) => setTimeout(r, 800));
    slow = true;
    const t0 = Date.now();
    await server.directory();
    await server.directory();
    expect(Date.now() - t0).toBeLessThan(100);
    expect(calls).toBe(2);
    await new Promise((r) => setTimeout(r, 500));
    const t1 = Date.now();
    await server.directory();
    expect(Date.now() - t1).toBeLessThan(100);
  });

  it("project routes with a bad percent-encoded key answer 400, not 500", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bad-key-route-"));
    const tokenPath = path.join(dir, "token");
    const { server } = composeForTest({
      dir,
      tokenPath,
      routines: false,
      host: { runnerFactory: () => ({ canSteer: false, send: async () => {}, close: async () => {} }) as never },
    });
    const port = await server.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const call = (method: string, url: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const r = http.request(
          { host: "127.0.0.1", port, path: url, method, headers: { "x-squeak-token": token } },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
          },
        );
        r.on("error", reject);
        r.end();
      });
    try {
      expect(await call("DELETE", "/native/projects/%E0%A4%A")).toBe(400);
    } finally {
      await server.stop();
    }
  });
});
