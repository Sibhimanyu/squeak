import { afterEach, describe, expect, it } from "vitest";

import { defaultTitleCall } from "./auto-title.js";
import { newestClaude } from "./chat-starter.js";
import { SessionHost } from "./host.js";
import { clearUnavailableModels, isModelRefusal, LIGHT_MODEL } from "./model-catalog.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

afterEach(() => clearUnavailableModels());

const REFUSAL =
  "There's an issue with the selected model (opus-5-5). It may not exist or you may not have access to it. Run --model to pick a different model.";

describe("the fallback map", () => {
  it("recognizes the CLI's refusal and nothing else", () => {
    expect(isModelRefusal(REFUSAL)).toBe(true);
    expect(isModelRefusal("API Error: 404 not_found_error: model: opus-9")).toBe(true);
    expect(isModelRefusal("Not logged in · Please run /login")).toBe(false);
    expect(isModelRefusal("overloaded")).toBe(false);
  });
});

class FakeRunner implements Runner {
  sent: string[] = [];
  closed = false;
  readonly canSteer = false;
  constructor(
    readonly session: SessionRow,
    readonly hooks: RunnerHooks,
  ) {}
  async send(text: string) {
    this.sent.push(text);
    this.hooks.onStatus("working");
  }
  async steer() {
    return false;
  }
  async interrupt() {}
  async setPermissionMode() {}
  async close() {
    this.closed = true;
  }
}

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 10));
};

function rig() {
  const store = new NativeStore(":memory:");
  const runners: FakeRunner[] = [];
  const host = new SessionHost({
    store,
    idleMs: 60_000,
    runnerFactory: (session, hooks) => {
      const r = new FakeRunner(session, hooks);
      runners.push(r);
      return r;
    },
  });
  return { store, host, runners };
}

const spec = { cwd: "/w", agent: "claude" as const, model: "opus-5-5-1m", permissionMode: "default" };

describe("a start whose runner refuses the model", () => {
  it("retries once with the named second and says so in one plain line", async () => {
    const a = rig();
    const s = await a.host.create({ ...spec, text: "hello" });
    await until(() => a.runners[0]!.sent.length === 1);
    a.runners[0]!.hooks.onTurnEnd("error", REFUSAL);
    await until(() => a.runners.length === 2 && a.runners[1]!.sent.length === 1);
    expect(a.runners[1]!.session.model).toBe("sonnet-5-5-1m");
    expect(a.runners[1]!.sent).toEqual(["hello"]);
    expect(a.runners[0]!.closed).toBe(true);
    expect(a.store.getSession(s.id)?.model).toBe("sonnet-5-5-1m");
    const rows = a.store.messagesAfter(s.id);
    const notes = rows.filter((m) => m.kind === "system/note");
    expect(notes.map((m) => (m.payload as { text: string }).text)).toEqual([
      "Opus 5.5 isn't available here; using Sonnet 5.5.",
    ]);
    expect(rows.some((m) => m.kind === "system/error")).toBe(false);
    // the refused model is not offered again as a default this run
    expect(newestClaude().model).toBe("sonnet-5-5-1m");
  });

  it("stops at a second refusal: a plain sentence, no third try", async () => {
    const a = rig();
    const s = await a.host.create({ ...spec, text: "hello" });
    await until(() => a.runners[0]!.sent.length === 1);
    a.runners[0]!.hooks.onTurnEnd("error", REFUSAL);
    await until(() => a.runners.length === 2 && a.runners[1]!.sent.length === 1);
    a.runners[1]!.hooks.onTurnEnd("error", REFUSAL);
    await until(() => a.store.getSession(s.id)?.status === "error");
    expect(a.runners).toHaveLength(2);
    const err = a.store.messagesAfter(s.id).filter((m) => m.kind === "system/error");
    expect(err).toHaveLength(1);
    expect((err[0]!.payload as { text: string }).text).toBe(
      "Sonnet 5.5 isn't available here either. Pick another model and send again.",
    );
  });

  it("also catches a process that exits at spawn with the refusal", async () => {
    const a = rig();
    await a.host.create({ ...spec, text: "hello" });
    await until(() => a.runners[0]!.sent.length === 1);
    a.runners[0]!.hooks.onExit(new Error(REFUSAL));
    await until(() => a.runners.length === 2 && a.runners[1]!.sent.length === 1);
    expect(a.runners[1]!.session.model).toBe("sonnet-5-5-1m");
  });

  it("leaves Codex alone", async () => {
    const a = rig();
    const s = await a.host.create({ ...spec, agent: "codex", model: "gpt-6.1-sol", text: "hello" });
    await until(() => a.runners[0]!.sent.length === 1);
    a.runners[0]!.hooks.onTurnEnd("error", REFUSAL);
    await until(() => a.store.getSession(s.id)?.status === "error");
    expect(a.runners).toHaveLength(1);
    expect(a.store.getSession(s.id)?.model).toBe("gpt-6.1-sol");
  });
});

describe("light steps use the small model", () => {
  const fakeSdk = (queries: string[], refuse: (model: string) => boolean) =>
    ({
      query: ({ options }: { options: { model: string } }) => {
        queries.push(options.model);
        return (async function* () {
          yield refuse(options.model)
            ? { type: "result", subtype: "success", is_error: true, result: REFUSAL }
            : { type: "result", subtype: "success", result: "A title" };
        })();
      },
    }) as never;
  const input = { prompt: "p", system: "s", signal: new AbortController().signal };

  it("falls back once to the named small model when the alias is refused, and stops after that", async () => {
    const queries: string[] = [];
    const call = defaultTitleCall(async () => fakeSdk(queries, (m) => m === "haiku"));
    expect(await call(input)).toBe("A title");
    expect(queries).toEqual(["haiku", LIGHT_MODEL.fallback]);
    const both: string[] = [];
    await expect(defaultTitleCall(async () => fakeSdk(both, () => true))(input)).rejects.toThrow();
    expect(both).toEqual(["haiku", LIGHT_MODEL.fallback]);
  });
});
