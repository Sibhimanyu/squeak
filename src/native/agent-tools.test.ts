/* eslint-disable @typescript-eslint/no-explicit-any -- JSON-RPC replies are read loosely in tests */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  AgentTools,
  handleMcpMessage,
  isReadOnlySqueakTool,
  isSqueakTool,
  mcpTokenFor,
  mcpTokenValid,
  TOOLS,
} from "./agent-tools.js";
import { Room } from "./room.js";
import { askOfRequest } from "./room-turns.js";
import { LIMITS } from "./limits.js";
import { builtinChatModels } from "./model-catalog.js";
import { codexMcpConfig } from "./codex-runner.js";
import { START_FROM_ROOM } from "../shared/pond-policy.js";
import { SessionHost } from "./host.js";
import { mcpEndpointAt, NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";
import { WorkspaceManager } from "./workspaces.js";

interface Harness {
  base: string;
  store: NativeStore;
  host: SessionHost;
  server: NativeServer;
  sent: { session: string; text: string }[];
  dir: string;
}

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

async function start(): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-tools-"));
  const store = new NativeStore(":memory:");
  const sent: { session: string; text: string }[] = [];
  const host = new SessionHost({
    store,
    runnerFactory: (s: SessionRow, h: RunnerHooks): Runner => ({
      canSteer: false,
      send: async (text) => {
        sent.push({ session: s.id, text });
        h.onStatus("working");
      },
      steer: async () => false,
      interrupt: async () => {},
      setPermissionMode: async () => {},
      close: async () => {},
    }),
  });
  const server = new NativeServer({
    host,
    store,
    workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
    tokenPath: path.join(dir, "hook-token"),
    port: 0,
  });
  const port = await server.start();
  open.push(async () => {
    await server.stop();
    await host.stop();
  });
  return { base: `http://127.0.0.1:${port}`, store, host, server, sent, dir };
}

const chat = (h: Harness, cwd: string, title: string): SessionRow =>
  h.store.createSession({ cwd, agent: "claude", model: "sonnet", permissionMode: "default", title });

