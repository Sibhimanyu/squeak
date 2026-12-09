import { describe, expect, it } from "vitest";

import { EXTERNAL_NOT_ENABLED, FleetReplyRouter, replyTargetFor } from "./reply-router.js";
import { STEER_UNAVAILABLE_NOTE, type ReplyOutcome } from "./reply-types.js";
import { NativeReplier } from "./native-reply.js";
import { NativeHostError } from "../native/client.js";
import type { AddonReplier } from "../addons.js";
import type { FleetSession } from "./types.js";

function session(overrides: Partial<FleetSession>): FleetSession {
  return {
    key: "claude-transcript:t1",
    hostSessionId: null,
    origin: "terminal",
    agent: "claude",
    ...overrides,
  } as FleetSession;
}

/** What the external add-ons' terminal replier looks like to the router (its own tests live in addons/external-shared). */
interface TerminalReplier {
  canReply(session: FleetSession): boolean;
  lastTurnText?(session: FleetSession): string | null;
  lastTurnId?(session: FleetSession): string | null;
  send(session: FleetSession, text: string): Promise<ReplyOutcome>;
}

function external(terminal: TerminalReplier, sessions: FleetSession[]): AddonReplier {
  const resolve = (key: string) => sessions.find((s) => s.key === key) ?? null;
  const mine = (s: FleetSession) => !s.hostId && s.agent === "claude" && terminal.canReply(s);
  return {
    hostId: "claude-external",
    canHandle: mine,
    ownsTarget: () => false,
    lastTurnText: (key: string) => {
      const found = resolve(key);
      return found && mine(found) ? (terminal.lastTurnText?.(found) ?? null) : null;
    },
    lastTurnId: (key: string) => {
      const found = resolve(key);
      return found && mine(found) ? (terminal.lastTurnId?.(found) ?? null) : null;
    },
    send: async (key: string, text: string, _onFailed: unknown, options?: { mode?: string }) => {
      const found = resolve(key);
      if (!found || !mine(found)) return { status: "refused", reason: "That session cannot be replied to from here." };
      const outcome = await terminal.send(found, text);
      if (outcome.status !== "started") return outcome;
      return {
        ...outcome,
        delivery: "sent",
        ...(options?.mode === "steer" ? { note: STEER_UNAVAILABLE_NOTE } : {}),
      };
    },
  } as AddonReplier;
}

function harness(sessions: FleetSession[], terminalAnswers = true) {
  const calls: string[] = [];
  const conductor: AddonReplier = {
    hostId: "conductor",
    canHandle: (s) => s.hostId === "conductor",
    ownsTarget: (target) => !target.includes(":"),
    lastTurnText: (id: string) => `conductor text for ${id}`,
    transcript: () => ({ messages: [], complete: true }),
    send: async (id: string, text: string, _onFailed: unknown, options?: { mode?: string }): Promise<ReplyOutcome> => {
      calls.push(`conductor ${id} ${text}${options?.mode ? ` [${options.mode}]` : ""}`);
      return { status: "started", via: "conductor" };
    },
  };
  const terminal = {
    canReply: () => terminalAnswers,
    lastTurnText: (target: FleetSession) => `terminal text for ${target.key}`,
    lastTurnId: (target: FleetSession) => `terminal turn for ${target.key}`,
    send: async (target: FleetSession, text: string): Promise<ReplyOutcome> => {
      calls.push(`terminal ${target.key} ${text}`);
      return { status: "started", via: "terminal" };
    },
  };
  return {
    calls,
    router: new FleetReplyRouter({ hosts: () => [conductor, external(terminal, sessions)], sessions: () => sessions }),
  };
}

describe("FleetReplyRouter with the external add-ons off", () => {
  function off(sessions: FleetSession[]) {
    const { router } = harness(sessions);
    const withFlag = new FleetReplyRouter({
      hosts: () => [
        external(
          {
            canReply: () => true,
            send: async () => ({ status: "started", via: "terminal" }),
          },
          sessions,
        ),
      ],
      sessions: () => sessions,
      externalOn: () => false,
    });
    return { router, withFlag };
  }

  it("refuses a terminal reply with a clear sentence, for a tracked session and for a card sent earlier", async () => {
    const { withFlag } = off([session({})]);
    const refusal = { status: "refused", reason: EXTERNAL_NOT_ENABLED };
    expect(await withFlag.send("claude-transcript:t1", "yes", () => undefined)).toEqual(refusal);
    expect(await withFlag.send("codex-rollout:gone", "yes", () => undefined)).toEqual(refusal);
    expect(withFlag.canReply(session({}))).toBe(false);
  });
});

