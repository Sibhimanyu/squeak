import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import type { ConductorRegistryAdapter } from "./registry.js";
import type { ConductorSessionRef, SessionMessageRecord } from "../../src/types.js";
import type { ConductorUiSender, UiSendResult } from "./ui.js";
import { ConductorReplier, type ConductorRelaySender, type ReplyAgentAdapter } from "./replier.js";

class FakeAdapter extends EventEmitter implements ReplyAgentAdapter {
  readonly turns: Array<{ threadId: string; input: string; cwd?: string | null; model?: string | null }> = [];
  started = 0;
  failStart: Error | null = null;

  async start(): Promise<void> {
    this.started += 1;
  }
  async stop(): Promise<void> {}
  async resumeThread(): Promise<void> {}
  async startTurn(options: { threadId: string; input: string; cwd?: string | null; model?: string | null }) {
    if (this.failStart) {
      throw this.failStart;
    }
    this.turns.push(options);
    return { turnId: `turn-${this.turns.length}` };
  }

  complete(threadId: string, status: "completed" | "failed", text?: string, error?: string): void {
    if (text) {
      this.emit("notification", {
        method: "item/completed",
        params: { threadId, turnId: "turn-1", item: { type: "agentMessage", text } },
      });
    }
    this.emit("notification", {
      method: "turn/completed",
      params: { threadId, turn: { id: "turn-1", status, error: error ? { message: error } : null } },
    });
  }
}

function session(overrides: Partial<ConductorSessionRef> = {}): ConductorSessionRef {
  return {
    id: "s1",
    workspaceId: "w1",
    status: "idle",
    agentType: "claude",
    model: "opus-5-1m",
    permissionMode: "default",
    title: "Farm",
    claudeSessionId: "thread-1",
    updatedAt: "2026-09-23T00:00:00Z",
    lastUserMessageAt: null,
    ...overrides,
  } as ConductorSessionRef;
}

function fixture(
  current: ConductorSessionRef = session(),
  messages: SessionMessageRecord[] = [],
  ui: ConductorUiSender | null = null,
  relay: ConductorRelaySender | null = null,
) {
  const appended: Array<{ role: string; content: string }> = [];
  const statuses: string[] = [];
  const registry = {
    getSessionById: vi.fn(() => current),
    resolveWorkspacePath: vi.fn(() => "/work/farm"),
    listSessionMessages: vi.fn(() => messages),
    appendSessionMessage: vi.fn((params: { role: string; content: string }) => {
      appended.push({ role: params.role, content: params.content });
      return "id";
    }),
    updateSessionStatus: vi.fn((_id: string, status: string) => statuses.push(status)),
    updateSessionLastUserMessageAt: vi.fn(),
  } as unknown as ConductorRegistryAdapter;
  const claude = new FakeAdapter();
  const codex = new FakeAdapter();
  const replier = new ConductorReplier({
    registry,
    claude,
    codex,
    ui,
    relay,
    confirmTimeoutMs: 0,
    sleep: async () => {},
  });
  return { replier, claude, codex, appended, statuses };
}

describe("ConductorReplier.send", () => {
  it("resumes the agent's own session in the workspace and mirrors the prompt", async () => {
    const { replier, claude, appended, statuses } = fixture();
    const outcome = await replier.send("s1", "  A  ", () => undefined);

    expect(outcome).toEqual({ status: "started", via: "background", fallbackReason: null, delivery: "sent" });
    expect(claude.turns).toEqual([{ threadId: "thread-1", input: "A", cwd: "/work/farm", model: "opus-5-1m" }]);
    expect(appended).toEqual([{ role: "user", content: "A" }]);
    expect(statuses).toEqual(["working"]);
  });

  it("mirrors the answer in Conductor's envelope and puts the chat back to idle", async () => {
    const { replier, claude, appended, statuses } = fixture();
    await replier.send("s1", "A", () => undefined);
    claude.complete("thread-1", "completed", "Armed.");

    const assistant = appended.find((row) => row.role === "assistant");
    expect(JSON.parse(assistant!.content).message.content).toEqual([{ type: "text", text: "Armed." }]);
    expect(statuses).toEqual(["working", "idle"]);
    expect(replier.isReplying("s1")).toBe(false);
  });

  it("reports a failed turn once and marks the chat as errored", async () => {
    const { replier, claude, statuses } = fixture();
    const onFailed = vi.fn();
    await replier.send("s1", "A", onFailed);
    claude.complete("thread-1", "failed", undefined, "claude exited unexpectedly (1, null)");

    expect(onFailed).toHaveBeenCalledWith("claude exited unexpectedly (1, null)");
    expect(statuses).toEqual(["working", "error"]);
  });

  it("refuses a second reply while the first is still running", async () => {
    const { replier, claude } = fixture();
    await replier.send("s1", "A", () => undefined);
    const second = await replier.send("s1", "B", () => undefined);

    expect(second.status).toBe("refused");
    expect(claude.turns).toHaveLength(1);
  });

  it("refuses a chat that Conductor itself is busy with", async () => {
    const { replier, claude } = fixture(session({ status: "working" }));
    const outcome = await replier.send("s1", "A", () => undefined);

    expect(outcome.status).toBe("refused");
    expect(claude.turns).toHaveLength(0);
  });
});