async function rpc(
  h: Harness,
  sessionId: string,
  body: unknown,
  token?: string,
): Promise<{ status: number; json: Record<string, any> }> {
  const endpoint = h.server.mcpEndpoint(sessionId)!;
  const res = await fetch(endpoint.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token ?? endpoint.token}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const callTool = async (h: Harness, sessionId: string, name: string, args: Record<string, unknown> = {}) =>
  (await rpc(h, sessionId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).json
    .result as { content: { text: string }[]; isError?: boolean };

describe("agent tools over MCP", () => {
  it("speaks the MCP handshake and lists Squeak's tools", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    const init = await rpc(h, a.id, {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    });
    expect(init.json.result.serverInfo.name).toBe("squeak");
    expect((await rpc(h, a.id, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = await rpc(h, a.id, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.json.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["stream_changes", "page_person", "start_chat"]));
    expect(names).not.toContain("send_to_chat");
    for (const old of [
      "workspace_diff",
      "review_comments",
      "add_review_comment",
      "resolve_review_comment",
      "notify_user",
      "update_progress",
      "set_target_branch",
      "terminal_output",
    ]) {
      expect(names).not.toContain(old);
    }
  });

  it("still answers the old tool names and input keys, mapped to the new handlers", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    const add = await callTool(h, a.id, "add_review_comment", { file: "src/y.ts", line: 2, comment: "old style" });
    expect(add.isError).toBeFalsy();
    const listed = (await callTool(h, a.id, "review_comments", { file: "src/y.ts" })).content[0]!.text;
    expect(listed).toContain("src/y.ts:2");
    const id = /\[([0-9a-f-]+)\]/.exec(listed)![1]!;
    expect((await callTool(h, a.id, "resolve_review_comment", { id })).isError).toBeFalsy();
    expect((await callTool(h, a.id, "notify_user", { message: "hi" })).isError).toBeFalsy();
    expect((await callTool(h, a.id, "update_progress", { steps: ["x"] })).isError).toBeFalsy();
    const out = await callTool(h, a.id, "terminal_output", { source: "run_script", maxLines: 3 });
    expect(out.content[0]!.text).toMatch(/no scripts' output/);
    expect(isReadOnlySqueakTool("mcp__squeak__workspace_diff")).toBe(true);
    expect(isSqueakTool("mcp__squeak__notify_user")).toBe(true);
  });

  it("refuses another chat's token, the control token and unknown chats", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    const b = chat(h, h.dir, "B");
    const bToken = h.server.mcpEndpoint(b.id)!.token;
    expect((await rpc(h, a.id, { jsonrpc: "2.0", id: 1, method: "tools/list" }, bToken)).status).toBe(401);
    const control = fs.readFileSync(path.join(h.dir, "hook-token"), "utf8").trim();
    expect((await rpc(h, a.id, { jsonrpc: "2.0", id: 1, method: "tools/list" }, control)).status).toBe(401);
    expect(mcpTokenValid(control, a.id, mcpTokenFor(control, a.id))).toBe(true);
    // The control routes still need the control token, not a chat's.
    const res = await fetch(`${h.base}/native/sessions`, { headers: { "x-squeak-token": bToken } });
    expect(res.status).toBe(401);
  });

  it("agents look at each other's chats: list and read (there is no direct send; they talk in the room)", async () => {
    const h = await start();
    const a = chat(h, h.dir, "Planner");
    const b = chat(h, h.dir, "Builder");
    expect((await callTool(h, a.id, "list_chats")).content[0]!.text).toContain(b.id);
    h.host["store"].appendMessage(b.id, "agent", "assistant", {
      message: { content: [{ type: "text", text: "Parser done" }] },
    });
    expect((await callTool(h, a.id, "read_chat", { chatId: b.id })).content[0]!.text).toContain("Parser done");
    const gone = await callTool(h, a.id, "send_to_chat", { chatId: b.id, message: "hi" });
    expect(gone.isError).toBe(true);
    expect(h.sent).toHaveLength(0);
  });

  it("the same refusal twice in a row stops retries: a stop result and one person-facing line, none on a third try (07.9b)", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    const posts: { kind: string; payload: any }[] = [];
    let clock = 1_000_000;
    const tools = new AgentTools({
      store: h.store,
      send: async () => ({ queued: false }),
      create: async (spec) => h.store.createSession({ ...spec, title: spec.title ?? null }),
      post: (_id, kind, payload) => void posts.push({ kind, payload }),
      now: () => clock,
    });
    const send = () => tools.call(a.id, "start_chat", { message: "hi" });
    for (let i = 0; i < LIMITS.startsPerHour; i++) await send();
    posts.length = 0;
    // First refusal: the usual wait sentence, nothing said to the person.
    await expect(send()).rejects.toThrow(/Wait until/);
    expect(posts).toHaveLength(0);
    // Same refusal again: a short stop sentence and exactly one line for the person.
    const second = await send().catch((e: Error) => e.message);
    expect(second).toMatch(/^Stop\b/);
    expect(second).not.toMatch(/Wait until/);
    expect(posts.filter((p) => p.kind === "squeak/notify")).toHaveLength(1);
    // A third try still stops and says nothing more.
    await expect(send()).rejects.toThrow(/^Stop\b/);
    expect(posts.filter((p) => p.kind === "squeak/notify")).toHaveLength(1);
    // Once the hour passes the ledger forgets and a send goes through again.
    clock += 3_700_000;
    await expect(send()).resolves.toMatch(/Started chat/);
  });

  it("start_chat opens a chat in the same folder that never has wider permissions", async () => {
    const h = await start();
    const a = h.store.createSession({
      cwd: h.dir,
      agent: "claude",
      model: "opus",
      permissionMode: "acceptEdits",
      title: "A",
    });
    const r = await callTool(h, a.id, "start_chat", { message: "Write tests", agent: "codex", model: "gpt-5.6-terra" });
    expect(r.isError).toBeFalsy();
    const child = h.store.listSessions().find((s) => s.id !== a.id)!;
    expect(child.cwd).toBe(h.dir);
    expect(child.agent).toBe("codex");
    expect(child.permissionMode).toBe("default");
    expect(h.sent.at(-1)!.text).toContain("Write tests");
  });

  it("start_chat with another agent that has no chat yet takes the catalog's default, not an error", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    const first = await callTool(h, a.id, "start_chat", { message: "x", agent: "codex" });
    expect(first.isError).toBeFalsy();
    const child = h.store.listSessions().find((s) => s.id !== a.id)!;
    expect(child.agent).toBe("codex");
    const models = builtinChatModels().filter((m) => m.agent === "codex");
    expect(child.model).toBe((models.find((m) => m.favorite) ?? models[0]!).id);
  });

  it("start_chat with another agent and no model uses a model that agent already runs, never 'default'", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    h.store.createSession({ cwd: h.dir, agent: "codex", model: "gpt-5.6-terra", permissionMode: "default" });
    const ok = await callTool(h, a.id, "start_chat", { message: "x", agent: "codex" });
    expect(ok.isError).toBeFalsy();
    const models = h.store.listSessions().map((s) => s.model);
    expect(models).not.toContain("default");
    expect(models.filter((m) => m === "gpt-5.6-terra")).toHaveLength(2);
  });

  it("start_chat asks the Pond's start answer: refused with the policy's sentence, allowed for the Owner's own Pond", async () => {
    const h = await start();
    const project = h.store.createProject({ name: "Shared", rootPath: h.dir, defaultBranch: "main", kind: "folder" });
    const a = chat(h, h.dir, "A");
    const asked: [string, string][] = [];
    let verdict: { ok: true } | { ok: false; sentence: string } = {
      ok: false,
      sentence: START_FROM_ROOM,
    };
    const tools = new AgentTools({
      store: h.store,
      send: async () => ({ queued: false }),
      create: async (spec) => h.store.createSession({ ...spec, title: spec.title ?? null }),
      post: () => undefined,
      startGate: (projectId, sessionId) => (asked.push([projectId, sessionId]), verdict),
    });
    await expect(tools.call(a.id, "start_chat", { message: "x" })).rejects.toThrow(START_FROM_ROOM);
    expect(asked).toEqual([[project.id, a.id]]);
    expect(h.store.listSessions()).toHaveLength(1);
    // The Owner's own Pond (or a project with no Pond record) is always allowed.
    verdict = { ok: true };
    await expect(tools.call(a.id, "start_chat", { message: "x" })).resolves.toMatch(/Started chat/);
    expect(h.store.listSessions()).toHaveLength(2);
  });

  it("start_chat posts 'Upma started Kiwi to check the tests' and a refused start posts nothing (16.3)", async () => {
    const store = new NativeStore(":memory:");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "start-line-"));
    const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const room = new Room({ store, ownerName: () => "Sam", members: () => 1, deliver: async () => {} });
    const a = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Upma" });
    store.attachSessionToDuck(store.createDuck({ projectId: project.id, name: "Upma" }).id, a.id);
    let verdict: { ok: true } | { ok: false; sentence: string } = { ok: false, sentence: START_FROM_ROOM };
    const tools = new AgentTools({
      store,
      room,
      send: async () => ({ queued: false }),
      create: async (spec: any) => {
        const child = store.createSession({ ...spec, title: spec.title ?? null });
        store.attachSessionToDuck(store.createDuck({ projectId: project.id, name: "Kiwi" }).id, child.id);
        return child;
      },
      post: () => {},
      startGate: () => verdict,
    } as never);
    const lines = () => store.roomPosts(project.id, { limit: 10 }).map((p) => p.text);
    await expect(tools.call(a.id, "start_chat", { message: "x", title: "Check the tests" })).rejects.toThrow(
      START_FROM_ROOM,
    );
    expect(lines()).toEqual([]);
    verdict = { ok: true };
    await tools.call(a.id, "start_chat", { message: "x", title: "Check the tests" });
    expect(lines()).toEqual(["Upma started Kiwi to check the tests"]);
  });

  it("terminal_output reads the run and setup scripts and refuses a chat without a workspace", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    const none = await callTool(h, a.id, "script_output");
    expect(none.isError).toBe(true);
    expect(none.content[0]!.text).toMatch(/not in a Squeak stream/);

    const tools = new AgentTools({
      store: h.store,
      send: async () => ({ queued: false }),
      create: async () => a,
      post: () => {},
      workspaces: {
        runStatus: () => ({ running: true, logTail: "one\ntwo\nthree\n" }),
        getLog: () => ({ state: "ready", log: "npm ci done\n" }),
      },
    });
    const w = h.store.createSession({
      cwd: h.dir,
      agent: "claude",
      model: "sonnet",
      permissionMode: "default",
      workspaceId: "w1",
    });
    expect(await tools.call(w.id, "script_output", { lines: 2 })).toBe("Run script (running):\ntwo\nthree");
    expect(await tools.call(w.id, "script_output", { script: "setup" })).toContain("npm ci done");
    await expect(tools.call(w.id, "script_output", { script: "terminal" })).rejects.toThrow(/run, setup/);
    expect(TOOLS.find((t) => t.name === "script_output")!.description).toMatch(/not included/);
  });

  it("notes, progress and review comments land in the chat and the store", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    await callTool(h, a.id, "page_person", { message: "PR is ready" });
    await callTool(h, a.id, "set_progress", { steps: ["Plan", "Build", "Test"], current: 1, status: "building" });
    const add = await callTool(h, a.id, "add_review_note", { path: "src/x.ts", line: 3, text: "rename this" });
    expect(add.isError).toBeFalsy();
    const listed = (await callTool(h, a.id, "list_review_notes")).content[0]!.text;
    expect(listed).toContain("src/x.ts:3");
    const id = /\[([0-9a-f-]+)\]/.exec(listed)![1]!;
    expect((await callTool(h, a.id, "resolve_review_note", { id })).isError).toBeFalsy();
    expect((await callTool(h, a.id, "list_review_notes")).content[0]!.text).toBe("No open review notes.");
    const kinds = h.store.messagesAfter(a.id).map((m) => m.kind);
    expect(kinds).toEqual(expect.arrayContaining(["squeak/notify", "squeak/progress", "squeak/review-comment"]));
  });
});

