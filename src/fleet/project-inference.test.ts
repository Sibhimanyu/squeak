import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeRemoteUrl } from "../core/repository.js";
import { ProjectInference, readKnownPonds, type KnownPond } from "./project-inference.js";
import { buildDirectory, withFleetSessions, type DirSession } from "../flotilla/directory.js";
import { MainRepoFinder, matchPond } from "../remote/pond-match.js";
import { phonePondsOf } from "../remote/native-phone.js";
import type { FleetMonitor } from "./fleet-monitor.js";
import { buildState } from "./state-test-util.js";
import type { FleetSession } from "./types.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-proj-"));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const PONDS: KnownPond[] = [
  { id: "pond-a", projectId: "proj-a", gitRemote: "git@github.com:Acme/App.git", folder: "/work/app" },
  { id: "pond-b", gitRemote: "https://github.com/acme/other", folder: "/work/other" },
  { id: "pond-c", projectId: "proj-c", folder: "/work/app/packages/c" },
];

function make(remotes: Record<string, string | null> = {}, now = () => 0) {
  const readRemote = vi.fn(async (d: string) => remotes[d] ?? null);
  const inf = new ProjectInference({ supportDir: dir, ponds: () => PONDS, readRemote, now });
  return { inf, readRemote };
}

describe("ProjectInference", () => {
  it("uses a native chat's own projectId", () => {
    const { inf } = make();
    expect(inf.infer({ key: "k", cwd: "/elsewhere", projectId: "proj-x" })).toEqual({
      projectId: "proj-x",
      projectSource: "native",
    });
  });

  it("matches the cwd's git remote across https and ssh forms", async () => {
    const { inf } = make({
      "/tmp/clone": "https://github.com/acme/app.git",
      "/tmp/o": "ssh://git@github.com/acme/other.git/",
    });
    const sessions = [
      { key: "1", cwd: "/tmp/clone" },
      { key: "2", cwd: "/tmp/o" },
    ];
    expect(inf.infer({ ...sessions[0]! })).toBeNull(); // not read yet
    await inf.warm(sessions);
    expect(inf.infer({ ...sessions[0]! })).toEqual({ projectId: "proj-a", projectSource: "remote" });
    // a pond with no project answers by its own id
    expect(inf.infer({ ...sessions[1]! })).toEqual({ projectId: "pond-b", projectSource: "remote" });
  });

  it("falls back to the folder, deepest first, and to none", async () => {
    const { inf } = make();
    await inf.warm([{ cwd: "/work/app/src" }]);
    expect(inf.infer({ key: "1", cwd: "/work/app/src" })).toEqual({ projectId: "proj-a", projectSource: "folder" });
    expect(inf.infer({ key: "2", cwd: "/work/app/packages/c/x" })).toEqual({
      projectId: "proj-c",
      projectSource: "folder",
    });
    expect(inf.infer({ key: "3", cwd: "/work/application" })).toBeNull();
    expect(inf.infer({ key: "4", cwd: null })).toBeNull();
  });

  it("orders rules: correction, native, remote, folder", async () => {
    const { inf } = make({ "/work/other/x": "git@github.com:acme/app.git" });
    await inf.warm([{ cwd: "/work/other/x" }]);
    const s = { key: "s", cwd: "/work/other/x" };
    expect(inf.infer(s)).toEqual({ projectId: "proj-a", projectSource: "remote" }); // remote beats folder (pond-b)
    expect(inf.infer({ ...s, projectId: "proj-n" })?.projectSource).toBe("native"); // native beats remote
    expect(inf.correct("s", "pond-b")).toEqual({ ok: true });
    expect(inf.infer({ ...s, projectId: "proj-n" })).toEqual({ projectId: "pond-b", projectSource: "corrected" });
  });

  it("a null correction means no project, and survives a restart at 0600", () => {
    const { inf } = make();
    expect(inf.correct("s", null)).toEqual({ ok: true });
    expect(inf.infer({ key: "s", cwd: "/work/app", projectId: "proj-x" })).toBeNull();
    const file = path.join(dir, "project-corrections.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ s: null });
    const again = make().inf;
    expect(again.infer({ key: "s", cwd: "/work/app" })).toBeNull();
  });
});

describe("readKnownPonds", () => {
  it("reads active ponds from flotilla/ponds.json, none when absent", () => {
    expect(readKnownPonds(dir)).toEqual([]);
    fs.mkdirSync(path.join(dir, "flotilla"));
    fs.writeFileSync(
      path.join(dir, "flotilla", "ponds.json"),
      JSON.stringify({
        ponds: {
          a: { id: "a", status: "active", projectId: "p", gitRemote: "git@h:o/r.git" },
          b: { id: "b", status: "removed" },
        },
      }),
    );
    expect(readKnownPonds(dir)).toEqual([{ id: "a", projectId: "p", gitRemote: "git@h:o/r.git" }]);
  });
});

describe("normalizeRemoteUrl", () => {
  it.each(["git@GitHub.com:Org/Repo.git", "https://github.com/org/repo/", "https://user:tok@github.com/Org/Repo"])(
    "%s",
    (url) => {
      expect(normalizeRemoteUrl(url)).toBe("github.com/org/repo");
    },
  );
});

// from pond-id-state
const dirs: string[] = [];

// from pond-id-state
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// from pond-id-state
function world() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "squeak-pondid-")));
  dirs.push(root);
  const main = path.join(root, "repos", "greenroom");
  const worktree = path.join(root, "elsewhere", "hong-kong");
  const admin = path.join(main, ".git", "worktrees", "hong-kong");
  fs.mkdirSync(admin, { recursive: true });
  fs.mkdirSync(worktree, { recursive: true });
  fs.writeFileSync(path.join(admin, "commondir"), "../..\n");
  fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${admin}\n`);
  return { root, main, worktree };
}

// from pond-id-state
const fleet = (key: string, extra: Partial<FleetSession>): FleetSession =>
  ({
    key,
    agent: "claude",
    origin: "terminal",
    state: "idle",
    title: key,
    repoName: null,
    branch: null,
    cwd: null,
    detail: "",
    lastActivityAt: "2026-11-13T00:00:00.000Z",
    ...extra,
  }) as unknown as FleetSession;

describe("pond-id-state", () => {
  it("places native, worktree-outside-folder, nested and home-folder chats, and agrees with the directory and phone view", () => {
    const { main, worktree, root } = world();
    const repos = new MainRepoFinder();
    const directory = buildDirectory({
      projects: [{ id: "proj-g", name: "greenroom", rootPath: main }],
      workspaces: [{ id: "ws1", projectId: "proj-g", name: "hong-kong", state: "ready" }],
      records: [],
      prefs: () => undefined,
      order: { mode: "newest", ids: [] },
      sessions: [],
      repos,
    });
    const sessions = [
      fleet("squeak-native:1", { origin: "squeak", projectId: "proj-g", cwd: worktree }),
      fleet("terminal:wt", { cwd: worktree }),
      fleet("terminal:in", { cwd: path.join(main, "src") }),
      fleet("terminal:home", { cwd: root }),
    ];
    const ponds = phonePondsOf(directory);
    const pondIdOf = (s: FleetSession): string | null => matchPond(ponds, s, repos)?.id ?? null;
    const monitor = {
      snapshot: {
        generatedAt: "t",
        sessions: sessions.slice(2),
        active: sessions.slice(0, 2),
        attention: [],
        codexUsage: null,
      },
    } as unknown as FleetMonitor;
    const state = buildState(monitor, { pondIdOf }) as {
      active: Array<{ key: string; pondId?: string }>;
      others: Array<{ key: string; pondId?: string }>;
    };
    const byKey = new Map([...state.active, ...state.others].map((s) => [s.key, s.pondId]));
    expect(byKey.get("squeak-native:1")).toBe("proj-g");
    expect(byKey.get("terminal:wt")).toBe("proj-g");
    expect(byKey.get("terminal:in")).toBe("proj-g");
    expect(byKey.has("terminal:home")).toBe(true);
    expect(byKey.get("terminal:home")).toBeUndefined();
    expect(JSON.stringify(state)).not.toContain('"pondId":null');

    // The directory places the same chats the same way.
    const dirSessions: DirSession[] = sessions.map((s) => ({
      key: s.key,
      native: s.origin === "squeak",
      projectId: s.projectId ?? null,
      cwd: s.cwd,
    }));
    const placed = withFleetSessions(directory, dirSessions, repos);
    for (const s of sessions) expect(placed.threads[s.key] ?? undefined).toBe(byKey.get(s.key));
  });
});
