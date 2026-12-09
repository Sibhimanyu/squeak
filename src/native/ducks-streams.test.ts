import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { READ_ONLY_ROOT_REASON, readOnlyDenial } from "./claude-runner.js";
import { composeForTest } from "../test-support/compose.js";
import { mainReadOnlyRoot } from "./placement.js";
import { Room } from "./room.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ducks-branch-")));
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
  const sent: { session: string; text: string }[] = [];
  const tokenPath = path.join(dir, "hook-token");
  const { store, host, workspaces, placement, server } = composeForTest({
    dir,
    tokenPath,
    routines: false,
    workspaces: { squeakRoot: path.join(dir, "ws") },
    host: {
      runnerFactory: (s: SessionRow, h: RunnerHooks): Runner => ({
        canSteer: false,
        send: async (t) => {
          sent.push({ session: s.id, text: t });
          h.onStatus("working");
        },
        steer: async () => false,
        interrupt: async () => {},
        setPermissionMode: async () => {},
        close: async () => {},
      }),
    },
  });
  const port = await server.start();
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  stops.push(async () => {
    await server.stop();
    await host.stop();
  });
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: {
        connection: "close",
        "x-squeak-token": token,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const pond = workspaces.addProject(repo);
  const folderPond = workspaces.addProject(notes);
  const rpc = async <T>(sessionId: string, body: unknown): Promise<T> => {
    const endpoint = server.mcpEndpoint(sessionId)!;
    const res = await fetch(endpoint.url, {
      method: "POST",
      headers: { connection: "close", "content-type": "application/json", authorization: `Bearer ${endpoint.token}` },
      body: JSON.stringify(body),
    });
    return ((await res.json()) as { result: T }).result;
  };
  const tool = (sessionId: string, name: string, args: Record<string, unknown> = {}) =>
    rpc<{ content: { text: string }[]; isError?: boolean }>(sessionId, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  return { dir, repo, store, host, workspaces, placement, call, pond, folderPond, sent, rpc, tool };
}

/** A chat sitting in the pond's Main (what an older chat looks like; a new chat can no longer start there). */
async function mainChat(h: Awaited<ReturnType<typeof start>>): Promise<SessionRow> {
  const s = await h.host.create({
    cwd: h.pond.rootPath,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    workspaceId: null,
    text: "go",
  });
  h.store.duckForSession(s.id, h.pond.id);
  return h.store.getSession(s.id)!;
}

const body = (h: { pond: { id: string } }, extra: Record<string, unknown>) => ({
  agent: "claude",
  model: "claude-sonnet-4-5",
  projectId: h.pond.id,
  text: "go",
  ...extra,
});

describe("POST /native/sessions place (flag on)", () => {
  it("main, new (typed branch), join by branch and by duck", async () => {
    flagOn(true);
    const h = await start();
    // Main is where a Duck starts in a git pond: the Pond's folder, no Stream (it picks its own with open_stream).
    const main = await h.call("POST", "/native/sessions", body(h, { place: { kind: "main" } }));
    expect(main.status).toBe(201);
    expect(main.json.session.cwd).toBe(h.pond.rootPath);
    expect(main.json.session.workspaceId).toBeNull();
    const made = await h.call("POST", "/native/sessions", body(h, { place: { kind: "new", branch: "feat/login" } }));
    expect(made.status).toBe(201);
    expect(made.json.session).toMatchObject({ branch: "feat/login" });
    const ws = made.json.session.workspaceId as string;
    const byBranch = await h.call(
      "POST",
      "/native/sessions",
      body(h, { place: { kind: "join", branch: "feat/login" } }),
    );
    expect(byBranch.json.session).toMatchObject({ workspaceId: ws, cwd: made.json.session.cwd, branch: "feat/login" });
    const duck = h.store.duckForSession(made.json.session.id, h.pond.id)!;
    const byDuck = await h.call(
      "POST",
      "/native/sessions",
      // The duck alone names the pond.
      { agent: "claude", model: "m", text: "go", place: { kind: "join", duckId: duck.id } },
    );
    expect(byDuck.json.session.workspaceId).toBe(ws);
    expect(h.store.listWorkspaces(h.pond.id)).toHaveLength(1);
  });

  it("a bare projectId, or main: true, starts Pond-wide in the Pond's folder; a folder pond gets its folder", async () => {
    flagOn(true);
    const h = await start();
    for (const extra of [{}, { main: true }]) {
      const res = await h.call("POST", "/native/sessions", body(h, { text: "Fix the login form", ...extra }));
      expect(res.status).toBe(201);
      const s = res.json.session as SessionRow;
      expect(s.workspaceId).toBeNull();
      expect(s.cwd).toBe(h.pond.rootPath);
      expect(mainReadOnlyRoot(h.store, s)).toBe(h.pond.rootPath);
      expect(h.store.duckBySession(s.id)).toBeTruthy();
      expect(h.store.duckStreams(h.store.duckBySession(s.id)!.id)).toEqual([]);
    }
    expect(h.store.listWorkspaces(h.pond.id)).toHaveLength(0);
    // An explicit join still joins.
    const first = (await h.call("POST", "/native/sessions", body(h, { place: { kind: "new", branch: "feat/x" } }))).json
      .session as SessionRow;
    const joined = await h.call("POST", "/native/sessions", body(h, { place: { kind: "join", branch: "feat/x" } }));
    expect(joined.json.session.workspaceId).toBe(first.workspaceId);
    const folder = await h.call("POST", "/native/sessions", body({ pond: h.folderPond }, {}));
    expect(folder.json.session.cwd).toBe(h.folderPond.rootPath);
  });
});

describe("POST /native/ducks/<id>/place", () => {
  it("moves the duck to a new branch, joins, returns to Main; 404, 400 and 409 (working) are answered", async () => {
    flagOn(true);
    const h = await start();
    const first = await mainChat(h);
    const duck = h.store.duckForSession(first.id, h.pond.id)!;
    const url = `/native/ducks/${duck.id}/place`;
    // The first chat is working (the stub runner reports it): the duck cannot move.
    h.store.setStatus(first.id, "working");
    const busy = await h.call("POST", url, { place: { kind: "main" } });
    expect(busy.status).toBe(409);
    h.store.setStatus(first.id, "idle");

    const off = await h.call("POST", url, { place: { kind: "new", branch: "feat/place" }, message: "Start here" });
    expect(off.status).toBe(200);
    const second = h.store.getSession(off.json.sessionId)!;
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ branch: "feat/place" });
    expect(h.store.duckRow(duck.id)).toMatchObject({ branch: "feat/place", currentSessionId: second.id });
    expect(h.sent.find((x) => x.session === second.id)!.text).toContain("Start here");

    h.store.setStatus(second.id, "idle");
    const same = await h.call("POST", url, { place: { kind: "join", branch: "feat/place" } });
    expect(same.json.sessionId).toBe(second.id);
    const back = await h.call("POST", url, { place: { kind: "main" } });
    expect(h.store.getSession(back.json.sessionId)).toMatchObject({ cwd: h.pond.rootPath, workspaceId: null });

    expect((await h.call("POST", "/native/ducks/nope/place", { place: { kind: "main" } })).status).toBe(404);
    expect((await h.call("POST", url, { place: { kind: "stream" } })).status).toBe(400);
    expect((await h.call("POST", url, { place: { kind: "main" }, x: 1 })).status).toBe(400);
    h.store.setStatus(back.json.sessionId, "idle");
    expect((await h.call("POST", url, { place: { kind: "join", branch: "ghost" } })).status).toBe(404);
  });
});