function fakeUi(result: UiSendResult): ConductorUiSender & { requests: unknown[] } {
  const requests: unknown[] = [];
  return {
    requests,
    send: async (request) => {
      requests.push(request);
      return result;
    },
  };
}

describe("ConductorReplier.send through Conductor's window", () => {
  it("types into Conductor and leaves the chat to Conductor, with no mirroring", async () => {
    const ui = fakeUi({ ok: true });
    const { replier, claude, appended, statuses } = fixture(session(), [], ui);

    expect(await replier.send("s1", "A", () => undefined)).toEqual({
      status: "started",
      via: "conductor",
      delivery: "sent",
    });
    expect(ui.requests).toEqual([{ workspaceId: "w1", sessionId: "s1", sessionTitle: "Farm", text: "A" }]);
    expect(claude.turns).toHaveLength(0);
    expect(appended).toEqual([]);
    expect(statuses).toEqual([]);
  });

  it("never types into a working chat's composer, which could steer instead of queue", async () => {
    const ui = fakeUi({ ok: true });
    const { replier } = fixture(session({ status: "working" }), [], ui);
    const outcome = await replier.send("s1", "A", () => undefined, { mode: "queue" });
    expect(outcome).toMatchObject({ status: "refused", reason: expect.stringMatching(/steer it instead of queueing/) });
    expect(ui.requests).toEqual([]);
  });

  it("falls back to the background, with the reason, when nothing was typed", async () => {
    const ui = fakeUi({ ok: false, error: "locked" });
    const { replier, claude } = fixture(session(), [], ui);

    expect(await replier.send("s1", "A", () => undefined)).toEqual({
      status: "started",
      via: "background",
      fallbackReason: "the Mac is locked",
      delivery: "sent",
    });
    expect(claude.turns).toHaveLength(1);
  });

  it("never sends a second time when the window may already have sent it", async () => {
    const ui = fakeUi({ ok: false, error: "unconfirmed" });
    const { replier, claude } = fixture(session(), [], ui);

    const outcome = await replier.send("s1", "A", () => undefined);
    expect(outcome.status).toBe("unconfirmed");
    expect(claude.turns).toHaveLength(0);
  });
});

describe("ConductorReplier.send queue and steer", () => {
  /**
   * `proof`: what Conductor shows after the relay's 2xx. `auto` is what a healthy one does: a working chat
   * lists the message in its queue, a resting one records it as a user message.
   */
  function relayFixture(
    status: ConductorSessionRef["status"],
    ok = true,
    proof: "auto" | "none" | "queue-idle" = "auto",
  ) {
    const sent: Array<{ text: string; mode?: string }> = [];
    const rows: SessionMessageRecord[] = [];
    const relay: ConductorRelaySender = {
      isReady: () => true,
      send: async ({ text, mode }) => {
        sent.push({ text, ...(mode ? { mode } : {}) });
        if (ok && proof === "auto" && status === "idle") {
          rows.push({ role: "user", content: text, sentAt: new Date().toISOString() } as SessionMessageRecord);
        }
        return ok ? { ok: true } : { ok: false, reason: "down" };
      },
      queue: async () => ({
        ok: true,
        items:
          proof === "none" || (proof === "auto" && status === "idle")
            ? []
            : sent.map((message, position) => ({
                id: `q${position}`,
                text: message.text,
                mode: "queue" as const,
                position,
              })),
      }),
    };
    return { ...fixture(session({ status }), rows, null, relay), sent };
  }

  it("never says sent when Conductor accepted a message and nothing shows it", async () => {
    const { replier } = relayFixture("idle", true, "none");
    const outcome = await replier.send("s1", "hi", () => undefined);
    expect(outcome.status).toBe("unconfirmed");
  });

  it("reports queued when the agent is mid-turn and the message was queued", async () => {
    const { replier, sent } = relayFixture("working");
    const outcome = await replier.send("s1", "next", () => undefined, { mode: "queue" });
    expect(outcome).toEqual({ status: "started", via: "conductor", delivery: "queued" });
    expect(sent).toEqual([{ text: "next", mode: "queue" }]);
  });

  it("steers through the relay while the agent works", async () => {
    const { replier, sent } = relayFixture("working");
    const outcome = await replier.send("s1", "change course", () => undefined, { mode: "steer" });
    expect(outcome).toEqual({ status: "started", via: "conductor", delivery: "steered" });
    expect(sent).toEqual([{ text: "change course", mode: "steer" }]);
  });
});
