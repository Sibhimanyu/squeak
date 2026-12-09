import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

import { afterEach, describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
}));

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return {
    ...actual,
    spawn: spawnMock,
  };
});

import { CodexAppServerAdapter } from "./codex-app-server.js";

function createFakeChild(options?: { deferWriteCallback?: boolean }): {
  child: ChildProcessWithoutNullStreams;
  stdinWrite: ReturnType<typeof vi.fn>;
} {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdinWrite = vi.fn((_payload: string, callback?: (error?: Error | null) => void) => {
    if (!options?.deferWriteCallback) {
      callback?.(null);
    }
    return true;
  });

  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    stdin: { write: stdinWrite },
    kill: vi.fn(),
  }) as unknown as ChildProcessWithoutNullStreams;

  return { child, stdinWrite };
}

afterEach(() => {
  spawnMock.mockReset();
  vi.restoreAllMocks();
});

describe("CodexAppServerAdapter", () => {
  it("sends initialized after initialize succeeds", async () => {
    const { child, stdinWrite } = createFakeChild();
    spawnMock.mockReturnValue(child);

    const adapter = new CodexAppServerAdapter("/tmp/codex");
    const startPromise = adapter.start();

    expect(stdinWrite).toHaveBeenCalledTimes(1);
    const initializePayload = JSON.parse(stdinWrite.mock.calls[0]?.[0] ?? "{}") as {
      id?: string;
      method?: string;
    };

    expect(initializePayload.method).toBe("initialize");
    (child.stdout as PassThrough).write(
      `${JSON.stringify({ jsonrpc: "2.0", id: initializePayload.id, result: {} })}\n`,
    );

    await expect(startPromise).resolves.toBeUndefined();

    expect(stdinWrite).toHaveBeenCalledTimes(2);
    expect(JSON.parse(stdinWrite.mock.calls[1]?.[0] ?? "{}")).toEqual({
      jsonrpc: "2.0",
      method: "initialized",
    });
  });

  it("ignores missing rollout errors when explicitly allowed", async () => {
    const adapter = new CodexAppServerAdapter("/tmp/codex");
    const request = vi
      .fn()
      .mockRejectedValue(
        new Error('thread/resume: {"code":-32600,"message":"no rollout found for thread id thread-1"}'),
      );

    (adapter as unknown as { request: typeof request }).request = request;

    await expect(
      adapter.resumeThread({
        threadId: "thread-1",
        cwd: "/tmp/workspace",
        model: "gpt-5.4",
        allowMissingRollout: true,
      }),
    ).resolves.toBeUndefined();

    expect(request).toHaveBeenCalledWith("thread/resume", {
      threadId: "thread-1",
      cwd: "/tmp/workspace",
      model: "gpt-5.4",
      serviceTier: null,
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      persistExtendedHistory: true,
      personality: null,
    });
  });

  it("omits nullish turn params instead of sending JSON nulls", async () => {
    const adapter = new CodexAppServerAdapter("/tmp/codex");
    const request = vi.fn().mockResolvedValue({ turn: { id: "turn-1" } });

    (adapter as unknown as { request: typeof request }).request = request;

    await expect(
      adapter.startTurn({
        threadId: "thread-1",
        input: "ping",
        cwd: null,
        model: null,
        effort: null,
      }),
    ).resolves.toEqual({ turnId: "turn-1" });

    expect(request).toHaveBeenCalledWith("turn/start", {
      threadId: "thread-1",
      input: [{ type: "text", text: "ping", text_elements: [] }],
      serviceTier: null,
      summary: "none",
      sandboxPolicy: { type: "dangerFullAccess" },
      personality: null,
      collaborationMode: {
        mode: "default",
        settings: {
          model: null,
          reasoning_effort: null,
          developer_instructions: null,
        },
      },
    });
  });
});

describe("CodexAppServerAdapter policy overrides", () => {
  it("sends an explicit approval policy and sandbox on thread start, resume and every turn", async () => {
    const adapter = new CodexAppServerAdapter("/tmp/codex");
    const request = vi.fn().mockResolvedValue({ thread: { id: "t" }, turn: { id: "u" } });
    (adapter as unknown as { request: typeof request }).request = request;

    await adapter.startThread({ cwd: "/w", model: "m", approvalPolicy: "on-request", sandbox: "workspace-write" });
    await adapter.resumeThread({ threadId: "t", approvalPolicy: "untrusted", sandbox: "read-only" });
    await adapter.startTurn({
      threadId: "t",
      input: "x",
      approvalPolicy: "on-request",
      sandboxPolicy: { type: "workspaceWrite" },
    });

    expect(request.mock.calls[0]?.[1]).toMatchObject({ approvalPolicy: "on-request", sandbox: "workspace-write" });
    expect(request.mock.calls[1]?.[1]).toMatchObject({ approvalPolicy: "untrusted", sandbox: "read-only" });
    expect(request.mock.calls[2]?.[1]).toMatchObject({
      approvalPolicy: "on-request",
      sandboxPolicy: { type: "workspaceWrite" },
    });
  });
});

describe("CodexAppServerAdapter.interruptTurn", () => {
  it("sends the turn/interrupt request with thread and turn ids", async () => {
    const adapter = new CodexAppServerAdapter("/tmp/codex");
    const request = vi.fn().mockResolvedValue({});

    (adapter as unknown as { request: typeof request }).request = request;

    await expect(
      adapter.interruptTurn({
        threadId: "thread-1",
        turnId: "turn-7",
      }),
    ).resolves.toBeUndefined();

    expect(request).toHaveBeenCalledWith("turn/interrupt", {
      threadId: "thread-1",
      turnId: "turn-7",
    });
  });
});