describe("show_image", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );

  it("posts an image card for a file in the chat's folder, with a caption", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    fs.mkdirSync(path.join(h.dir, "docs"));
    fs.writeFileSync(path.join(h.dir, "docs", "chart.png"), png);
    const r = await callTool(h, a.id, "show_image", { path: "docs/chart.png", caption: "Q3 revenue" });
    expect(r.isError).toBeFalsy();
    const card = h.store.messagesAfter(a.id).find((m) => m.kind === "squeak/image");
    const payload = card!.payload as { path: string; name: string; caption: string | null };
    expect(payload.path).toBe(fs.realpathSync(path.join(h.dir, "docs", "chart.png")));
    expect(payload.name).toBe("chart.png");
    expect(payload.caption).toBe("Q3 revenue");
  });

  it("refuses a missing file, a non-image, a symlink out of the allowed folders and a path-less call", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    fs.writeFileSync(path.join(h.dir, "notes.txt"), "x");
    fs.symlinkSync("/etc/hosts", path.join(h.dir, "link.png"));
    expect((await callTool(h, a.id, "show_image", { path: "nope.png" })).content[0]!.text).toMatch(/No such file/);
    expect((await callTool(h, a.id, "show_image", { path: "notes.txt" })).content[0]!.text).toMatch(/PNG, JPEG/);
    expect((await callTool(h, a.id, "show_image", { path: "link.png" })).content[0]!.text).toMatch(/outside/);
    expect((await callTool(h, a.id, "show_image", {})).isError).toBe(true);
    expect(h.store.messagesAfter(a.id).some((m) => m.kind === "squeak/image")).toBe(false);
    expect(TOOLS.find((t) => t.name === "show_image")).toBeTruthy();
  });
});

