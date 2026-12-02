import { describe, expect, it } from "vitest";

import { buildDirectory, Directory, KEEP_VERSIONS, spokenModelLabel, VERSION_TTL_MS } from "./call-in-directory.js";
import type { DirectoryDependencies, MemoTarget } from "./call-in-types.js";

const chat = (n: number, workspace: string | null = null): MemoTarget => ({
  target: `t${n}`,
  label: `chat ${n}`,
  workspace,
});

const deps = (targets: MemoTarget[], extra: Partial<DirectoryDependencies> = {}): DirectoryDependencies =>
  ({
    targets: () => targets,
    caller: () => "200",
    store: {},
    channel: "c",
    key: "k",
    ...extra,
  }) as DirectoryDependencies;

describe("buildDirectory", () => {
  it("numbers a flat list from one and keeps the target behind each number", () => {
    const built = buildDirectory(deps([chat(1), chat(2)]));
    expect(built.items).toEqual([
      { n: 1, label: "chat 1" },
      { n: 2, label: "chat 2" },
    ]);
    expect(built.targets.map((t) => t.target)).toEqual(["t1", "t2"]);
    expect(built.workspaces).toBeUndefined();
  });

  it("groups by workspace once two workspaces exist", () => {
    const built = buildDirectory(deps([chat(1, "a"), chat(2, "b"), chat(3, "a")]));
    expect(built.workspaces?.map((w) => w.chats.map((c) => c.label))).toEqual([["chat 1", "chat 3"], ["chat 2"]]);
  });

  it("keeps the same version for the same list and changes it when the list, caller, voice or persona changes", () => {
    const base = buildDirectory(deps([chat(1)])).version;
    expect(buildDirectory(deps([chat(1)])).version).toBe(base);
    expect(base).toMatch(/^[0-9a-f]{12}$/);
    expect(buildDirectory(deps([chat(1), chat(2)])).version).not.toBe(base);
    expect(buildDirectory(deps([chat(1)], { caller: () => "201" })).version).not.toBe(base);
    expect(buildDirectory(deps([chat(1)], { voiceKey: () => "kokoro" })).version).not.toBe(base);
    expect(buildDirectory(deps([chat(1)], { terse: () => true })).version).not.toBe(base);
  });
});

describe("Directory versions", () => {
  const hooks = { now: () => 0, persist: () => undefined, stopped: () => false, canParts: () => false };

  it("keeps the newest eight on restore and drops ones unused for half an hour", () => {
    const dir = new Directory(deps([]), hooks);
    const saved = Array.from({ length: KEEP_VERSIONS + 2 }, (_, i) => ({
      version: `v${i}`,
      targets: [`t${i}`],
      spaces: [],
      usedAt: 1_000_000,
    }));
    saved.push({ version: "old", targets: [], spaces: [], usedAt: 1_000_000 - VERSION_TTL_MS - 1 });
    dir.restore(saved, 1_000_000);
    expect([...dir.versions.keys()]).toEqual(saved.slice(2, KEEP_VERSIONS + 2).map((v) => v.version));
    expect(dir.snapshot(5).map((v) => v.version)).toEqual([...dir.versions.keys()]);
  });

  it("drops a version from all three maps together", () => {
    const dir = new Directory(deps([]), hooks);
    dir.restore([{ version: "v", targets: ["t"], spaces: [{ workspaceId: "w", label: "l" }], usedAt: 1 }], 1);
    dir.dropVersion("v");
    expect(dir.versions.size + dir.newChatSpaces.size + dir.versionUsed.size).toBe(0);
  });
});

describe("spokenModelLabel", () => {
  it("says a middle dot as a pause", () => expect(spokenModelLabel("Opus 5.5 · 1M")).toBe("Opus 5.5, 1M"));
});