describe("a message to a chat sitting in Main", () => {
  it("goes to that chat (no move); an edit aimed at Main is still refused", async () => {
    flagOn(true);
    const h = await start();
    const old = await mainChat(h);
    h.store.setStatus(old.id, "idle");
    const res = await h.call("POST", `/native/sessions/${old.id}/messages`, { text: "Add dark mode" });
    expect(res.status).toBe(200);
    expect(res.json.movedTo).toBeUndefined();
    expect(h.sent.find((x) => x.session === old.id && x.text.includes("Add dark mode"))).toBeTruthy();
    expect(mainReadOnlyRoot(h.store, old)).toBe(h.pond.rootPath);
    expect(readOnlyDenial(h.pond.rootPath, old.cwd, "Edit", { file_path: `${h.pond.rootPath}/a.txt` })).toBe(
      READ_ONLY_ROOT_REASON,
    );
  });
});

const text = (r: { content: { text: string }[] }): string => r.content[0]!.text;
const names = async (h: Awaited<ReturnType<typeof start>>, id: string): Promise<string[]> =>
  (await h.rpc<{ tools: { name: string }[] }>(id, { jsonrpc: "2.0", id: 2, method: "tools/list" })).tools.map(
    (t) => t.name,
  );
const roomLines = (h: Awaited<ReturnType<typeof start>>) =>
  h.store.roomPosts(h.pond.id, { limit: 100 }).map((r) => ({ who: r.authorName, kind: r.kind, text: r.text }));

