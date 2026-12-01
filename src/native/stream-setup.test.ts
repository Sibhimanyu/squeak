import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { resolveSettings } from "./project-settings.js";
import { NativeStore } from "./store.js";
import { mergeCopyLists, readStreamSetup } from "./stream-setup.js";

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

  it("the file's commands are exposed but never become the setup script", () => {
    const p = pond({ setup: ["npm ci", "npm run build"] });
    let r = settingsOf(p);
    expect(r.effective.streamSetupCommands).toEqual(["npm ci", "npm run build"]);
    expect(r.effective.setupScript).toBeNull();
    expect(r.sources.setupScript).toBe("default");
    fs.writeFileSync(path.join(p.root, "conductor.json"), JSON.stringify({ scripts: { setup: "old" } }));
    r = settingsOf(p);
    expect(r.effective.setupScript).toBe("old");
    expect(r.sources.setupScript).toBe("conductor.json");
  });

  it("branchPrefix: the Mac wins, then the file, then the default", () => {
    const p = pond({ branchPrefix: "team" });
    expect(settingsOf(p).effective.branchPrefix).toBe("team/");
    saveOwn(p, { branchPrefix: "me/" });
    expect(settingsOf(p).effective.branchPrefix).toBe("me/");
  });

  it("copy lists combine without duplicates", () => {
    expect(mergeCopyLists([".env.example", "a/b"], [".env", "a/b/", "./.env.example"])).toEqual([
      ".env.example",
      "a/b",
      ".env",
    ]);
    expect(settingsOf(pond({ copy: [".env.example"] })).effective.copy).toEqual([".env.example"]);
  });

  it("no file yields today's settings unchanged", () => {
    const p = pond();
    fs.writeFileSync(path.join(p.root, "conductor.json"), JSON.stringify({ scripts: { setup: "old" } }));
    const r = settingsOf(p);
    expect(r.effective.setupScript).toBe("old");
    expect(r.sources.setupScript).toBe("conductor.json");
    expect(r.effective.branchPrefix).toBe("test-user/");
    expect(r.effective.copy).toEqual([]);
    expect(r.effective.streamSetupCommands).toEqual([]);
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