describe("show", () => {
  it("opens a workspace file in the window with a Mac-readable event", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    fs.mkdirSync(path.join(h.dir, "out"));
    fs.writeFileSync(path.join(h.dir, "out", "page.html"), "<h1>hi</h1>");
    const r = await callTool(h, a.id, "show", { path: "out/page.html", title: "Preview" });
    expect(r.isError).toBeFalsy();
    const ev = h.store.messagesAfter(a.id).find((m) => m.kind === "squeak/show");
    const p = ev!.payload as { path: string; relative: string; name: string; title: string | null };
    expect(p.relative).toBe(path.join("out", "page.html"));
    expect(p.path).toBe(path.join(h.dir, "out", "page.html"));
    expect(p.name).toBe("page.html");
    expect(p.title).toBe("Preview");
    expect(TOOLS.find((t) => t.name === "show")).toBeTruthy();
  });

  it("refuses paths outside the folder, a symlink escape, a folder and a path-less call", async () => {
    const h = await start();
    const a = chat(h, h.dir, "A");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "agent-tools-out-"));
    fs.writeFileSync(path.join(outside, "secret.html"), "x");
    fs.symlinkSync(path.join(outside, "secret.html"), path.join(h.dir, "link.html"));
    fs.symlinkSync(outside, path.join(h.dir, "dirlink"));
    fs.mkdirSync(path.join(h.dir, "sub"));
    expect((await callTool(h, a.id, "show", { path: path.join(outside, "secret.html") })).content[0]!.text).toMatch(
      /outside/,
    );
    expect((await callTool(h, a.id, "show", { path: "../x.html" })).isError).toBe(true);
    expect((await callTool(h, a.id, "show", { path: "link.html" })).content[0]!.text).toMatch(/outside/);
    expect((await callTool(h, a.id, "show", { path: "dirlink/secret.html" })).content[0]!.text).toMatch(/outside/);
    expect((await callTool(h, a.id, "show", { path: "sub" })).content[0]!.text).toMatch(/not a file/);
    expect((await callTool(h, a.id, "show", {})).isError).toBe(true);
    expect(h.store.messagesAfter(a.id).some((m) => m.kind === "squeak/show")).toBe(false);
  });
});