describe("agent tools: streams, open_stream, leave_stream", () => {
  it("a new Duck starts in Main with no Stream; open_stream creates one and returns its folder, the Room gets one line", async () => {
    flagOn(true);
    const h = await start();
    const first = await mainChat(h);
    const duck = h.store.duckForSession(first.id, h.pond.id)!;
    h.store.updateDuck(duck.id, { name: "Quiet Creek" });
    const listed = await names(h, first.id);
    expect(listed).toEqual(expect.arrayContaining(["streams", "open_stream", "leave_stream"]));
    expect(listed).not.toContain("branch_off");
    expect(text(await h.tool(first.id, "streams"))).toMatch(/no branch yet/);

    const opened = await h.tool(first.id, "open_stream", { name: "Login form" });
    expect(opened.isError).toBeUndefined();
    const streams = h.store.duckStreams(duck.id);
    expect(streams).toHaveLength(1);
    expect(streams[0]!.branch).toMatch(/login-form/);
    expect(text(opened)).toContain(streams[0]!.path);
    expect(fs.existsSync(streams[0]!.path)).toBe(true);
    // The chat itself did not move: still Main, still read-only.
    expect(h.store.getSession(first.id)).toMatchObject({ cwd: h.pond.rootPath, workspaceId: null });
    // 17.4: opening a Stream posts no Room line.
    expect(roomLines(h)).toEqual([]);
    // Opening it again is a no-op: no second Stream.
    expect(text(await h.tool(first.id, "open_stream", { name: "Login form" }))).toMatch(/already in/);
    expect(roomLines(h)).toEqual([]);
    expect(h.store.listWorkspaces(h.pond.id)).toHaveLength(1);
  });

  it("open_stream hands back the folder's AGENTS.md and CLAUDE.md, wrapped as data (10.6)", async () => {
    flagOn(true);
    const h = await start();
    const first = await mainChat(h);
    await h.tool(first.id, "open_stream", { name: "Docs work" });
    const duck = h.store.duckForSession(first.id, h.pond.id)!;
    const folder = h.store.duckStreams(duck.id)[0]!.path;
    fs.writeFileSync(`${folder}/AGENTS.md`, "Run lint before you finish.");
    fs.writeFileSync(`${folder}/CLAUDE.md`, "Prefer small commits.");
    const again = text(await h.tool(first.id, "open_stream", { name: "Docs work" }));
    expect(again).toContain("Run lint before you finish.");
    expect(again).toContain("Prefer small commits.");
    expect(again).toContain("what the person asks you in the moment wins");
    expect(again).toContain("<instruction-file");
  });

  it("another Duck joins by name or branch; a Duck may be in several Streams; streams lists who is in each; leave_stream leaves", async () => {
    flagOn(true);
    const h = await start();
    const a = await mainChat(h);
    const b = await mainChat(h);
    const duckA = h.store.duckBySession(a.id)!;
    const duckB = h.store.duckBySession(b.id)!;
    h.store.updateDuck(duckA.id, { name: "Quiet Creek" });
    h.store.updateDuck(duckB.id, { name: "Staff Otter" });
    await h.tool(a.id, "open_stream", { name: "Login" });
    await h.tool(a.id, "open_stream", { branch: "feat/billing" });
    expect(h.store.duckStreams(duckA.id).map((w) => w.branch)).toEqual([
      expect.stringMatching(/login/),
      "feat/billing",
    ]);
    const joined = await h.tool(b.id, "open_stream", { branch: "feat/billing" });
    expect(joined.isError).toBeUndefined();
    expect(text(joined)).toMatch(/Joined branch feat\/billing/);
    expect(h.store.listWorkspaces(h.pond.id)).toHaveLength(2);
    const view = text(await h.tool(b.id, "streams"));
    expect(view).toMatch(/feat\/billing.*Quiet Creek, Staff Otter; you are in it/);
    // 17.4: setting up and joining a Stream post no Room line.
    expect(roomLines(h)).toEqual([]);

    // Leaving needs a name once in several; the Duck leaves just that one.
    expect((await h.tool(a.id, "leave_stream")).isError).toBe(true);
    const left = await h.tool(a.id, "leave_stream", { name: "feat/billing" });
    expect(left.isError).toBeUndefined();
    expect(h.store.duckStreams(duckA.id).map((w) => w.branch)).toEqual([expect.stringMatching(/login/)]);
    expect(h.store.duckStreams(duckB.id)).toHaveLength(1);
    expect(roomLines(h)).toEqual([]);
    // With one left, no name is needed; a Duck in none is told so.
    expect((await h.tool(a.id, "leave_stream")).isError).toBeUndefined();
    expect(text(await h.tool(a.id, "leave_stream"))).toMatch(/not in any branch/);
  });

  it("limits: at most four Streams per Duck; no hourly cap on creating or joining", async () => {
    flagOn(true);
    const h = await start();
    const a = await mainChat(h);
    // The limit is Placement's bookkeeping, not git's: seed the Streams as rows (no real worktree per Stream), so only
    // the two creations below pay for real git.
    const seed = (n: string, duckSession: string) => {
      const ws = h.store.createWorkspace({
        projectId: h.pond.id,
        name: n,
        path: path.join(h.dir, "ws", n),
        branch: `squeak/${n}`,
        state: "ready",
        title: n,
        port: null,
      });
      h.store.joinDuckStream(h.store.duckBySession(duckSession)!.id, ws.id);
    };
    for (const n of ["one", "two", "three", "four"]) seed(n, a.id);
    const over = await h.tool(a.id, "open_stream", { name: "five" });
    expect(over.isError).toBe(true);
    expect(text(over)).toMatch(/already in 4 branches/);
    // Another Duck may still join an existing one.
    const b = await mainChat(h);
    expect((await h.tool(b.id, "open_stream", { name: "one" })).isError).toBeUndefined();
    expect(h.store.listWorkspaces(h.pond.id)).toHaveLength(4);
    // Leaving frees a place.
    await h.tool(a.id, "leave_stream", { name: "four" });
    expect((await h.tool(a.id, "open_stream", { name: "five" })).isError).toBeUndefined();
    await h.tool(a.id, "leave_stream", { name: "five" });
    // Creations so far this hour; more are never refused for count.
    for (const n of ["six"]) {
      expect((await h.tool(a.id, "open_stream", { name: n })).isError).toBeUndefined();
      await h.tool(a.id, "leave_stream", { name: n });
    }
    // And after all those creations the Duck can still join an existing Stream it is not in.
    seed("eight", b.id);
    const joined = await h.tool(a.id, "open_stream", { name: "eight" });
    expect(joined.isError).toBeUndefined();
    expect(text(joined)).toMatch(/^Joined branch/);
  });

  it("branch off an existing branch with from; an unknown base is an error; the older tool names still answer", async () => {
    flagOn(true);
    const h = await start();
    const a = await mainChat(h);
    await h.tool(a.id, "open_stream", { branch: "feat/a" });
    const ws = h.store.duckStreams(h.store.duckBySession(a.id)!.id)[0]!;
    fs.writeFileSync(path.join(ws.path, "only-a.txt"), "x\n");
    git(ws.path, "add", ".");
    git(ws.path, "-c", "user.name=T", "-c", "user.email=t@e.com", "commit", "-q", "-m", "a");
    const off = await h.tool(a.id, "open_stream", { name: "Part two", from: "feat/a" });
    expect(off.isError).toBeUndefined();
    const part = h.store.duckStreams(h.store.duckBySession(a.id)!.id)[1]!;
    expect(fs.existsSync(path.join(part.path, "only-a.txt"))).toBe(true);
    const ghost = await h.tool(a.id, "open_stream", { name: "x", from: "no-such-branch" });
    expect(ghost.isError).toBe(true);
    expect((await h.tool(a.id, "open_stream", {})).isError).toBe(true);
    // A chat begun before this update may still call the old names.
    const old = await mainChat(h);
    expect((await h.tool(old.id, "join_branch", { branch: "feat/a" })).isError).toBeUndefined();
    expect(h.store.duckStreams(h.store.duckBySession(old.id)!.id).map((w) => w.branch)).toEqual(["feat/a"]);
    expect((await h.tool(old.id, "join_branch", { duck: "nobody" })).isError).toBe(true);
    expect((await h.tool(old.id, "branch_off", { name: "Old way" })).isError).toBeUndefined();
  });
});

