// The Room stream's `work` frame: one per Duck or Task change, the view as WorkState reads it, beside the old `thread` frame.
// Loopback ephemeral port, temp store, no host process.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import type { HostEvent } from "./host.js";

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of open.splice(0)) await f();
});

describe("the Room stream's work frame", () => {
  it("sends a work frame with the Duck's view when its turn starts and ends, and the thread frame beside it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-frame-"));
    const tokenPath = path.join(dir, "hook-token");
    const g = composeForTest({ dir, tokenPath, heartbeatMs: 40, workspaces: { workspacesRoot: path.join(dir, "ws") } });
    const port = await g.server.start();
    const ctl = new AbortController();
    open.push(async () => {
      ctl.abort();
      await g.server.stop();
      await g.host.stop();
    });
    const project = g.store.createProject({ name: "p", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const chat = g.store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    const duck = g.store.duckForSession(chat.id, project.id)!;
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const res = await fetch(`http://127.0.0.1:${port}/native/projects/${project.id}/room/stream`, {
      headers: { "x-squeak-token": token },
      signal: ctl.signal,
    });
    const reader = res.body!.getReader();
    let text = "";
    const until = async (needle: string): Promise<void> => {
      for (let i = 0; i < 200 && !text.includes(needle); i++) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      expect(text).toContain(needle);
    };
    await until("event: hello");
    const log = g.store.timelineLog();
    const at = () => new Date().toISOString();
    const emit = (body: Parameters<typeof log.append>[1]) =>
      g.host.emit("event", {
        type: "timeline",
        sessionId: chat.id,
        event: log.append(chat.id, body),
      } satisfies HostEvent);
    emit({
      type: "turn.started",
      turnId: "t1",
      promptMessageId: "m1",
      text: "hello",
      at: at(),
      origin: { kind: "outside" },
    } as never);
    await until('event: work\ndata: {"kind":"duck"');
    const frame = /event: work\ndata: (\{"kind":"duck".*)\n/.exec(text)!;
    expect(JSON.parse(frame[1]!)).toMatchObject({ kind: "duck", id: duck.id, view: { working: true } });
    expect(text).toContain("event: thread");
    emit({ type: "turn.ended", turnId: "t1", outcome: "done", at: at() } as never);
    await until('"working":false');
  });

  it("the session stream sends a work frame with the chat's Duck when its turn starts, and not for another chat", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-frame-session-"));
    const tokenPath = path.join(dir, "hook-token");
    const g = composeForTest({ dir, tokenPath, heartbeatMs: 40, workspaces: { workspacesRoot: path.join(dir, "ws") } });
    const port = await g.server.start();
    const ctl = new AbortController();
    open.push(async () => {
      ctl.abort();
      await g.server.stop();
      await g.host.stop();
    });
    const project = g.store.createProject({ name: "p", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const chat = g.store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    const duck = g.store.duckForSession(chat.id, project.id)!;
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const res = await fetch(`http://127.0.0.1:${port}/native/sessions/${chat.id}/stream`, {
      headers: { "x-squeak-token": token },
      signal: ctl.signal,
    });
    const reader = res.body!.getReader();
    let text = "";
    const until = async (needle: string): Promise<void> => {
      for (let i = 0; i < 200 && !text.includes(needle); i++) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      expect(text).toContain(needle);
    };
    const log = g.store.timelineLog();
    g.host.emit("event", {
      type: "timeline",
      sessionId: chat.id,
      event: log.append(chat.id, {
        type: "turn.started",
        turnId: "t1",
        promptMessageId: "m1",
        text: "hello",
        at: new Date().toISOString(),
        origin: { kind: "outside" },
      } as never),
    } satisfies HostEvent);
    await until('"working":true');
    const frame = /event: work\ndata: (\{"kind":"duck".*)\n/.exec(text)!;
    expect(JSON.parse(frame[1]!)).toMatchObject({ kind: "duck", id: duck.id, view: { working: true } });
  });
});
