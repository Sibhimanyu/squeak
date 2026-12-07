import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { NativeHostClient } from "./client.js";
import { composeForTest } from "../test-support/compose.js";

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

describe("the host's room moments route, read through the daemon's client", () => {
  it("lists ponds, reports asks after the cursor, and the Task action approves or drops", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moments-srv-"));
    const tokenPath = path.join(dir, "hook-token");
    const {
      store,
      host,
      room,
      tasks,
      server: srv,
    } = composeForTest({
      dir,
      tokenPath,
      workspaces: { workspacesRoot: path.join(dir, "ws") },
    });
    const port = await srv.start();
    open.push(async () => {
      await srv.stop();
      await host.stop();
    });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "moments-pond-"));
    const project = store.createProject({ name: "Shop", rootPath: root, defaultBranch: "main", kind: "folder" });
    const duck = store.createSession({
      cwd: root,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Maple",
    });
    store.updateDuck(store.duckForSession(duck.id, project.id)!.id, { name: "Maple" });
    const client = new NativeHostClient({
      baseUrl: `http://127.0.0.1:${port}`,
      token: () => fs.readFileSync(tokenPath, "utf8").trim(),
    });

    expect(await client.listProjects()).toEqual([{ id: project.id, name: "Shop" }]);
    room.agentPost(duck, { kind: "working", text: "Starting" });
    room.post({
      projectId: project.id,
      author: { kind: "person", id: "ava", name: "Ava" },
      kind: "message",
      level: "room",
      text: "hello",
    });
    room.agentPost(duck, { kind: "message", text: "@Ava Which database?" });
    const first = await client.roomMoments(project.id, 0);
    expect(first.pond).toBe("Shop");
    expect(first.asks).toMatchObject([{ duck: "Maple", text: "@Ava Which database?" }]);
    expect((await client.roomMoments(project.id, first.latestSeq)).asks).toEqual([]);
    expect((await client.roomMoments(project.id, Number.MAX_SAFE_INTEGER)).asks).toEqual([]);

    // A Member's Task waits for approval; the client's Task action is the host's own.
    const post = room.post({
      projectId: project.id,
      author: { kind: "person", id: "m-aarav", name: "Aarav" },
      kind: "message",
      level: "room",
      text: "please add dark mode",
    });
    const made = tasks.fromMessage(project.id, post.id, undefined, {
      memberId: "m-aarav",
      name: "Aarav",
      canStart: false,
    });
    const waiting = await client.roomMoments(project.id, first.latestSeq);
    expect(waiting.approvals).toMatchObject([{ id: made.id, by: "Aarav" }]);
    await client.actTask(project.id, made.id, "drop");
    expect((await client.roomMoments(project.id, first.latestSeq)).approvals).toEqual([]);
    await expect(client.actTask(project.id, made.id, "approve")).rejects.toMatchObject({ status: 409 });
  });
});