describe("show reaches the Mac", () => {
  const listen = async (h: Harness, answer: (ev: { id: string; sessionId: string; path: string }) => unknown) => {
    const token = fs.readFileSync(path.join(h.dir, "hook-token"), "utf8").trim();
    const ctl = new AbortController();
    const res = await fetch(`${h.base}/native/show-requests/stream`, {
      headers: { "x-squeak-token": token },
      signal: ctl.signal,
    });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const seen: { id: string; sessionId: string; path: string }[] = [];
    let hello!: () => void;
    const ready = new Promise<void>((r) => (hello = r));
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += dec.decode(value);
          for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (frame.startsWith("event: hello")) hello();
            if (!frame.startsWith("event: open")) continue;
            const ev = JSON.parse(frame.split("data: ")[1]!);
            seen.push(ev);
            await fetch(`${h.base}/native/show-requests/${ev.id}/ack`, {
              method: "POST",
              headers: { "x-squeak-token": token, "content-type": "application/json" },
              body: JSON.stringify(answer(ev)),
            });
          }
        }
      } catch {
        /* closed */
      }
    })();
    await ready;
    open.push(async () => {
      ctl.abort();
      await pump;
    });
    return seen;
  };

  const page = (h: Harness) => {
    const a = chat(h, h.dir, "A");
    fs.writeFileSync(path.join(h.dir, "page.html"), "<h1>hi</h1>");
    return a;
  };

  it("tells the duck it is not open when no window listens", async () => {
    const h = await start();
    const a = page(h);
    const r = await callTool(h, a.id, "show", { path: "page.html" });
    expect(r.content[0]!.text).toMatch(/Did not open/);
    expect(r.content[0]!.text).toMatch(/No Squeak window/);
    expect(r.content[0]!.text).not.toMatch(/^Opened/);
  });

  it("says opened only after the window acks, and sends the chat id and path", async () => {
    const h = await start();
    const a = page(h);
    const seen = await listen(h, () => ({ ok: true }));
    const r = await callTool(h, a.id, "show", { path: "page.html" });
    expect(r.content[0]!.text).toMatch(/^Opened page.html/);
    expect(seen[0]).toMatchObject({ sessionId: a.id, path: path.join(h.dir, "page.html") });
  });

  it("passes the window's refusal on to the duck", async () => {
    const h = await start();
    const a = page(h);
    await listen(h, () => ({ ok: false, message: "That chat is not open here." }));
    const r = await callTool(h, a.id, "show", { path: "page.html" });
    expect(r.content[0]!.text).toMatch(/Did not open/);
    expect(r.content[0]!.text).toMatch(/not open here/);
  });
});

