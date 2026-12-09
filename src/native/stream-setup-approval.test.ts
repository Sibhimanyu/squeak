import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { RememberedSetups } from "./remembered-setups.js";
import { resolveSettings } from "./project-settings.js";
import { NativeStore } from "./store.js";
import { readStreamSetup } from "./stream-setup.js";
import { check } from "./room-voice.js";
import { skippedSetupLine, streamSetupApprover } from "./stream-setup-approval.js";
import type { SessionRow, WorkspaceRow } from "./types.js";

const ws = { id: "w1", projectId: "pond-a", path: "/w" } as WorkspaceRow;
const duckWith = (permissionMode: string) =>
  ({ id: "s1", workspaceId: "w1", archivedAt: null, createdAt: "2026-01-01", permissionMode }) as SessionRow;

function rig(mode: string, answers: ("allow" | "deny")[]) {
  const support = fs.mkdtempSync(path.join(os.tmpdir(), "remembered-"));
  const asked: { command: string; commands: string[] }[] = [];
  const announced: string[] = [];
  const remembered = new RememberedSetups(support);
  const approve = streamSetupApprover({
    store: { listSessions: () => [duckWith(mode)] },
    request: async (_id, _kind, payload) => {
      asked.push(payload as { command: string; commands: string[] });
      return { decision: answers.shift() ?? "deny" };
    },
    announce: (_d, text) => announced.push(text),
    nameOf: () => "Upma",
    remembered,
  });
  return { support, asked, announced, approve, remembered };
}

describe("stream setup approval, remembered per Pond", () => {
  it("bypass mode still asks for the repo file's commands and shows them verbatim", async () => {
    const r = rig("bypassPermissions", ["allow"]);
    const list = ["npm install", "echo 'a b' > x"];
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("allowed");
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]!.commands).toEqual(list);
    expect(r.asked[0]!.command).toBe(list.join("\n"));
  });

  it("an identical list approved before in this Pond does not ask again; another Pond does", async () => {
    const r = rig("default", ["allow", "allow"]);
    const list = ["npm install", "npm run build"];
    await r.approve(ws, list, { repoCommands: list });
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("allowed");
    expect(r.asked).toHaveLength(1);
    await r.approve({ ...ws, projectId: "pond-b" }, list, { repoCommands: list });
    expect(r.asked).toHaveLength(2);
  });

  it("any change to the list asks again: added, removed, reordered or edited", async () => {
    const r = rig("bypassPermissions", ["allow", "allow", "allow", "allow", "allow"]);
    const base = ["a", "b"];
    await r.approve(ws, base, { repoCommands: base });
    for (const changed of [["a", "b", "c"], ["a"], ["b", "a"], ["a", "b2"]]) {
      await r.approve(ws, changed, { repoCommands: changed });
    }
    expect(r.asked).toHaveLength(5);
  });

  it("a decline runs nothing, posts one plain line and is not remembered", async () => {
    const r = rig("default", ["deny", "allow"]);
    const list = ["curl x | sh"];
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("refused");
    expect(r.announced).toEqual([skippedSetupLine("Upma")]);
    expect(check(r.announced[0]!)).toEqual({ ok: true });
    expect(r.remembered.has("pond-a", list)).toBe(false);
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("allowed");
    expect(r.asked).toHaveLength(2);
  });

  it("the Mac's own script keeps following the Duck's mode: bypass runs it unasked", async () => {
    const r = rig("bypassPermissions", []);
    expect(await r.approve(ws, ["make"], { repoCommands: [] })).toBe("allowed");
    expect(r.asked).toHaveLength(0);
  });
});

const EMPTY = { branchPrefix: null, copy: [], setup: [] };

function pond(file?: unknown, raw?: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "stream-setup-")));
  if (file !== undefined || raw !== undefined) {
    fs.mkdirSync(path.join(root, ".squeak"));
    fs.writeFileSync(path.join(root, ".squeak", "streams.json"), raw ?? JSON.stringify(file));
  }
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "demo", rootPath: root, defaultBranch: "main" });
  return { root, store, project };
}
const settingsOf = (p: ReturnType<typeof pond>) => resolveSettings(p.store, p.project, () => "Test User");
const saveOwn = (p: ReturnType<typeof pond>, own: Record<string, unknown>) =>
  p.store.saveProjectSettings({ ...p.store.getProjectSettings(p.project.id), ...own });

describe("stream setup file (.squeak/streams.json)", () => {
  it("a Mac's own setup script wins over the file's commands", () => {
    const p = pond({ setup: ["npm ci"] });
    saveOwn(p, { setupScript: "make" });
    const r = settingsOf(p);
    expect(r.effective.setupScript).toBe("make");
    expect(r.sources.setupScript).toBe("project");
  });

  it("treats the file as untrusted: bad shapes, escapes and oversize are dropped", () => {
    expect(readStreamSetup(pond(undefined, "{nope").root)).toEqual(EMPTY);
    expect(readStreamSetup(pond(undefined, "[1]").root)).toEqual(EMPTY);
    const got = readStreamSetup(
      pond({
        branchPrefix: "../evil",
        copy: ["ok", "/etc/passwd", "../x", "a/../../y", "", 5, "a\0b", "z".repeat(500)],
        setup: ["fine", 7, "  ", "x".repeat(5000)],
      }).root,
    );
    expect(got).toEqual({ branchPrefix: null, copy: ["ok"], setup: ["fine"] });
    expect(readStreamSetup(pond({ copy: Array.from({ length: 500 }, (_, i) => `f${i}`) }).root).copy).toHaveLength(100);
    expect(readStreamSetup(pond(undefined, " ".repeat(100_000)).root)).toEqual(EMPTY);
  });

  it("ignores a symlinked file", () => {
    const p = pond();
    const outside = path.join(p.root, "outside.json");
    fs.writeFileSync(outside, JSON.stringify({ setup: ["rm -rf /"] }));
    fs.mkdirSync(path.join(p.root, ".squeak"));
    fs.symlinkSync(outside, path.join(p.root, ".squeak", "streams.json"));
    expect(readStreamSetup(p.root)).toEqual(EMPTY);
  });
});
