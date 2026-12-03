import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { RepoStates } from "./repo-state.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";
import { WorkspaceManager } from "./workspaces.js";

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
});

describe("GET /native/repo-events/stream", () => {
  it("says hello, then tells the Mac which Pond and Stream moved when git's answer may have changed", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "repo-events-")));
    const root = path.join(dir, "app");
    const streamDir = path.join(dir, "stream");
    // Two folders that look like repositories (a `.git` folder each) are all the state cache needs.
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.mkdirSync(path.join(streamDir, ".git"), { recursive: true });
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "git" });
    const ws = store.createWorkspace({
      projectId: project.id,
      name: "pip",
      path: streamDir,
      branch: "sq/pip",
    });
    const repoStates = new RepoStates();
    const host = new SessionHost({
      store,
      repoStates,
      runnerFactory: (_s: SessionRow, h: RunnerHooks): Runner => ({
        canSteer: false,
        send: async () => h.onStatus("working"),
        steer: async () => false,
        interrupt: async () => {},
        setPermissionMode: async () => {},
        close: async () => {},
      }),
    });
    const tokenPath = path.join(dir, "hook-token");
    const server = new NativeServer({
      host,
      store,
      workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
      tokenPath,
      port: 0,
      heartbeatMs: 50,
    });
    const port = await server.start();
    const controller = new AbortController();
    stops.push(async () => {
      controller.abort();
      repoStates.close();
      await server.stop();
      await host.stop();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const token = fs.readFileSync(tokenPath, "utf8").trim();

    const anon = await fetch(`http://127.0.0.1:${port}/native/repo-events/stream`);
    expect(anon.status).toBe(401);

    const res = await fetch(`http://127.0.0.1:${port}/native/repo-events/stream`, {
      headers: { "x-squeak-token": token },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    let text = "";
    const until = async (needle: string): Promise<void> => {
      while (!text.includes(needle)) {
        const next = await reader.read();
        if (next.done) throw new Error(`stream closed before ${needle}`);
        text += new TextDecoder().decode(next.value);
      }
    };
    await until("event: hello");

    // The host saw a Duck work in the Stream's folder: a Mac that asks again gets a fresh answer.
    repoStates.bump(streamDir);
    await until("event: repo");
    expect(text).toContain(JSON.stringify({ projectId: project.id, workspaceId: ws.id }));

    repoStates.bump(root);
    await until(`data: ${JSON.stringify({ projectId: project.id })}`);
  });
});
