import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

describe("the Pond list carries checkWork", () => {
  it("a project Pond says what its folder offers, a joined Pond has no field", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "directory-check-work-"));
    const withTests = path.join(dir, "with-tests");
    const empty = path.join(dir, "empty");
    const scripted = path.join(dir, "scripted");
    for (const f of [withTests, empty, scripted]) fs.mkdirSync(f);
    fs.writeFileSync(path.join(withTests, "package.json"), JSON.stringify({ scripts: { test: "vitest" } }));
    fs.writeFileSync(path.join(scripted, "conductor.json"), JSON.stringify({ scripts: { run: "npm start" } }));

    const store = new NativeStore(":memory:");
    const host = new SessionHost({
      store,
      runnerFactory: () => ({ canSteer: false, send: async () => {}, close: async () => {} }) as never,
    });
    const server = new NativeServer({
      host,
      store,
      workspaces: new WorkspaceManager({ store }),
      tokenPath: path.join(dir, "token"),
      port: 0,
      routines: false,
      supportDir: dir,
      flotilla: {
        handle: async () => false,
        records: async () => [{ id: "rec-j", name: "Theirs", role: "member", status: "active", memberCount: 2 }],
      },
    });
    try {
      const a = store.createProject({ name: "a", rootPath: withTests, defaultBranch: "main" });
      const b = store.createProject({ name: "b", rootPath: empty, defaultBranch: "main" });
      const c = store.createProject({ name: "c", rootPath: scripted, defaultBranch: "main" });
      const { ponds } = await server.directory();
      const of = (id: string) => ponds.find((p) => p.id === id);
      expect(of(a.id)?.checkWork).toEqual({ found: ["tests"], line: "Ducks can check their work here" });
      expect(of(b.id)?.checkWork).toEqual({ found: [], line: "No tests found" });
      expect(of(c.id)?.checkWork).toEqual({ found: ["run"], line: "Ducks can check their work here" });
      const joined = ponds.find((p) => p.kind === "joined");
      expect(joined).toBeDefined();
      expect(joined?.checkWork).toBeUndefined();
    } finally {
      store.close();
    }
  });
});
