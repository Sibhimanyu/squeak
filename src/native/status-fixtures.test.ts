/**
 * Writes the Mac client's `chatStatus` fixtures (macos/Tests/SqueakMacCoreTests/Fixtures/native/status-*.json) from the
 * rows this host really projects, so the Swift decoder (ChatStatusDecodeTests) and the daemon cannot drift. Each file is
 * one row, as `/native/sessions` sends it. A run compares the files on disk with what the host builds now and fails on
 * any difference; after a deliberate change regenerate with
 *
 *   UPDATE_FIXTURES=1 npx vitest run src/native/status-fixtures.test.ts
 *
 * Deterministic: the clock is fixed, the id is fixed, nothing random is written.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatStatusWire, classify } from "../shared/chat-status.js";

import { SessionHost } from "./host.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

const DIR = new URL("../../macos/Tests/SqueakMacCoreTests/Fixtures/native/", import.meta.url);
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const ID = "00000000-0000-4000-8000-000000000001";
const spec = { cwd: "/w", agent: "claude" as const, model: "m", permissionMode: "default" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function setup(activity?: () => { busy: boolean; lastAt: number; toolOpen?: boolean }) {
  const store = new NativeStore(":memory:");
  const hooks: RunnerHooks[] = [];
  const host = new SessionHost({
    store,
    idleMs: 60_000,
    runnerFactory: (_s, h): Runner => {
      hooks.push(h);
      return {
        canSteer: false,
        ...(activity ? { activity } : {}),
        send: async () => h.onStatus("working"),
        steer: async () => false,
        interrupt: async () => {},
        setPermissionMode: async () => {},
        close: async () => {},
      };
    },
  });
  return { store, host, hooks };
}

/** The row as the host lists it, with the one random value (the id) pinned. */
function rowOf(host: SessionHost, id: string): SessionRow {
  return { ...host.list().find((x) => x.id === id)!, id: ID };
}

function check(name: string, row: unknown): void {
  const url = new URL(`status-${name}.json`, DIR);
  const text = `${JSON.stringify(row, null, 2)}\n`;
  if (process.env.UPDATE_FIXTURES === "1") writeFileSync(url, text);
  expect(readFileSync(url, "utf8"), `status-${name}.json drifted: rerun with UPDATE_FIXTURES=1`).toBe(text);
}

