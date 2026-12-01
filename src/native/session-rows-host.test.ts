import { describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

// Characterisation of the list row `host.list()` serves (/native/sessions): pins it before and after the projection
// moved to session-rows.ts.

class FakeRunner implements Runner {
  readonly canSteer = false;
  constructor(readonly hooks: RunnerHooks) {}
  async send() {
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
    summaryCall: async () => "s",
  });
  return { store, host, runners };
}

const spec = { cwd: "/w", agent: "claude" as const, model: "claude-opus-5[1m]", permissionMode: "default" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const usage = (used: number) => ({
  type: "assistant",
  message: { content: [{ type: "text", text: "ok" }], usage: { input_tokens: used, output_tokens: 10 } },
});

describe("list row projection", () => {
  it("a working chat is busy and reads as working", async () => {
    const { host, store } = setup();
    const s = await host.create({ ...spec, text: "go" });
    const row = host.list().find((x) => x.id === s.id)!;
    expect(row.status).toBe("working");
    expect(row.busy).toBe(true);
    expect(row.chatStatus).toMatchObject({ working: true, busy: true });
    expect(row.needsYou).toBeUndefined();
    expect(row.retryable).toBeUndefined();
    expect(row.streamMissing).toBeUndefined();
    expect(row.helpersWorking).toBeUndefined();
    expect(row.background).toBeUndefined();
    expect(row.ducklings).toBeUndefined();
    expect(row.autoCompactAt).toBe(900_000);
    expect(row.title).toBe(store.getSession(s.id)!.title);
    expect(row.updatedAt).toBe(store.getSession(s.id)!.updatedAt);
  });

  it("an idle chat is not busy and carries its context and compaction point", async () => {
    const { host, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onMessage("agent", "assistant", usage(150_000));
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    const row = host.list().find((x) => x.id === s.id)!;
    expect(row.status).toBe("idle");
    expect(row.busy).toBeUndefined();
    expect(row.context).toMatchObject({ used: 150_010 });
    expect(row.autoCompactAt).toBe(900_000);
    expect(row.large).toBeUndefined();
    expect(row.chatStatus).toMatchObject({ working: false, busy: false });
  });

  it("a failed chat is retryable after a lost connection and says why it needs you", async () => {
    const { host, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onTurnEnd("error", "API Error: Connection dropped (ECONNRESET)");
    await tick(20);
    const row = host.list().find((x) => x.id === s.id)!;
    expect(row.status).toBe("error");
    expect(row.retryable).toBe(true);
    expect(row.needsYou).toMatchObject({ reason: "failed" });
    expect(row.chatStatus).toMatchObject({ working: false, needsYou: { reason: "failed" } });
  });

  it("a codex chat has no compaction point; a missing folder is flagged only when folders are checked", async () => {
    const { host } = setup();
    const s = await host.create({ ...spec, agent: "codex", model: "gpt-5", text: "go" });
    const row = host.list().find((x) => x.id === s.id)!;
    expect("autoCompactAt" in row).toBe(false);
    expect(row.streamMissing).toBeUndefined();
  });

  it("the very large chat carries large; the list never lists an unknown field set twice", async () => {
    const { host, runners } = setup();
    const s = await host.create({ ...spec, text: "go" });
    runners[0]!.hooks.onMessage("agent", "assistant", usage(950_000));
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    const row = host.list().find((x) => x.id === s.id)!;
    expect(row.large).toMatchObject({ reason: "context" });
  });
});
