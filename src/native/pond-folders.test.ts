import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PondFolders } from "./pond-folders.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-folders-")));
  dirs.push(base);
  const squeak = path.join(base, "squeak");
  const store = new NativeStore(":memory:");
  const folders = new PondFolders(store, { squeakRoot: squeak });
  const mgr = new WorkspaceManager({ store, squeakRoot: squeak, gitUser: "t" });
  const repo = (name: string, where = base): string => {
    const dir = path.join(where, name);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@t");
    git(dir, "config", "user.name", "t");
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "one");
    return dir;
  };
  return { base, squeak, store, folders, mgr, repo };
}

describe("the Pond folder layout", () => {
  it("puts a Pond's main and Streams in one container named for the Pond", () => {
    const f = fixture();
    const main = path.join(f.squeak, "my-pond", "main");
    fs.mkdirSync(main, { recursive: true });
    const project = f.store.createProject({ name: "My Pond", rootPath: main, defaultBranch: "main" });
    expect(f.folders.containerOf(project)).toBe(path.join(f.squeak, "my-pond"));
    expect(f.folders.mainPathOf(project)).toBe(main);
    expect(f.folders.streamPathOf(project, "wren")).toBe(path.join(f.squeak, "my-pond", "streams", "wren"));
    expect(f.folders.isStreamFolder(path.join(f.squeak, "my-pond", "streams", "wren"))).toBe(true);
    expect(f.folders.isStreamFolder(main)).toBe(false);
  });

  it("keeps an add-existing Pond where it is and puts only its Streams in the container", async () => {
    const f = fixture();
    const elsewhere = f.repo("gamma", path.join(f.base, "code"));
    const pond = f.mgr.addProject(elsewhere, "Gamma");
    expect(pond.rootPath).toBe(elsewhere);
    const ws = f.mgr.createWorkspace(pond.id, undefined, "crow");
    expect(ws.path).toBe(path.join(f.squeak, "gamma", "streams", "crow"));
    expect(git(ws.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);
    // The container is stable once a Stream is in it, however the name is asked for.
    expect(f.folders.containerOf(pond)).toBe(path.join(f.squeak, "gamma"));
    expect(f.folders.streamPathOf(pond, "next")).toBe(path.join(f.squeak, "gamma", "streams", "next"));
  });

  it("a Pond whose Streams were all cleaned up keeps its container (no -2 appears)", () => {
    const f = fixture();
    const pond = f.mgr.addProject(f.repo("delta", path.join(f.base, "code")), "Delta");
    const ws = f.mgr.createWorkspace(pond.id, undefined, "heron");
    // The row is gone and the folder removed, but the folder tree of the Pond's worktrees is still its own.
    expect(f.folders.containerOf(pond)).toBe(path.join(f.squeak, "delta"));
    f.store.setWorkspaceState(ws.id, "archived");
    git(pond.rootPath, "worktree", "remove", "--force", ws.path);
    expect(f.folders.containerOf(pond)).toBe(path.join(f.squeak, "delta"));
  });
});

describe("new Ponds land in the layout", () => {
  it("a Pond from scratch is ~/squeak/<slug>/main, an empty folder Pond", () => {
    const f = fixture();
    const pond = f.mgr.createBlankPond("Fresh Start");
    expect(pond).toMatchObject({ name: "Fresh Start", kind: "folder" });
    expect(pond.rootPath).toBe(path.join(f.squeak, "fresh-start", "main"));
    expect(fs.readdirSync(pond.rootPath)).toEqual([]);
    // Nothing is left loose in ~/squeak.
    expect(fs.readdirSync(f.squeak)).toEqual(["fresh-start"]);
    // The same name again is a second Pond.
    expect(f.mgr.createBlankPond("Fresh Start").rootPath).toBe(path.join(f.squeak, "fresh-start-2", "main"));
  });

  it("a Stream of a Pond in the layout is a worktree under its container's streams folder", () => {
    const f = fixture();
    const main = f.repo("main", path.join(f.squeak, "orchard"));
    const pond = f.mgr.addProject(main, "Orchard");
    const ws = f.mgr.createWorkspace(pond.id);
    expect(path.dirname(ws.path)).toBe(path.join(f.squeak, "orchard", "streams"));
    // Streams are beside main, never inside it.
    expect(ws.path.startsWith(`${main}${path.sep}`)).toBe(false);
  });
});