describe("Main read-only and edits in Streams", () => {
  const edit = (h: Awaited<ReturnType<typeof start>>, id: string, file: string): string | null =>
    (h.host as unknown as { guardEdit(id: string, files: string[]): string | null }).guardEdit(id, [file]);

  it("an edit under Main is refused for a Duck in a git pond; the same edit in a Stream it joined is allowed and locked", async () => {
    flagOn(true);
    const h = await start();
    const a = await mainChat(h);
    const b = await mainChat(h);
    const root = mainReadOnlyRoot(h.store, a);
    expect(readOnlyDenial(root, a.cwd, "Write", { file_path: "new.txt" })).toBe(READ_ONLY_ROOT_REASON);
    expect(readOnlyDenial(root, a.cwd, "Edit", { file_path: path.join(h.repo, "a.txt") })).toBe(READ_ONLY_ROOT_REASON);
    await h.tool(a.id, "open_stream", { name: "Login" });
    const stream = h.store.duckStreams(h.store.duckBySession(a.id)!.id)[0]!;
    const file = path.join(stream.path, "a.txt");
    expect(readOnlyDenial(root, a.cwd, "Edit", { file_path: file })).toBeNull();
    expect(edit(h, a.id, file)).toBeNull();
    // A Duck that has not joined it may not edit there, and says how to join.
    expect(edit(h, b.id, file)).toMatch(/not joined.*open_stream/);
    // Once it joins, the lock is per file: it waits while a holds a.txt, and may edit any other file.
    await h.tool(b.id, "open_stream", { branch: stream.branch });
    expect(edit(h, b.id, file)).toMatch(/locked/);
    expect(edit(h, b.id, path.join(stream.path, "other.txt"))).toBeNull();
    // Leaving takes the right to edit away.
    await h.tool(b.id, "leave_stream");
    expect(edit(h, b.id, path.join(stream.path, "third.txt"))).toMatch(/not joined/);
  });
});