describe("stream_changes", () => {
  it("includes commits, uncommitted and untracked work against the target branch", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "agent-tools-repo-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "work");
    fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
    fs.writeFileSync(path.join(repo, "new.txt"), "fresh\n");
    const store = new NativeStore(":memory:");
    const s = store.createSession({ cwd: repo, agent: "claude", model: "m", permissionMode: "default" });
    const tools = new AgentTools({
      store,
      send: async () => ({ queued: false }),
      create: async () => s,
      post: () => {},
    });
    const out = await tools.call(s.id, "stream_changes", {});
    expect(out).toContain("+two");
    expect(out).toContain("+fresh");
    expect(await tools.call(s.id, "stream_changes", { summaryOnly: true })).toContain("new.txt");
  });
});

describe("tool names", () => {
  it("only Squeak's own tools are auto-allowed", () => {
    expect(isSqueakTool("mcp__squeak__page_person")).toBe(true);
    expect(isSqueakTool("mcp__squeak__rm_rf")).toBe(false);
    expect(isSqueakTool("mcp__other__page_person")).toBe(false);
    expect(isReadOnlySqueakTool("mcp__squeak__stream_changes")).toBe(true);
    expect(isReadOnlySqueakTool("mcp__squeak__start_chat")).toBe(false);
  });

  it("Codex gets the server as dotted config overrides", () => {
    expect(codexMcpConfig({ url: "http://127.0.0.1:1/mcp/x", token: "t" })).toEqual({
      "mcp_servers.squeak.url": "http://127.0.0.1:1/mcp/x",
      "mcp_servers.squeak.http_headers": { Authorization: "Bearer t" },
    });
  });
});

describe("tools for a chat started before the server listens", () => {
  it("the address and token are known up front and are the ones the listening server hands out", async () => {
    // A message queued behind a stopped turn starts during host startup; its agent must not run without tools.
    const h = await start();
    const id = chat(h, h.dir, "early").id;
    const port = Number(new URL(h.base).port);
    expect(mcpEndpointAt(path.join(h.dir, "hook-token"), port, id)).toEqual(h.server.mcpEndpoint(id));
  });
});