describe("FleetReplyRouter with an external add-on on", () => {
  it("asks the add-on's replier for a session with no host, and refuses another agent's", async () => {
    const sessions = [session({}), session({ key: "codex-rollout:c1", agent: "codex" })];
    const typed: string[] = [];
    const router = new FleetReplyRouter({
      hosts: () => [
        external(
          {
            canReply: () => true,
            lastTurnText: () => "text",
            send: async (s: FleetSession, t: string) => {
              typed.push(`${s.key} ${t}`);
              return { status: "started", via: "terminal" };
            },
          },
          sessions,
        ),
      ],
      sessions: () => sessions,
      externalOn: () => true,
    });
    expect(router.canReply(sessions[0]!)).toBe(true);
    expect(router.canReply(sessions[1]!)).toBe(false);
    expect((await router.send("claude-transcript:t1", "go", () => undefined)).status).toBe("started");
    expect((await router.send("codex-rollout:c1", "go", () => undefined)).status).toBe("refused");
    expect(typed).toEqual(["claude-transcript:t1 go"]);
  });
});

describe("FleetReplyRouter", () => {
  it("names the newest turn for a terminal agent, so a stale answer can be refused", () => {
    const { router } = harness([session({})]);
    expect(router.lastTurnId("claude-transcript:t1")).toBe("terminal turn for claude-transcript:t1");
    expect(router.lastTurnId("claude-transcript:gone")).toBeNull();
  });

  it("follows a session Conductor has adopted since its card was sent", async () => {
    const { router, calls } = harness([session({ hostSessionId: "c9", hostId: "conductor" })]);
    await router.send("claude-transcript:t1", "yes", () => undefined);
    expect(calls).toEqual(["conductor c9 yes"]);
  });
});

describe("FleetReplyRouter without an enabled host", () => {
  it("refuses a host chat's id with a plain sentence instead of guessing", async () => {
    const router = new FleetReplyRouter({ hosts: () => [], sessions: () => [] });
    expect(await router.send("c1", "x", () => undefined)).toMatchObject({ status: "refused" });
    expect(router.lastTurnText("c1")).toBeNull();
    expect(router.canReply(session({ hostId: "conductor", hostSessionId: "c1" }))).toBe(false);
    expect(await router.queue("c1")).toBeNull();
  });
});

describe("FleetReplyRouter modes", () => {
  it("hands the mode to Conductor's replier", async () => {
    const { router, calls } = harness([]);
    await router.send("c1", "go", () => undefined, { mode: "steer" });
    expect(calls).toEqual(["conductor c1 go [steer]"]);
  });
});

describe("FleetReplyRouter with native chats", () => {
  const native = session({ key: "squeak-native:n1", origin: "squeak", state: "awaiting_approval" });
  function nativeHarness(send: () => Promise<{ queued: boolean }>) {
    const sent: Array<[string, string, string | undefined]> = [];
    const replier = new NativeReplier({
      client: {
        send: async (id: string, text: string, mode?: "queue" | "steer") => {
          sent.push([id, text, mode]);
          return send();
        },
      },
      lastMessage: () => "last words",
    });
    const router = new FleetReplyRouter({
      hosts: () => [],
      native: replier,
      sessions: () => [native],
    });
    return { sent, router };
  }

  it("answers any native chat, even a blocked one, by queueing through the host", async () => {
    const { router, sent } = nativeHarness(async () => ({ queued: true }));
    expect(router.canReply(native)).toBe(true);
    expect(replyTargetFor(native)).toBe("squeak-native:n1");
    expect(router.lastTurnText("squeak-native:n1")).toBe("last words");
    const outcome = await router.send("squeak-native:n1", "go on", () => undefined, { mode: "steer" });
    expect(outcome).toMatchObject({ status: "started", via: "native", delivery: "queued" });
    expect(sent).toEqual([["n1", "go on", "queue"]]);
  });

  it("does not guess when the host did not answer in time", async () => {
    const { router } = nativeHarness(async () => {
      throw new NativeHostError("x", "timeout");
    });
    expect((await router.send("squeak-native:n1", "hi", () => undefined)).status).toBe("unconfirmed");
  });
});