describe("the thread context places the duck", () => {
  const note = (h: Awaited<ReturnType<typeof start>>, s: SessionRow): string =>
    (h.host as unknown as { contextNote(s: SessionRow): string }).contextNote(s);

  it("flag on, in Main: read-only, the active branches and the three tools", async () => {
    flagOn(true);
    const h = await start();
    const a = (await h.call("POST", "/native/sessions", body(h, { place: { kind: "new", branch: "feat/a" } }))).json
      .session as SessionRow;
    h.store.setTitle(a.id, "Login");
    const main = await mainChat(h);
    const text = note(h, main);
    expect(text).toContain("Main is read-only for ducks");
    expect(text).toContain("Squeak never picks a stream for you");
    expect(text).toContain("pond app");
    expect(text).toMatch(new RegExp(`- feat\\/a: .*ducks: ${h.store.duckBySession(a.id)!.name}`));
    for (const t of ["streams", "open_stream", "leave_stream"]) expect(text).toContain(t);
  });
});

describe("Streams and the Duck's record", () => {
  it("a chat started inside a Stream counts as its Duck joining it", async () => {
    flagOn(true);
    const h = await start();
    const made = await h.call("POST", "/native/sessions", body(h, { place: { kind: "new", branch: "feat/login" } }));
    const duck = h.store.duckBySession(made.json.session.id)!;
    expect(h.store.duckStreams(duck.id).map((w) => w.branch)).toEqual(["feat/login"]);
  });

  it("a Stream with a joined Duck is not cleaned up; once the Duck leaves it can be", async () => {
    flagOn(true);
    const h = await start();
    const a = await mainChat(h);
    await h.tool(a.id, "open_stream", { name: "Kept" });
    const stream = h.store.duckStreams(h.store.duckBySession(a.id)!.id)[0]!;
    // Branch merged and folder clean: only the joined Duck keeps it.
    const placement = h.placement;
    expect(await placement.cleanup(h.pond.id)).toEqual([]);
    await h.tool(a.id, "leave_stream");
    // Leaving also starts a clean-up pass of its own; either way the folder is gone once the passes finish.
    await placement.cleanup(h.pond.id);
    await vi.waitFor(() => expect(h.store.getWorkspace(stream.id)!.state).toBe("archived"));
  });
});

