import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatStarter, newestClaude, planStart, type StartAnswer } from "./chat-starter.js";
import { SessionHost, type CreateSpec } from "./host.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";
import { WorkspaceManager } from "./workspaces.js";

// Every git launch can stall ~3 s on this Mac (endpoint security), so these get room.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const before = process.env.SQUEAK_DUCKS_OWN_BRANCH;
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
  if (before === undefined) delete process.env.SQUEAK_DUCKS_OWN_BRANCH;
  else process.env.SQUEAK_DUCKS_OWN_BRANCH = before;
});
const flagOn = (on: boolean) => {
  if (on) process.env.SQUEAK_DUCKS_OWN_BRANCH = "on";
  else process.env.SQUEAK_DUCKS_OWN_BRANCH = "off";
};

async function start() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chat-starter-")));
  const repo = path.join(dir, "app");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "first");
  const notes = path.join(dir, "notes");
  fs.mkdirSync(notes);
  const store = new NativeStore(":memory:");
  const host = new SessionHost({
    store,
    runnerFactory: (_s: SessionRow, h: RunnerHooks): Runner => ({
      canSteer: false,
      send: async () => h.onStatus("working"),
      steer: async () => false,
      interrupt: async () => {},
      setPermissionMode: async () => {},
      close: async () => {},
    }),
  });
  const workspaces = new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") });
  const tokenPath = path.join(dir, "hook-token");
  const server = new NativeServer({ host, store, workspaces, tokenPath, port: 0, routines: false });
  const port = await server.start();
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  stops.push(async () => {
    await server.stop();
    await host.stop();
  });
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "x-squeak-token": token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const pond = workspaces.addProject(repo);
  const folderPond = workspaces.addProject(notes);
  const tool = async (sessionId: string, name: string, args: Record<string, unknown> = {}) => {
    const endpoint = server.mcpEndpoint(sessionId)!;
    const res = await fetch(endpoint.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${endpoint.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;
  };
  return { store, host, server, workspaces, call, tool, pond, folderPond };
}

const sessionIn = (h: Awaited<ReturnType<typeof start>>, cwd: string, workspaceId: string | null = null) =>
  h.host.create({ cwd, agent: "claude", model: "m", permissionMode: "default", workspaceId });

describe("one way to start a duck: the Duck link on every path", () => {
  // The non-route paths used to skip the Duck link; each of them must leave the new chat with its duck.
  const paths: [string, (h: Awaited<ReturnType<typeof start>>) => Promise<string>][] = [
    [
      "an agent's start_chat tool",
      async (h) => {
        const parent = await sessionIn(h, h.folderPond.rootPath);
        const r = await h.tool(parent.id, "start_chat", { message: "Write tests" });
        return /chat (\S+)/.exec(r.content[0]!.text)![1]!;
      },
    ],
    [
      "a room job's new thread",
      async (h) => {
        await sessionIn(h, h.folderPond.rootPath);
        return (await h.server.starter.jobThread(h.folderPond.id, "Fix the bug", "Fix")).id;
      },
    ],
    [
      "a Planner backlog start",
      async (h) => {
        await sessionIn(h, h.folderPond.rootPath);
        const item = h.server.planner.addBacklog(h.folderPond.id, { prompt: "do it" });
        const started = await h.server.planner.startBacklog(item.id, {
          agent: "claude",
          model: "m",
          newWorkspace: false,
        });
        return started.id;
      },
    ],
  ];

  for (const [name, startIt] of paths) {
    it(`gives ${name} a duck when ducks own their branch, and none when the flag is off`, async () => {
      for (const on of [true, false]) {
        flagOn(on);
        const h = await start();
        const id = await startIt(h);
        const duck = h.store.duckBySession(id);
        if (on) expect(duck, name).toBeTruthy();
        else expect(duck, name).toBeNull();
      }
    });
  }
});

describe("one way to start a duck: placement through the host route", () => {
  const cases: [string, boolean, "git" | "folder", Record<string, unknown>, "own-branch" | "root" | "error"][] = [
    ["no place in a git pond (flag on)", true, "git", {}, "root"],
    ["main alias in a git pond (flag on)", true, "git", { main: true }, "root"],
    ["place main in a git pond (flag on)", true, "git", { place: { kind: "main" } }, "root"],
    ["place new in a git pond (flag on)", true, "git", { place: { kind: "new" } }, "own-branch"],
    ["no place in a folder pond", true, "folder", {}, "root"],
    ["main alias in a git pond (flag off)", false, "git", { main: true }, "root"],
    ["place with the flag off", false, "git", { place: { kind: "new" } }, "error"],
    ["place and an alias together", true, "git", { place: { kind: "new" }, main: true }, "error"],
    ["main together with newWorkspace", false, "git", { main: true, newWorkspace: true }, "error"],
  ];
  for (const [name, on, kind, extra, want] of cases) {
    it(name, async () => {
      flagOn(on);
      const h = await start();
      const pond = kind === "git" ? h.pond : h.folderPond;
      const r = await h.call("POST", "/native/sessions", {
        projectId: pond.id,
        agent: "claude",
        model: "m",
        text: "hello",
        ...extra,
      });
      if (want === "error") return expect(r.status).toBe(400);
      expect(r.status).toBe(201);
      const s = r.json.session as SessionRow;
      if (want === "root") {
        expect(s.cwd).toBe(pond.rootPath);
        expect(s.workspaceId).toBeNull();
      } else {
        expect(s.workspaceId).toBeTruthy();
        expect(s.cwd).not.toBe(pond.rootPath);
      }
      expect(Boolean(h.store.duckBySession(s.id))).toBe(on);
    });
  }

  it("joins an existing stream by workspaceId and refuses an archived one", async () => {
    flagOn(false);
    const h = await start();
    const ws = h.workspaces.createWorkspace(h.pond.id);
    const body = { projectId: h.pond.id, agent: "claude", model: "m", workspaceId: ws.id };
    const ok = await h.call("POST", "/native/sessions", body);
    expect(ok.status).toBe(201);
    expect(ok.json.session.cwd).toBe(ws.path);
    expect((await h.call("POST", "/native/sessions", { ...body, workspaceId: "nope" })).status).toBe(404);
  });
});

// The start answer (spec 22): one pure decision, checked against the fixture the Mac's tests read too.
describe("ChatStarter.plan: the shared start-answers fixture", () => {
  interface Case {
    name: string;
    pond: {
      kind: "git" | "folder";
      remote: boolean;
      shared: boolean;
      role: "owner" | "member" | "viewer";
      heldHere: boolean;
      startDucks?: "room" | "members-approval" | "members";
    };
    answer: Omit<StartAnswer, "defaults">;
  }
  const cases = (
    JSON.parse(fs.readFileSync(new URL("./fixtures/start-answers.json", import.meta.url), "utf8")) as {
      cases: Case[];
    }
  ).cases;
  const defaults = { agent: "claude" as const, model: "m" };

  for (const c of cases) {
    it(c.name, () => {
      const got = planStart(c.pond, () => defaults);
      const { defaults: given, ...answer } = got;
      expect(answer).toEqual(c.answer);
      expect(given).toEqual(c.answer.may ? defaults : null);
    });
  }

  it("a Member whose project this Mac lacks still asks the Owner's Mac, with or without a remote", () => {
    for (const remote of [true, false]) {
      const a = planStart(
        { role: "member", shared: true, heldHere: false, remote, startDucks: "members" },
        () => defaults,
      );
      expect([a.may, a.runsOn]).toEqual([true, "owner"]);
    }
  });

  it("an Owner whose project this Mac lacks and cannot clone is refused as not-held", () => {
    const a = planStart({ role: "owner", shared: true, heldHere: false, remote: false }, () => defaults);
    expect(a).toMatchObject({ may: false, runsOn: null, where: null, refusal: { reason: "not-held" } });
  });

  it("the stashed own-Mac flag runs a Member's Duck here when the project is held", () => {
    const a = planStart(
      { role: "member", shared: true, heldHere: true, remote: false, startDucks: "members", ownThreads: true },
      () => defaults,
    );
    expect([a.may, a.runsOn]).toEqual([true, "here"]);
  });

  it("asks for defaults only when the answer is a yes", () => {
    const ask = vi.fn(() => defaults);
    planStart({ role: "viewer", shared: true, heldHere: false, remote: false }, ask);
    planStart({ role: "owner", shared: false, heldHere: false, remote: false }, ask);
    expect(ask).not.toHaveBeenCalled();
    planStart({ role: "owner", shared: false, heldHere: true, remote: false }, ask);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("modelFor reads the Room's candidates once, however many chats there are", async () => {
    const h = await start();
    for (let i = 0; i < 3; i++) await sessionIn(h, h.pond.rootPath);
    const spy = vi.spyOn(h.server.room, "candidates");
    h.server.starter.modelFor(h.pond.id, null);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a brand-new Pond with no chats gets the newest Claude; a Pond with a chat keeps that chat's model", async () => {
    const h = await start();
    const fresh = h.server.starter.defaultsFor(h.pond.id);
    expect(fresh).toEqual(newestClaude());
    expect(fresh.agent).toBe("claude");
    expect(
      h.server.starter.plan({ role: "owner", shared: false, heldHere: true, remote: false }, h.pond.id),
    ).toMatchObject({
      may: true,
      runsOn: "here",
      defaults: newestClaude(),
    });
    await h.call("POST", "/native/sessions", {
      projectId: h.pond.id,
      agent: "claude",
      model: "sonnet-5-5-1m",
      text: "hi",
    });
    expect(h.server.starter.defaultsFor(h.pond.id).model).toBe("sonnet-5-5-1m");
  });
});

describe("Duck roles (22.7): plan and start take a role", () => {
  const facts = { role: "owner", shared: false, heldHere: true, remote: false } as const;
  const roleFile = (model = "sonnet-5-5-1m") =>
    `---\nname: Reviewer\ndescription: Reads the change\nmodel: ${model}\neffort: high\ntools: read\n---\nBe terse and name the file.\n`;

  function rig() {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roles-start-")));
    const folder = path.join(dir, "notes");
    fs.mkdirSync(path.join(folder, ".squeak", "roles"), { recursive: true });
    const store = new NativeStore(":memory:");
    const workspaces = new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") });
    const pond = workspaces.addProject(folder);
    const created: CreateSpec[] = [];
    const host = {
      create: async (spec: CreateSpec) => {
        created.push(spec);
        return store.createSession({
          cwd: spec.cwd,
          agent: spec.agent,
          model: spec.model,
          permissionMode: "default",
          ...(spec.roleName ? { roleName: spec.roleName, roleTools: spec.roleTools ?? [] } : {}),
        });
      },
    };
    const starter = new ChatStarter({
      store,
      host,
      workspaces,
      placement: {} as never,
      room: { candidates: () => [] },
      supportDir: dir,
    });
    const write = (file: string, text: string) => fs.writeFileSync(path.join(folder, ".squeak", "roles", file), text);
    return { starter, pond, created, write, store };
  }

  it("plan with a role gives that role's model and effort", () => {
    const r = rig();
    r.write("reviewer.md", roleFile());
    const answer = r.starter.plan(facts, r.pond.id, { role: "reviewer" });
    expect(answer.may).toBe(true);
    expect(answer.note).toBeUndefined();
    expect(answer.defaults).toEqual({ agent: "claude", model: "sonnet-5-5-1m", effort: "high" });
  });

  it("an unknown role gives the plain defaults plus a note, and still may", () => {
    const r = rig();
    const answer = r.starter.plan(facts, r.pond.id, { role: "Ghost" });
    expect(answer).toMatchObject({ may: true, runsOn: "here", defaults: newestClaude() });
    expect(answer.note).toContain("Ghost");
    expect(r.starter.plan(facts, r.pond.id).note).toBeUndefined();
  });

  it("a role with an unknown model keeps the start's own model", () => {
    const r = rig();
    r.write("reviewer.md", roleFile("moon-9"));
    expect(r.starter.plan(facts, r.pond.id, { role: "Reviewer" }).defaults).toEqual({
      ...newestClaude(),
      effort: "high",
    });
  });

  it("a start with a role carries its instructions prefix, model and effort; the role never reaches the host", async () => {
    const r = rig();
    r.write("reviewer.md", roleFile());
    await r.starter.fromRequest(
      { projectId: r.pond.id, text: "look", role: "REVIEWER" },
      { agent: "claude", model: "opus-5-5-1m", agentPrefix: "split brief" },
    );
    const spec = r.created[0]!;
    expect(spec.model).toBe("sonnet-5-5-1m");
    expect(spec.effort).toBe("high");
    expect(spec.agentPrefix).toContain("Reviewer");
    expect(spec.agentPrefix).toContain("Be terse and name the file.");
    expect(spec.agentPrefix!.endsWith("split brief")).toBe(true);
    expect(spec).not.toHaveProperty("role");
  });

  it("records the role and its tool kinds on the session; no role records none", async () => {
    const r = rig();
    r.write("reviewer.md", roleFile());
    const withRole = await r.starter.create({
      cwd: r.pond.rootPath,
      agent: "claude",
      model: "opus-5-5-1m",
      permissionMode: "default",
      role: "reviewer",
    });
    expect(r.created[0]).toMatchObject({ roleName: "Reviewer", roleTools: ["read"] });
    expect(r.store.roleOf(withRole.id)).toEqual({ name: "Reviewer", tools: ["read"] });
    const plain = await r.starter.create({
      cwd: r.pond.rootPath,
      agent: "claude",
      model: "opus-5-5-1m",
      permissionMode: "default",
      role: "Ghost",
    });
    expect(r.store.roleOf(plain.id)).toBeNull();
  });

  it("a model picked by hand after the role stays; the role still gives its instructions and tool kinds", async () => {
    const r = rig();
    r.write("reviewer.md", roleFile());
    const made = await r.starter.fromRequest(
      { projectId: r.pond.id, text: "look", role: "Reviewer", modelPicked: true, effort: "low" },
      { agent: "claude", model: "opus-5-5-1m" },
    );
    const spec = r.created[0]!;
    expect(spec).toMatchObject({ model: "opus-5-5-1m", effort: "low" });
    expect(spec.agentPrefix).toContain("Reviewer");
    expect(spec).not.toHaveProperty("modelPicked");
    expect(r.store.roleOf(made.id)).toEqual({ name: "Reviewer", tools: ["read"] });
  });

  it("a start with a role that does not exist still starts, unchanged", async () => {
    const r = rig();
    await r.starter.fromRequest(
      { projectId: r.pond.id, text: "look", role: "Ghost" },
      { agent: "claude", model: "opus-5-5-1m" },
    );
    expect(r.created[0]).toMatchObject({ model: "opus-5-5-1m" });
    expect(r.created[0]).not.toHaveProperty("agentPrefix");
    expect(r.created[0]).not.toHaveProperty("role");
  });

  it("a Pond start (startInPond, the /threads route) applies a role the same way", async () => {
    const r = rig();
    r.write("reviewer.md", roleFile());
    await r.starter.startInPond(r.pond.id, { text: "look", agent: "claude", model: "opus-5-5-1m", role: "reviewer" });
    const spec = r.created[0]!;
    expect(spec.model).toBe("sonnet-5-5-1m");
    expect(spec.effort).toBe("high");
    expect(spec.agentPrefix).toContain("Be terse and name the file.");
    expect(spec).not.toHaveProperty("role");
  });

  it("a Pond start with modelPicked keeps the model chosen by hand and the role's tool kinds", async () => {
    const r = rig();
    r.write("reviewer.md", roleFile());
    const made = await r.starter.startInPond(r.pond.id, {
      text: "look",
      agent: "claude",
      model: "opus-5-5-1m",
      role: "reviewer",
      modelPicked: true,
    });
    expect(r.created[0]).toMatchObject({ model: "opus-5-5-1m", roleName: "Reviewer" });
    expect(r.store.roleOf(made!.id)).toEqual({ name: "Reviewer", tools: ["read"] });
  });
});

describe("22.4: every daemon start path asks the one answer", () => {
  it("a brand-new Pond with no chats starts a Duck from the Room decider with the newest Claude", async () => {
    flagOn(true);
    const h = await start();
    expect(h.store.listSessions()).toHaveLength(0);
    const duck = h.store.createDuck({ projectId: h.folderPond.id });
    const hatched = await h.server.starter.startDuck({
      projectId: h.folderPond.id,
      duck,
      text: "Fix the bug",
      title: "Fix",
    });
    expect({ agent: hatched.agent, model: hatched.model }).toEqual(newestClaude());
    expect(hatched.cwd).toBe(h.folderPond.rootPath);
  });

  it("a brand-new Pond with no chats starts a Task's thread with the newest Claude", async () => {
    flagOn(true);
    const h = await start();
    expect(h.store.listSessions()).toHaveLength(0);
    const task = await h.server.starter.jobThread(h.pond.id, "Do the task", "Task");
    expect({ agent: task.agent, model: task.model }).toEqual(newestClaude());
  });

  it("a Planner start runs in a folder Pond's folder and is Pond-wide in a git Pond", async () => {
    flagOn(true);
    const h = await start();
    for (const pond of [h.folderPond, h.pond]) {
      const item = h.server.planner.addBacklog(pond.id, { prompt: "do it" });
      // newWorkspace defaults to true: it no longer makes a Stream of its own.
      const s = await h.server.planner.startBacklog(item.id, { agent: "claude", model: "m" });
      expect(s.cwd).toBe(pond.rootPath);
      expect(s.workspaceId).toBeNull();
    }
  });
});

describe("22.6: ChatStarter.startInPond is the one Pond start placement (was startInProject)", () => {
  const req = { text: "t", agent: "claude" as const, model: "m" };

  it("runs in the folder itself for a plain-folder Pond, with the flag on or off", async () => {
    for (const on of [true, false]) {
      flagOn(on);
      const h = await start();
      const s = (await h.server.starter.startInPond(h.folderPond.id, req))!;
      expect(s.cwd).toBe(h.folderPond.rootPath);
      expect(s.workspaceId).toBeNull();
    }
  });

  it("is Pond-wide in a git Pond when Ducks own their branch, and makes a fresh workspace only with the flag off", async () => {
    flagOn(true);
    const wide = await start();
    const a = (await wide.server.starter.startInPond(wide.pond.id, req))!;
    expect(a.cwd).toBe(wide.pond.rootPath);
    expect(a.workspaceId).toBeNull();
    flagOn(false);
    const old = await start();
    const b = (await old.server.starter.startInPond(old.pond.id, req))!;
    expect(b.workspaceId).not.toBeNull();
    expect(b.cwd).not.toBe(old.pond.rootPath);
    // Main is still the Pond's folder behind the flag.
    const main = (await old.server.starter.startInPond(old.pond.id, { ...req, main: true }))!;
    expect(main.cwd).toBe(old.pond.rootPath);
    expect(main.workspaceId).toBeNull();
  });

  it("a Stream only when named: it must be this project's and not archived; an unknown project is null", async () => {
    flagOn(true);
    const h = await start();
    const ws = h.workspaces.createWorkspace(h.pond.id);
    const s = (await h.server.starter.startInPond(h.pond.id, { ...req, workspaceId: ws.id }))!;
    expect(s.workspaceId).toBe(ws.id);
    expect(s.cwd).toBe(ws.path);
    await expect(h.server.starter.startInPond(h.folderPond.id, { ...req, workspaceId: ws.id })).rejects.toMatchObject({
      status: 404,
    });
    expect(await h.server.starter.startInPond("nope", req)).toBeNull();
  });
});
