import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { NativeHostClient } from "./client.js";
import { SessionHost } from "./host.js";
import { Placement } from "./placement.js";
import { PondStreams } from "./pond-streams.js";
import { PondStreamsSnapshot } from "./pond-streams-snapshot.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

describe("GET /native/pond-streams (11.3a)", () => {
  it("serves every Pond's Streams, Ducks as ids, and a 20-Pond payload stays small", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pond-streams-route-"));
    const store = new NativeStore(":memory:");
    const host = new SessionHost({ store });
    const tokenPath = path.join(dir, "hook-token");
    const workspaces = new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws"), gitUser: "t" });
    const srv = new NativeServer({
      host,
      store,
      workspaces,
      tokenPath,
      port: 0,
      routines: false,
      pondStreams: new PondStreamsSnapshot({
        store,
        streams: new PondStreams({
          store,
          placement: new Placement({ store, workspaces }),
          runGit: async () => {
            throw new Error("no git");
          },
        }),
      }),
    });
    open.push(async () => {
      await srv.stop();
      await host.stop();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    // 20 Ponds, each with Main and 4 Streams, one Duck in each Stream and one in Main.
    const ponds: string[] = [];
    for (let p = 0; p < 20; p++) {
      const project = store.createProject({
        name: `pond${p}`,
        rootPath: path.join(dir, `p${p}`),
        defaultBranch: "main",
      });
      ponds.push(project.id);
      for (let w = 0; w < 5; w++) {
        const ws =
          w < 4
            ? store.createWorkspace({
                projectId: project.id,
                name: `stream-${w}`,
                path: path.join(dir, "ws", `p${p}-${w}`),
                branch: `sq/stream-${w}`,
              })
            : null;
        const s = store.createSession({
          cwd: path.join(dir, `p${p}`),
          agent: "claude",
          model: "m",
          permissionMode: "default",
          title: `Duck ${w}`,
          workspaceId: null,
        });
        const duck = store.duckForSession(s.id, project.id)!;
        if (ws) store.joinDuckStream(duck.id, ws.id);
      }
    }
    const port = await srv.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const client = new NativeHostClient({ baseUrl: `http://127.0.0.1:${port}`, token });
    const streams = await client.pondStreams();
    expect(Object.keys(streams).sort()).toEqual([...ponds].sort());
    expect(streams[ponds[0]!]!.map((s) => s.main)).toEqual([true, false, false, false, false]);
    expect(typeof streams[ponds[0]!]![1]!.ducks[0]).toBe("string");
    const bytes = Buffer.byteLength(JSON.stringify(streams));
    // Measured 34,381 bytes (about 340 bytes per Stream, with hasRow and path) at 20 Ponds x 5 Streams.
    expect(bytes).toBeLessThan(40_000);
  });
});
