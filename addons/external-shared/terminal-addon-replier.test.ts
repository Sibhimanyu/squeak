import { describe, expect, it } from "vitest";

import { STEER_UNAVAILABLE_NOTE } from "../../src/fleet/reply-types.js";
import type { FleetSession } from "../../src/fleet/types.js";
import { createTerminalAddonReplier } from "./terminal-addon-replier.js";
import type { TerminalReplier } from "./terminal-reply.js";

const claudeSession = { key: "claude-transcript:t1", agent: "claude", origin: "terminal" } as FleetSession;
const codexSession = { key: "codex-rollout:c1", agent: "codex", origin: "terminal" } as FleetSession;

function replier(sent: string[] = []) {
  const terminal = {
    canReply: () => true,
    lastTurnText: () => "text",
    lastTurnId: () => "turn",
    send: async (session: FleetSession, text: string) => {
      sent.push(`${session.key} ${text}`);
      return { status: "started", via: "terminal" };
    },
  } as unknown as TerminalReplier;
  return createTerminalAddonReplier({
    hostId: "claude-external",
    agent: "claude",
    handsAppPath: null,
    terminal,
    sessions: () => [claudeSession, codexSession],
  })!;
}

describe("createTerminalAddonReplier", () => {
  it("has no replier without Squeak Hands (terminal agents stay watch-only)", () => {
    expect(
      createTerminalAddonReplier({ hostId: "x", agent: "claude", handsAppPath: null, sessions: () => [] }),
    ).toBeNull();
  });

  it("answers only its own agent's hostless sessions, by fleet key", async () => {
    const sent: string[] = [];
    const mine = replier(sent);
    expect(mine.canHandle(claudeSession)).toBe(true);
    expect(mine.canHandle(codexSession)).toBe(false);
    expect(mine.canHandle({ ...claudeSession, hostId: "conductor" } as FleetSession)).toBe(false);
    expect(mine.ownsTarget("claude-transcript:t1")).toBe(false);
    expect((await mine.send("codex-rollout:c1", "go", () => undefined)).status).toBe("refused");
    expect(await mine.send("claude-transcript:t1", "go", () => undefined)).toEqual({
      status: "started",
      via: "terminal",
      delivery: "sent",
    });
    expect(sent).toEqual(["claude-transcript:t1 go"]);
  });

  it("says so when asked to steer", async () => {
    const outcome = await replier().send("claude-transcript:t1", "go", () => undefined, { mode: "steer" });
    expect(outcome).toMatchObject({ delivery: "sent", note: STEER_UNAVAILABLE_NOTE });
  });
});
