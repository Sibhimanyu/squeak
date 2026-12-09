import { describe, expect, it, vi } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { generateChannel } from "../remote/remote-crypto.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { DirectoryCache } from "./directory-cache.js";
import { dirPath, sealDirectory } from "./memo-protocol.js";

import { buildDirectory, Directory, KEEP_VERSIONS, VERSION_TTL_MS } from "./call-in-directory.js";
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
});

describe("DirectoryCache", () => {
  it("answers once read, keeps the last list through a failed read, and reports changes", async () => {
    const db = new FakeRtdb();
    const store = new RtdbRest(await db.start());
    const { channelId, key } = generateChannel();
    const doc = (version: string) =>
      sealDirectory(key, { v: 1, at: Date.now(), version, caller: "35210", items: [{ n: 1, label: "a" }] });
    const cache = new DirectoryCache(store, channelId, key);
    expect(cache.current()).toBeNull();
    await store.set(dirPath(channelId), doc("v1"));
    expect((await cache.refresh())?.version).toBe("v1");
    const flaky = new DirectoryCache(
      {
        get: async () => {
          throw new Error("offline");
        },
        watch: () => () => undefined,
      },
      channelId,
      key,
    );
    expect(await flaky.refresh()).toBeNull();
    const changes: Array<string | undefined> = [];
    cache.start((d) => changes.push(d?.version));
    await store.set(dirPath(channelId), doc("v2"));
    await vi.waitFor(() => expect(changes).toEqual(["v2"]), { timeout: 2000, interval: 10 });
    cache.stop();
    await db.stop();
  });
});
