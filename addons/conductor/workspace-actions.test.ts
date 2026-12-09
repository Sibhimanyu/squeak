import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { archiveWorkspace, createWorkspace, type WorkspaceRelay } from "./workspace-actions.js";
import { closeChat, type ChatCloserDeps } from "./close-chat.js";
import type { UiCloseResult } from "./ui.js";

const WS = "a88cd35b-d458-422e-bdc5-647293e22e98";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function conductorDb(options: { status?: string; state?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-actions-"));
  dirs.push(dir);
  const file = path.join(dir, "conductor.db");
  const db = new Database(file);
  db.exec(`
    CREATE TABLE repos (id TEXT, name TEXT, default_branch TEXT, remote_url TEXT, remote TEXT, hidden INTEGER);
    CREATE TABLE workspaces (id TEXT, repository_id TEXT, state TEXT, workspace_path TEXT, intended_target_branch TEXT, updated_at TEXT);
    CREATE TABLE sessions (id TEXT, workspace_id TEXT, status TEXT, is_hidden INTEGER);
    INSERT INTO repos VALUES ('r1', 'farm', 'main', 'https://github.com/me/farm.git', 'origin', 0);
    INSERT INTO repos VALUES ('r2', 'hidden', 'main', 'https://github.com/me/hidden.git', 'origin', 1);
    INSERT INTO repos VALUES ('r3', 'local-only', 'main', '', 'origin', 0);
  `);
  db.prepare("INSERT INTO workspaces VALUES (?, 'r1', ?, '/w/farm', 'release', '2026-10-24T10:00:00Z')").run(
    WS,
    options.state ?? "ready",
  );
  db.prepare("INSERT INTO sessions VALUES ('s1', ?, ?, 0)").run(WS, options.status ?? "idle");
  db.close();
  return file;
}

function relay(): WorkspaceRelay & { archived: string[]; created: unknown[] } {
  const archived: string[] = [];
  const created: unknown[] = [];
  return {
    archived,
    created,
    isReady: () => true,
    archiveWorkspace: async (id) => {
      archived.push(id);
      return { ok: true };
    },
    createWorkspace: async (args) => {
      created.push(args);
      return { ok: true };
    },
  };
}

describe("archiveWorkspace", () => {
  it("archives a resting, clean workspace through the relay", async () => {
    const r = relay();
    const outcome = await archiveWorkspace(
      { conductorDbPath: conductorDb(), relay: r, exists: () => true, dirty: async () => 0 },
      WS,
    );
    expect(outcome).toEqual({ ok: true });
    expect(r.archived).toEqual([WS]);
  });

  it("refuses while a chat works, with uncommitted changes, when git can't say, and when already archived", async () => {
    const cases: Array<[Parameters<typeof conductorDb>[0], number | null, RegExp]> = [
      [{ status: "working" }, 0, /is working/],
      [{ status: "needs_user_input" }, 0, /is working/],
      [{}, 3, /3 uncommitted changes/],
      [{}, null, /couldn't check/],
      [{ state: "archived" }, 0, /already archived/],
    ];
    for (const [db, dirty, reason] of cases) {
      const r = relay();
      const outcome = await archiveWorkspace(
        { conductorDbPath: conductorDb(db), relay: r, exists: () => true, dirty: async () => dirty },
        WS,
      );
      expect(outcome).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
      expect(r.archived).toEqual([]);
    }
  });
});

describe("createWorkspace", () => {
  it("makes one in a listed repository from its default branch, with our id, once Conductor lists it", async () => {
    const r = relay();
    const outcome = await createWorkspace(
      { conductorDbPath: conductorDb(), relay: r, newId: () => WS, sleep: vi.fn(async () => undefined) },
      "r1",
    );
    expect(outcome).toEqual({ ok: true, workspaceId: WS });
    expect(r.created).toEqual([
      { workspaceId: WS, repositoryId: "r1", repoUrl: "https://github.com/me/farm.git", baseBranch: "main" },
    ]);
  });
});

describe("close chat", () => {
  function deps(status: string | null, ui: UiCloseResult | null) {
    const hidden: string[] = [];
    const close = vi.fn(async () => ui!);
    const d: ChatCloserDeps = {
      lookup: (id) => (id === "s1" ? { status, workspaceId: "w1", title: "Fix it" } : null),
      hide: (id) => {
        hidden.push(id);
        return "closed";
      },
      ui: ui ? { close } : null,
    };
    return { d, hidden, close };
  }

  describe("closeChat", () => {
    it("hides it in the database when its tab is not open, or the window cannot be driven", async () => {
      for (const error of ["chat-not-open", "locked", "conductor-not-running", "no-menu", "helper-missing"]) {
        const { d, hidden } = deps("idle", { ok: false, error });
        expect(await closeChat(d, "s1")).toBe("closed");
        expect(hidden).toEqual(["s1"]);
      }
    });

    it("never touches a chat that is running or waiting on someone, nor one that does not exist", async () => {
      for (const status of ["working", "cancelling", "needs_user_input", "needs_plan_response"]) {
        const { d, hidden, close } = deps(status, { ok: true });
        expect(await closeChat(d, "s1")).toBe("busy");
        expect(close).not.toHaveBeenCalled();
        expect(hidden).toEqual([]);
      }
      const { d, close } = deps("idle", { ok: true });
      expect(await closeChat(d, "nope")).toBe("missing");
      expect(close).not.toHaveBeenCalled();
    });
  });
});