describe("chatStatus fixtures for the Mac decoder", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  const scenarios: Array<[string, () => Promise<void>]> = [
    [
      "awaiting-plan",
      async () => {
        const { host, hooks } = setup();
        const s = await host.create({ ...spec, text: "go" });
        void hooks[0]!.onRequest("plan", {});
        hooks[0]!.onStatus("awaiting_plan");
        await tick(0);
        const row = rowOf(host, s.id);
        expect(row.chatStatus?.needsYou?.reason).toBe("plan");
        check("awaiting-plan", row);
      },
    ],
    [
      "awaiting-approval",
      async () => {
        const { host, hooks } = setup();
        const s = await host.create({ ...spec, text: "go" });
        void hooks[0]!.onRequest("tool", { name: "Bash" });
        hooks[0]!.onStatus("awaiting_approval");
        await tick(0);
        const row = rowOf(host, s.id);
        expect(row.chatStatus?.needsYou?.reason).toBe("approval");
        check("awaiting-approval", row);
      },
    ],
    [
      "awaiting-answer",
      async () => {
        const { host, hooks } = setup();
        const s = await host.create({ ...spec, text: "go" });
        void hooks[0]!.onRequest("question", {});
        hooks[0]!.onStatus("awaiting_answer");
        await tick(0);
        const row = rowOf(host, s.id);
        expect(row.chatStatus?.needsYou?.reason).toBe("question");
        check("awaiting-answer", row);
      },
    ],
    [
      "working",
      async () => {
        const { host } = setup();
        const s = await host.create({ ...spec, text: "go" });
        await tick(0);
        const row = rowOf(host, s.id);
        expect(row.chatStatus).toEqual({ working: true, busy: true, turnOpen: true, recent: true });
        check("working", row);
      },
    ],
    [
      "failed-seen",
      async () => {
        const { host, hooks, store } = setup();
        const s = await host.create({ ...spec, text: "go" });
        hooks[0]!.onTurnEnd("error", "error_max_turns");
        for (let i = 0; i < 50 && store.getSession(s.id)?.status !== "error"; i++) await tick(5);
        host.dismissError(s.id);
        const row = rowOf(host, s.id);
        expect(row.chatStatus?.needsYou).toBeUndefined();
        check("failed-seen", row);
      },
    ],
    [
      "duckling-only-working",
      async () => {
        const { host, hooks } = setup();
        const s = await host.create({ ...spec, text: "go" });
        const h = hooks[0]!;
        h.onMessage("agent", "assistant", {
          type: "assistant",
          message: {
            id: "m1",
            content: [
              {
                type: "tool_use",
                id: "toolu_1",
                name: "Agent",
                input: { description: "Editor page", prompt: "do it" },
              },
            ],
          },
        });
        h.onMessage("agent", "user", {
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Async agent launched" }] },
          tool_use_result: { status: "async_launched", isAsync: true },
        });
        h.onBackground!(1);
        h.onTurnEnd("idle");
        await tick(20);
        const row = rowOf(host, s.id);
        // The Duck's turn is finished: Ready, not working, with one Duckling running.
        expect(row.chatStatus).toEqual({
          working: false,
          busy: true,
          turnOpen: false,
          ducklingsRunning: 1,
          recent: true,
        });
        check("duckling-only-working", row);
        // Three silent minutes later the Duckling is the one that stalled; the Duck is not.
        vi.setSystemTime(T0 + 200_000);
        const silent = rowOf(host, s.id);
        expect(silent.chatStatus?.needsYou).toBeUndefined();
        expect(silent.chatStatus?.working).toBe(false);
        expect(silent.chatStatus?.stalledDuckling?.taskId).toBe("toolu_1");
        check("duckling-stalled", silent);
      },
    ],
    [
      "failed-unseen",
      async () => {
        const { host, hooks, store } = setup();
        const s = await host.create({ ...spec, text: "go" });
        hooks[0]!.onTurnEnd("error", "error_max_turns");
        for (let i = 0; i < 50 && store.getSession(s.id)?.status !== "error"; i++) await tick(5);
        const row = rowOf(host, s.id);
        expect(row.chatStatus?.needsYou?.reason).toBe("failed");
        check("failed-unseen", row);
      },
    ],
    [
      "stalled",
      async () => {
        // A real working row: the runner's last event of any kind was 4 minutes ago (stalled after 3, `stalledOf`).
        const { host } = setup(() => ({ busy: true, lastAt: T0 - 4 * 60_000 }));
        const s = await host.create({ ...spec, text: "go" });
        await tick(0);
        const row = rowOf(host, s.id);
        expect(row.chatStatus?.needsYou?.reason).toBe("stalled");
        check("stalled", row);
      },
    ],
    [
      "looping",
      async () => {
        // The host feeds no looping input to a native row yet (the fleet's `/state` row does), so the wire is the one rule's
        // answer for a working chat repeating a failing step, on a real working row.
        const { host } = setup();
        const s = await host.create({ ...spec, text: "go" });
        const base = rowOf(host, s.id);
        const c = classify(
          { status: "working", updatedAt: base.updatedAt, looping: { label: "Run npm test", count: 4 } },
          { nowMs: T0 },
        );
        const row = { ...base, chatStatus: chatStatusWire(c) };
        expect(row.chatStatus.needsYou?.reason).toBe("looping");
        check("looping", row);
      },
    ],
    [
      "idle-old",
      async () => {
        const { host, hooks, store } = setup();
        const s = await host.create({ ...spec, text: "go" });
        hooks[0]!.onTurnEnd("idle");
        for (let i = 0; i < 50 && store.getSession(s.id)?.status !== "idle"; i++) await tick(5);
        vi.setSystemTime(T0 + 30 * 60 * 60 * 1000);
        const row = rowOf(host, s.id);
        expect(row.chatStatus).toEqual({ working: false, busy: false, turnOpen: false, recent: false });
        check("idle-old", row);
      },
    ],
  ];

  it("every scenario matches its Swift fixture", async () => {
    for (const [, run] of scenarios) {
      vi.setSystemTime(T0);
      await run();
    }
  });
});
