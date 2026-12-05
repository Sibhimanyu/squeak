import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

describe("composeNative: the one native graph", () => {
  it("builds every part the daemon runs on, so a test graph is never the thin one", () => {
    const g = composeForTest();
    for (const part of [
      g.board,
      g.files,
      g.decider,
      g.splitter,
      g.finishWriters,
      g.summaryWriters,
      g.view,
      g.tools,
      g.git,
      g.taskFolders,
      g.starter,
      g.placement,
    ]) {
      expect(part).toBeDefined();
    }
    // One instance of each shared part: the server, the tasks and the tools all hold the graph's own.
    expect(g.server.room).toBe(g.room);
    expect(g.server.tasks).toBe(g.tasks);
    expect(g.server.view).toBe(g.view);
    expect(g.server.starter).toBe(g.starter);
    expect(g.server.placement).toBe(g.placement);
    expect(g.tasks.folders).toBe(g.taskFolders);
  });

  it("has no Flotilla unless one is asked for, and asks nothing of it then", () => {
    const g = composeForTest();
    expect(g.flotilla).toBeNull();
  });

  it("builds Flotilla as one explicit dependency, local ponds only when no cloud is given", async () => {
    const g = composeForTest({ flotilla: { location: null } });
    stops.push(async () => g.flotilla?.stop());
    expect(g.flotilla).not.toBeNull();
    expect(g.flotilla?.service).not.toBeNull();
  });

  it("takes the true externals through overrides, never an internal module", () => {
    const now = () => 42;
    const g = composeForTest({ room: { now }, host: { idleMs: 1234 } });
    expect(g.room).toBeDefined();
    expect(g.host).toBeDefined();
  });

  it("keeps main.ts on this one function: it composes, and builds no part of the graph itself", () => {
    const main = fs.readFileSync(path.join(here, "main.ts"), "utf8");
    expect(main).toContain("composeNative(");
    for (const own of ["new NativeServer(", "new Room(", "new RoomTasks(", "new SessionHost(", "new ChatStarter("]) {
      expect(main).not.toContain(own);
    }
  });

  it("keeps the server from building a graph of its own", () => {
    const server = fs.readFileSync(path.join(here, "server.ts"), "utf8");
    for (const own of ["new Room(", "new RoomTasks(", "new ChatStarter(", "new GitActions(", "new PondBoard("]) {
      expect(server).not.toContain(own);
    }
  });
});
