import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { gitSpawnQueue } from "../utils/spawn-queue.js";
import { tempRepo } from "./checkpoints.test-fixture.js";
import { GitActions } from "./git-actions.js";
import { SessionHost, type HostEvent } from "./host.js";
import { RepoStates } from "./repo-state.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";
import type { WorkspaceManager } from "./workspaces.js";

// Real git on this Mac stalls ~3 s per launch (endpoint security).
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const git = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
const spawns = (): number => gitSpawnQueue.started;

const made: RepoStates[] = [];
afterEach(() => {
  while (made.length) made.pop()!.close();
});

function statusSetup() {
  const dir = tempRepo();
  const store = new NativeStore(":memory:");
  onTestFinished(() => store.close());
  store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "git" });
  const session = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
  const repoStates = new RepoStates();
  made.push(repoStates);
  const actions = new GitActions({
    store,
    workspaces: {} as WorkspaceManager,
    send: async () => ({ queued: false }),
    ghBin: null,
    repoStates,
  });
  return { dir, session, actions, repoStates };
}

describe("GET /native/sessions/:id/git answers from the cache while nothing changed", () => {
  it("runs no git process for a repeat read, and reads again after a commit or an index change", async () => {
    const { dir, session, actions } = statusSetup();
    const first = await actions.status(session.id);
    expect(first).toMatchObject({ branch: "main", dirty: 0 });

    const before = spawns();
    for (let i = 0; i < 5; i++) expect(await actions.status(session.id)).toEqual(first);
    expect(spawns() - before).toBe(0);

    fs.writeFileSync(path.join(dir, "a.txt"), "a2\n");
    git(dir, "add", "a.txt"); // the index moved
    expect((await actions.status(session.id)).dirty).toBe(1);

    git(dir, "commit", "-q", "-m", "second"); // HEAD and the branch ref moved
    const afterCommit = await actions.status(session.id);
    expect(afterCommit.dirty).toBe(0);

    const settled = spawns();
    await actions.status(session.id);
    expect(spawns() - settled).toBe(0);
  });

  it("reads again when the host saw an edit in the folder (the working tree never touches .git)", async () => {
    const { dir, session, actions, repoStates } = statusSetup();
    await actions.status(session.id);
    fs.writeFileSync(path.join(dir, "new.txt"), "n\n"); // an untracked file: nothing under .git moved
    expect((await actions.status(session.id)).dirty).toBe(0); // still the cached answer, with no process run

    repoStates.bump(dir);
    expect((await actions.status(session.id)).dirty).toBe(1);
  });
});

interface Delivery {
  hooks: RunnerHooks;
}

function hostSetup(repoStates: RepoStates) {
  const store = new NativeStore(":memory:");
  let latest: Delivery | undefined;
  let delivered: (() => void) | undefined;
  const host = new SessionHost({
    store,
    repoStates,
    runnerFactory: (_s: SessionRow, hooks: RunnerHooks): Runner => ({
      canSteer: false,
      send: async (_text, o) => {
        await o?.after; // the turn's start checkpoint is taken first
        latest = { hooks };
        hooks.onStatus("working");
        delivered?.();
      },
      steer: async () => false,
      interrupt: async () => {},
      setPermissionMode: async () => {},
      close: async () => {},
    }),
  });
  onTestFinished(async () => {
    await host.stop();
    store.close();
  });
  const endTurn = (id: string): Promise<void> =>
    new Promise((resolve) => {
      const onEvent = (e: HostEvent): void => {
        if (e.type === "status" && e.sessionId === id && e.status === "idle") {
          host.off("event", onEvent);
          resolve();
        }
      };
      host.on("event", onEvent);
      latest!.hooks.onTurnEnd("idle");
    });
  /** Sends and waits until the agent has the message (the start checkpoint is taken by then). */
  const send = async (id: string, text: string): Promise<void> => {
    const got = new Promise<void>((resolve) => (delivered = resolve));
    await host.send(id, text, { origin: { kind: "outside" } });
    await got;
  };
  return { host, store, hooks: () => latest!.hooks, endTurn, send };
}

const toolUse = (id: string, name: string, input: unknown) => ({
  type: "assistant",
  message: { id: "m1", content: [{ type: "tool_use", id, name, input }] },
});
const toolResult = (id: string) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: false }] },
});

describe("the host tells the repository-state cache what its Ducks do", () => {
  it("a finished tool step in a chat's folder invalidates that folder's cache and announces it", async () => {
    const dir = tempRepo();
    const repoStates = new RepoStates();
    made.push(repoStates);
    const { store, hooks, send } = hostSetup(repoStates);
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    await send(s.id, "edit a file");

    const compute = vi.fn(async () => "read");
    await repoStates.cached(dir, "status", compute);
    await repoStates.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(1);

    const told = new Promise<void>((resolve) => repoStates.once("change", () => resolve()));
    hooks().onMessage("agent", "assistant", toolUse("t1", "Edit", { file_path: path.join(dir, "a.txt") }));
    expect(await repoStates.cached(dir, "status", compute)).toBe("read");
    expect(compute).toHaveBeenCalledTimes(1); // a step that has not finished changes nothing yet
    hooks().onMessage("agent", "user", toolResult("t1"));
    await repoStates.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(2);
    await told;
  });
});

describe("turn diffs are stored when the turn ends", () => {
  it("stores the turn's files at its end, serves them without git, and fills older turns in behind the request", async () => {
    const dir = tempRepo();
    const repoStates = new RepoStates();
    made.push(repoStates);
    const { host, store, hooks, endTurn, send } = hostSetup(repoStates);
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });

    await send(s.id, "first");
    fs.writeFileSync(path.join(dir, "a.txt"), "a2\n");
    fs.writeFileSync(path.join(dir, "new.txt"), "n\n");
    hooks().onMessage("agent", "assistant", { type: "assistant", uuid: "u-1" });
    await endTurn(s.id);

    // Stored by the turn's end (nobody asked for the turns yet).
    await vi.waitFor(() =>
      expect(
        store
          .turnFiles(s.id)
          .get(1)
          ?.map((f) => f.path)
          .sort(),
      ).toEqual(["a.txt", "new.txt"]),
    );

    const before = spawns();
    const turns = await host.turns(s.id);
    expect(spawns() - before).toBe(0); // the request runs no git
    expect(turns[0]!.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(["A new.txt", "M a.txt"]);

    // A turn from before this change has no stored files: the request answers without them, a fill works them out.
    rawDbForTests(store).exec("DELETE FROM turn_files");
    const cold = await host.turns(s.id);
    expect(cold[0]!.files).toEqual([]);
    await vi.waitFor(() => expect(store.turnFiles(s.id).get(1)).toHaveLength(2));
    expect((await host.turns(s.id))[0]!.files).toHaveLength(2);
  });
});
