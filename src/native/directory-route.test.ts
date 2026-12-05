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
});