describe("a Duck's Streams are the ones it is in now", () => {
  function rig() {
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "app", rootPath: "/p", defaultBranch: "main" });
    const stream = (name: string) =>
      store.createWorkspace({ projectId: project.id, name, path: `/w/${name}`, branch: `sibhimanyu/${name}` });
    const chat = (workspaceId: string | null = null) => {
      const w = workspaceId ? store.getWorkspace(workspaceId) : null;
      return store.createSession({
        cwd: w?.path ?? "/p",
        agent: "claude",
        model: "m",
        permissionMode: "default",
        workspaceId,
        ...(w ? { branch: w.branch } : {}),
      });
    };
    const room = new Room({ store });
    const names = (duckId: string) => room.streamsOf(duckId).map((s) => s.branch.replace("sibhimanyu/", ""));
    const joinedAt = (duckId: string, ws: string, at: string) =>
      (store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): void } } }).db
        .prepare("UPDATE duck_streams SET joined_at=? WHERE duck_id=? AND workspace_id=?")
        .run(at, duckId, ws);
    return { store, project, stream, chat, names, joinedAt };
  }

  it("the Stream the Duck's chat is in comes first, then the most recent join", () => {
    const r = rig();
    const [a, b, c] = ["a", "b", "c"].map(r.stream);
    const chat = r.chat(a!.id);
    const d = r.store.createDuck({ projectId: r.project.id, name: "Pip", currentSessionId: chat.id });
    r.store.joinDuckStream(d.id, b!.id);
    r.store.joinDuckStream(d.id, c!.id);
    r.joinedAt(d.id, a!.id, "2026-12-03T08:00:00.000Z");
    r.joinedAt(d.id, b!.id, "2026-12-03T08:01:00.000Z");
    r.joinedAt(d.id, c!.id, "2026-12-03T08:02:00.000Z");
    expect(r.names(d.id)).toEqual(["a", "c", "b"]);
  });

  it("archiving a Stream removes it from every Duck in it", () => {
    const r = rig();
    const [a, b] = ["a", "b"].map(r.stream);
    const d = r.store.createDuck({ projectId: r.project.id, name: "Pip" });
    r.store.joinDuckStream(d.id, a!.id);
    r.store.joinDuckStream(d.id, b!.id);
    r.store.setWorkspaceState(a!.id, "archived");
    expect(r.names(d.id)).toEqual(["b"]);
    expect(r.store.ducksInStream(a!.id)).toEqual([]);
    r.store.setWorkspaceState(a!.id, "ready");
    expect(r.names(d.id)).toEqual(["b"]);
  });

  it("a Stream the Duck opened (open_stream) stays when its chat moves, and a later open makes a place join its own", () => {
    const r = rig();
    const [a, b, c] = ["a", "b", "c"].map(r.stream);
    const chat = r.chat();
    const d = r.store.createDuck({ projectId: r.project.id, name: "Pip", currentSessionId: chat.id });
    r.store.joinDuckStream(d.id, a!.id);
    r.store.moveSessionPlace(chat.id, { cwd: b!.path, workspaceId: b!.id, branch: b!.branch });
    r.store.joinDuckStream(d.id, c!.id);
    r.store.moveSessionPlace(chat.id, { cwd: c!.path, workspaceId: c!.id, branch: c!.branch });
    expect(new Set(r.names(d.id))).toEqual(new Set(["a", "c"]));
    r.store.joinDuckStream(d.id, b!.id);
    r.store.moveSessionPlace(chat.id, { cwd: "/p", workspaceId: null, branch: null });
    expect(new Set(r.names(d.id))).toEqual(new Set(["a", "b", "c"]));
  });
});
