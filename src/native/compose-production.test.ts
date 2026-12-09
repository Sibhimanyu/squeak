import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { composeForTest, type TestGraph } from "../test-support/compose.js";
import { type PullRequestInfo } from "./git-actions.js";

// What the production graph (`composeNative`) does that the old thin graph, or main.ts's own wiring, did not. Each test
// builds the graph the daemon builds, through `composeForTest`, and proves one behaviour.

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const f of cleanups.splice(0)) await f();
});

const tmp = (name: string): string => fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));

const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};

describe("composeNative: what the daemon now does that its thin test graph and main.ts's wiring did not", () => {
  it("honours a project's own askBeforeStarting and maxWorkingDucks when Tasks start", () => {
    const g = composeForTest();
    const project = g.store.createProject({
      name: "app",
      rootPath: tmp("rules"),
      defaultBranch: "main",
      kind: "folder",
    });
    expect(g.tasks.taskBook.rules(project.id)).toMatchObject({ askBeforeStarting: false, maxWorkingDucks: 4 });
    g.store.saveProjectSettings({
      ...g.store.getProjectSettings(project.id),
      projectId: project.id,
      askBeforeStarting: true,
      maxWorkingDucks: 2,
    });
    expect(g.tasks.taskBook.rules(project.id)).toMatchObject({ askBeforeStarting: true, maxWorkingDucks: 2 });
  });

  it("gives the agent tools recoverStream when Flotilla is on, so recover_stream works in production", async () => {
    const g = composeForTest({ flotilla: { location: null }, routines: false });
    cleanups.push(async () => {
      g.flotilla?.stop();
      await g.server.stop();
      await g.host.stop();
    });
    await g.server.start();
    const folder = tmp("recover");
    const project = g.store.createProject({ name: "app", rootPath: folder, defaultBranch: "main", kind: "folder" });
    const s = g.store.createSession({
      cwd: folder,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "A",
    });
    g.store.duckForSession(s.id, project.id);
    const endpoint = g.server.mcpEndpoint(s.id)!;
    const res = await fetch(endpoint.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${endpoint.token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "recover_stream", arguments: {} },
      }),
    });
    const result = ((await res.json()) as { result: { content: { text: string }[] } }).result;
    // The chat's folder is there, so the move is refused for its own reason; it is never "unavailable here".
    expect(result.content[0]!.text).not.toMatch(/Recovery is unavailable here/);
  });

  // The Room's `deliver` honouring `woke` (a Closed Duck's Stream cleaned up while it rested): stream-missing.test.ts,
  // "A Closed Duck whose Stream was cleaned up ... returns to the Pond", covers the person's message path through the
  // composed graph; the mention path is this one.
  it("restores a Closed Duck's cleaned-up Stream before the Room's mention reaches it (deliver honours `woke`)", async () => {
    const root = tmp("woke");
    const gone = path.join(root, "gone-stream");
    const g = composeForTest({
      routines: false,
      host: { checkFolders: true, runnerFactory: () => ({}) as never },
    });
    cleanups.push(() => g.host.stop());
    const returnToPond = vi.spyOn(g.placement, "returnToPond").mockRejectedValue(new Error("no pond in this test"));
    const project = g.store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" });
    const s = g.store.createSession({
      cwd: gone,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Ruby",
    });
    const duck = g.store.duckForSession(s.id, project.id);
    g.store.updateDuck(duck!.id, { name: "Ruby", state: "closed" });
    g.room.personPost(project.id, "@Ruby are you there?");
    // One move from `deliver`'s own restore of a woken Duck, one from the host's recovery as the message is sent. A
    // delivery that ignored `woke` (main.ts's old one) would make only the second.
    await until(() => returnToPond.mock.calls.length >= 2);
    expect(g.store.duckOf(s.id).state).toBe("open");
  });

  it("feeds the Pond Dashboard's pull request from the one PondStreams, and a done post reads the same memo", async () => {
    const root = tmp("pr");
    const feat = tmp("pr-feat");
    const g: TestGraph = composeForTest({
      routines: false,
      pondStreams: {
        runGit: async (_dir, args) => {
          if (args[0] === "rev-list") return "0 2\n";
          if (args[0] === "status") return "";
          if (args[0] === "rev-parse") return "tip1\n";
          if (args[0] === "worktree") {
            return `worktree ${root}\nHEAD tip0\nbranch refs/heads/main\n\nworktree ${feat}\nHEAD tip1\nbranch refs/heads/feat\n`;
          }
          throw new Error(`unexpected git ${args.join(" ")}`);
        },
      },
    });
    const pr: PullRequestInfo = {
      number: 7,
      url: "https://example.test/pull/7",
      state: "open",
      draft: false,
      mergeable: true,
      checks: "passing",
    };
    const read = vi.spyOn(g.git, "pullRequestOf").mockResolvedValue(pr as never);
    const project = g.store.createProject({ name: "app", rootPath: root, defaultBranch: "main" });
    g.store.createWorkspace({ projectId: project.id, name: "feat", path: feat, branch: "feat" });
    const streams = (): Array<{ branch: string; pr?: { number: number } }> =>
      (g.pondStreams.read()[project.id] ?? []) as Array<{ branch: string; pr?: { number: number } }>;
    await until(() => streams().find((v) => v.branch === "feat")?.pr?.number === 7);
    expect(read).toHaveBeenCalled();
    // The url rides the same cached read: the Stream page opens it without asking again.
    expect(streams().find((v) => v.branch === "feat")?.pr).toMatchObject({ url: "https://example.test/pull/7" });
  });

  it("attaches Flotilla's bridge to the host before host.start(), so it sees what start emits", () => {
    const plain = composeForTest();
    const ponds = composeForTest({ flotilla: { location: null } });
    cleanups.push(() => ponds.flotilla?.stop());
    // Built at compose time, not after `host.start()`: its listeners are on the host already.
    expect(ponds.host.listenerCount("event")).toBeGreaterThan(plain.host.listenerCount("event"));
  });
});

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