describe("typed asks (13.7a)", () => {
  function rig() {
    const store = new NativeStore(":memory:");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typed-asks-"));
    const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const room = new Room({ store, ownerName: () => "Sam", members: () => 1, deliver: async () => {} });
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Pip" });
    const d = store.createDuck({ projectId: project.id, name: "Pip" });
    store.attachSessionToDuck(d.id, s.id);
    const tools = new AgentTools({
      store,
      room,
      send: async () => ({ queued: false }),
      create: async () => {
        throw new Error("unused");
      },
      post: () => {},
    } as never);
    const needs = (args: Record<string, unknown>) =>
      handleMcpMessage(tools, s.id, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "post_to_room", arguments: { kind: "needs", text: "Which database should I use?", ...args } },
      }) as Promise<any>;
    const askOnThread = () => room.threads(project.id).find((t) => t.sessionId === s.id)?.ask;
    return { store, s, needs, askOnThread, pid: project.id, room, dir, project, tools };
  }

  it("refuses format choices with one choice and accepts two", async () => {
    const r = rig();
    const one = await r.needs({ format: "choices", choices: ["Postgres"] });
    expect(JSON.stringify(one)).toContain("choices needs 2 to 8 options");
    expect(r.store.roomPosts(r.pid, { limit: 5 })).toHaveLength(0);
    const two = await r.needs({ format: "choices", choices: ["Postgres", "SQLite"] });
    expect(JSON.stringify(two)).toContain("Posted to the room");
  });

  it("refuses an unknown format or urgency", async () => {
    const r = rig();
    expect(JSON.stringify(await r.needs({ format: "poll" }))).toContain("format must be");
    expect(JSON.stringify(await r.needs({ urgency: "soon" }))).toContain("urgency must be");
  });

  it("gives the thread's ask its format and urgency, urgency defaulting to now", async () => {
    const r = rig();
    await r.needs({ format: "choices", choices: ["Postgres", "SQLite"] });
    r.store.setStatus(r.s.id, "idle");
    expect(r.askOnThread()).toMatchObject({
      format: "choices",
      urgency: "now",
      options: [
        { letter: "A", text: "Postgres" },
        { letter: "B", text: "SQLite" },
      ],
    });
  });

  it("carries whenever, and yesno becomes Yes and No", async () => {
    const r = rig();
    await r.needs({ format: "yesno", urgency: "whenever" });
    r.store.setStatus(r.s.id, "idle");
    expect(r.askOnThread()).toMatchObject({ format: "yesno", urgency: "whenever" });
    expect(r.askOnThread()?.options.map((o) => o.text)).toEqual(["Yes", "No"]);
  });

  it("Room.needsYouOrder lists urgent asks before whenever ones, newest first, and the page carries it", async () => {
    const r = rig();
    const s2 = r.store.createSession({
      cwd: r.dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Bo",
    });
    r.store.attachSessionToDuck(r.store.createDuck({ projectId: r.pid, name: "Bo" }).id, s2.id);
    const ask = (id: string, args: Record<string, unknown>) =>
      handleMcpMessage(r.tools, id, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "post_to_room", arguments: { kind: "needs", text: "Which?", ...args } },
      });
    await ask(r.s.id, { urgency: "whenever" });
    await ask(s2.id, { urgency: "now" });
    r.store.setStatus(r.s.id, "idle");
    r.store.setStatus(s2.id, "idle");
    expect(r.room.needsYouOrder(r.pid)).toEqual([s2.id, r.s.id]);
    expect(r.room.page(r.pid, {}).needsYouOrder).toEqual([s2.id, r.s.id]);
  });

  it("the pond's needs-you count holds only now asks, not whenever ones (13.7c)", async () => {
    const r = rig();
    await r.needs({ urgency: "whenever" });
    r.store.setStatus(r.s.id, "awaiting_answer");
    expect(r.room.duckCounts(r.pid).needsYou).toBe(0);
    expect(r.room.needsYouOrder(r.pid)).toEqual([r.s.id]);
    await r.needs({ urgency: "now" });
    expect(r.room.duckCounts(r.pid).needsYou).toBe(1);
  });

  it("maps an AskUserQuestion's options to choices with urgency now, and no options to text", () => {
    const q = { input: { questions: [{ question: "Which?", options: [{ label: "A one" }, { label: "B two" }] }] } };
    expect(askOfRequest("r1", q)).toMatchObject({ format: "choices", urgency: "now", requestId: "r1" });
    expect(askOfRequest("r2", { input: { questions: [{ question: "Why?" }] } })).toMatchObject({
      format: "text",
      urgency: "now",
    });
  });

  it("gives an access request's ask a format and urgency", () => {
    const store = new NativeStore(":memory:");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typed-access-"));
    const p = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const room = new Room({
      store,
      ownerName: () => "Sam",
      members: () => 1,
      deliver: async () => {},
      accessRequests: () => [
        {
          key: "k1",
          requestId: "q1",
          memberId: "m1",
          name: "Ana",
          action: "start-duck",
          title: "Fix it",
          at: 1,
          mine: false,
        },
      ],
    });
    expect(room.accessAsks(p.id)[0]!.ask).toMatchObject({ format: "choices", urgency: "now" });
  });
});

