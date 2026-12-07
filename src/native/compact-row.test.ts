import { describe, expect, it } from "vitest";

import { boundaryInfo, compactText, tokenWords } from "./compact-row.js";
import { SessionHost } from "./host.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

class FakeRunner implements Runner {
  sent: string[] = [];
  readonly canSteer = false;
  constructor(readonly hooks: RunnerHooks) {}
  async send(text: string) {
    this.sent.push(text);
    this.hooks.onStatus("working");
  }
  async steer() {
    return false;
  }
  async interrupt() {}
  async setPermissionMode() {}
  async setModel() {}
  async close() {}
}

function setup() {
  const store = new NativeStore(":memory:");
  const runners: FakeRunner[] = [];
  const host = new SessionHost({
    store,
    runnerFactory: (_s: SessionRow, hooks) => {
      const r = new FakeRunner(hooks);
      runners.push(r);
      return r;
    },
  });
  return { store, host, runners };
}

const spec = { cwd: "/w", agent: "claude" as const, model: "claude-opus-5[1m]", permissionMode: "default" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const reply = (used: number) => ({
  type: "assistant",
  message: { content: [{ type: "text", text: "ok" }], usage: { input_tokens: used, output_tokens: 10 } },
});
const boundary = (pre: number, trigger: "manual" | "auto") => ({
  type: "system",
  subtype: "compact_boundary",
  compact_metadata: { trigger, pre_tokens: pre },
});

function compactRows(store: NativeStore, id: string) {
  return store
    .messagesBefore(id, null, 200)
    .filter((m) => m.kind === "system/note" && (m.payload as { compact?: unknown }).compact)
    .map((m) => m.payload as { text: string; compact: Record<string, unknown>; autoCompact?: boolean });
}

describe("compaction row wording", () => {
  it("formats tokens and every state", () => {
    expect(tokenWords(412_000)).toBe("412k");
    expect(tokenWords(38_400)).toBe("38k");
    expect(tokenWords(850)).toBe("850");
    expect(tokenWords(1_250_000)).toBe("1.3M");
    expect(compactText({ state: "running", auto: false })).toBe("Compacting…");
    expect(compactText({ state: "done", auto: false, before: 412_000, after: 38_000 })).toBe(
      "Compacted · 412k → 38k tokens",
    );
    expect(compactText({ state: "done", auto: true, before: 412_000 })).toBe(
      "Compacted automatically · was 412k tokens",
    );
    expect(compactText({ state: "failed", auto: false, reason: "busy" })).toBe("Couldn't compact: busy");
    expect(boundaryInfo(boundary(5000, "auto"))).toEqual({ before: 5000, auto: true });
  });
});

describe("compaction row in the host", () => {
  it("manual: Compacting…, then before from the boundary, then the after from the next usage report", async () => {
    const { host, store, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onMessage("agent", "assistant", reply(412_000));
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    await host.compact(s.id);
    await tick(10);
    expect(compactRows(store, s.id).map((r) => r.text)).toEqual(["Compacting…"]);

    runners[0]!.hooks.onMessage("agent", "system/compact_boundary", boundary(412_000, "manual"));
    expect(compactRows(store, s.id).map((r) => r.text)).toEqual(["Compacted · was 412k tokens"]);
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    expect(compactRows(store, s.id).map((r) => r.text)).toEqual(["Compacted · was 412k tokens"]);

    runners[0]!.hooks.onMessage("agent", "assistant", reply(38_000));
    const rows = compactRows(store, s.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toBe("Compacted · 412k → 38k tokens");
    expect(rows[0]!.compact).toMatchObject({ state: "done", auto: false, before: 412_000, after: 38_010 });
    // later usage does not rewrite it
    runners[0]!.hooks.onMessage("agent", "assistant", reply(60_000));
    expect(compactRows(store, s.id)[0]!.text).toBe("Compacted · 412k → 38k tokens");
  });

  it("a typed /compact gets the same row as the button", async () => {
    const { host, store, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    await host.send(s.id, "/compact keep the plan", { origin: { kind: "outside" } });
    await tick(10);
    expect(compactRows(store, s.id).map((r) => r.text)).toEqual(["Compacting…"]);
  });

  it("automatic: the host's own compaction says so", async () => {
    const { host, store, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onMessage("agent", "assistant", reply(950_000));
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    expect(compactRows(store, s.id).map((r) => r.text)).toEqual(["Compacting automatically…"]);
    runners[0]!.hooks.onMessage("agent", "system/compact_boundary", boundary(950_000, "auto"));
    runners[0]!.hooks.onMessage("agent", "assistant", reply(30_000));
    const rows = compactRows(store, s.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toBe("Compacted automatically · 950k → 30k tokens");
    expect(rows[0]!.autoCompact).toBe(true);
  });

  it("the CLI's own compaction mid-turn gets a row too", async () => {
    const { host, store, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onMessage("agent", "system/compact_boundary", boundary(180_000, "auto"));
    expect(compactRows(store, s.id).map((r) => r.text)).toEqual(["Compacted automatically · was 180k tokens"]);
  });

  it("nothing compacted: the turn ends and the row says why instead of staying silent", async () => {
    const { host, store, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    await host.compact(s.id);
    await tick(10);
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    expect(compactRows(store, s.id).map((r) => r.text)).toEqual(["Couldn't compact: there was nothing to compact"]);
  });

  it("the runner erroring gives the reason row", async () => {
    const { host, store, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    await host.compact(s.id);
    await tick(10);
    runners[0]!.hooks.onTurnEnd("error", "Not logged in");
    await tick(30);
    expect(compactRows(store, s.id).map((r) => r.text)).toEqual(["Couldn't compact: Not logged in"]);
  });

  it("an ordinary failed turn never invents a compaction failure", async () => {
    const { host, store, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onTurnEnd("error", "boom");
    await tick(30);
    expect(compactRows(store, s.id)).toEqual([]);
  });
});