describe("room cards (17.2, flag roomCards)", () => {
  const before = process.env.SQUEAK_ROOM_CARDS;
  afterEach(() => {
    if (before === undefined) delete process.env.SQUEAK_ROOM_CARDS;
    else process.env.SQUEAK_ROOM_CARDS = before;
  });

  function rig() {
    const store = new NativeStore(":memory:");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-cards-"));
    const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const room = new Room({ store, ownerName: () => "Sam", members: () => 1, deliver: async () => {} });
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Pip" });
    const d = store.createDuck({ projectId: project.id, name: "Pip" });
    store.attachSessionToDuck(d.id, s.id);
    const tools = new AgentTools({
      store,
      room,
      send: async () => ({ queued: false }),
      create: async () => {
        throw new Error("unused");
      },
      post: () => {},
    } as never);
    const call = (name: string, args: Record<string, unknown>) =>
      handleMcpMessage(tools, s.id, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }) as Promise<any>;
    const post = (args: Record<string, unknown>) => call("post_to_room", { kind: "message", ...args });
    const list = () => handleMcpMessage(tools, s.id, { jsonrpc: "2.0", id: 1, method: "tools/list" }) as Promise<any>;
    return { store, pid: project.id, call, post, list };
  }

  it("a working post posts nothing and points the Duck to set_progress (17.4)", async () => {
    const r = rig();
    const out = await r.call("post_to_room", {
      kind: "working",
      text: "Checking which tools are available for this task",
    });
    expect(out.result.isError).toBeUndefined();
    expect(JSON.stringify(out)).toContain("set_progress");
    expect(r.store.roomPosts(r.pid, { limit: 5 })).toHaveLength(0);
  });

  it("flag on: prose-only text is refused with a rewrite reason and nothing is posted", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    const out = await r.post({ text: "Greenroom is out and it is great. ".repeat(9).slice(0, 300) });
    expect(JSON.stringify(out)).toContain("Rewrite as a card");
    expect(JSON.stringify(out)).toContain("headline");
    expect(r.store.roomPosts(r.pid, { limit: 5 })).toHaveLength(0);
  });

  it("flag on: a valid card posts and the stored text is the plain rendering", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    const out = await r.post({
      headline: "Greenroom 1.11.0 is out",
      status: "Ready to try",
      points: ["Full-screen editor", "Recordings survive a crash"],
      forYou: "Update from the app.",
      details: "The longer write-up.",
    });
    expect(JSON.stringify(out)).toContain("Posted to the room");
    const [row] = r.store.roomPosts(r.pid, { limit: 5 });
    expect(row?.text).toBe(
      "Greenroom 1.11.0 is out · Ready to try\n• Full-screen editor\n• Recordings survive a crash\nFor you: Update from the app.",
    );
  });

  it("flag on: an over-long headline names the field and its limit", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    const out = await r.post({ headline: "x".repeat(112), status: "Done", points: [] });
    expect(JSON.stringify(out)).toContain("headline is 112 characters; keep it under 80");
    expect(r.store.roomPosts(r.pid, { limit: 5 })).toHaveLength(0);
  });

  it("flag on: a long point, too many points and a bad status are named", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    expect(JSON.stringify(await r.post({ headline: "Hi", status: "Done", points: ["y".repeat(100)] }))).toContain(
      "point 1 is 100 characters; keep it under 90",
    );
    expect(
      JSON.stringify(await r.post({ headline: "Hi", status: "Done", points: ["a", "b", "c", "d", "e"] })),
    ).toContain("points has 5 items; keep to 4");
    expect(JSON.stringify(await r.post({ headline: "Hi", status: "Shipped" }))).toContain("status must be one of");
  });

  it("flag on: the tool list advertises the card fields; other kinds still take text", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    const tool = (await r.list()).result.tools.find((t: any) => t.name === "post_to_room");
    expect(Object.keys(tool.inputSchema.properties)).toEqual(
      expect.arrayContaining(["headline", "status", "points", "forYou", "details", "text"]),
    );
    expect(tool.description).toContain("A message with only text is refused");
    const needs = await r.call("post_to_room", { kind: "needs", text: "Which database should I use?" });
    expect(JSON.stringify(needs)).toContain("Posted to the room");
  });

  it("flag off: prose text posts as before and the schema has no card fields", async () => {
    process.env.SQUEAK_ROOM_CARDS = "off";
    const r = rig();
    const out = await r.post({ text: "Finished the checkout page." });
    expect(JSON.stringify(out)).toContain("Posted to the room");
    expect(r.store.roomPosts(r.pid, { limit: 5 })[0]?.text).toBe("Finished the checkout page.");
    const tool = (await r.list()).result.tools.find((t: any) => t.name === "post_to_room");
    expect(tool.inputSchema.properties.headline).toBeUndefined();
  });
});
