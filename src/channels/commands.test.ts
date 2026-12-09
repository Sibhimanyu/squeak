import { describe, expect, it, vi } from "vitest";

import {
  SNOOZE_MS,
  commandWord,
  helpText,
  runChatCommand,
  type ChatCommandContext,
} from "./commands.js";

function ctx(
  overrides: Partial<ChatCommandContext> = {},
): ChatCommandContext & Record<string, ReturnType<typeof vi.fn>> {
  return {
    requireSlash: false,
    assistant: false,
    radar: vi.fn(async () => "RADAR"),
    snooze: vi.fn(async () => undefined),
    unmute: vi.fn(async () => undefined),
    usage: vi.fn(async () => "USAGE"),
    hooks: vi.fn(() => "HOOKS"),
    ...overrides,
  } as never;
}

describe("commandWord", () => {
  it("takes the first word, drops the slash and the @bot, lowercases", () => {
    expect(commandWord("  /Radar@squeak_bot now", false)).toBe("radar");
    expect(commandWord("snooze", false)).toBe("snooze");
  });
describe("runChatCommand", () => {
  it("answers radar, status and start with the radar", async () => {
    for (const word of ["radar", "/status", "START"]) {
      expect(await runChatCommand(word, ctx())).toEqual({ reply: "RADAR" });
    }
  });
  it("snoozes everything for one hour for snooze and mute, and unmutes", async () => {
    const c = ctx();
    for (const word of ["snooze", "/mute"])
      expect(await runChatCommand(word, c)).toEqual({ reply: "Snoozed for an hour." });
    expect(c.snooze).toHaveBeenCalledTimes(2);
    expect(c.snooze).toHaveBeenCalledWith(SNOOZE_MS);
    expect(SNOOZE_MS).toBe(3_600_000);
    expect(await runChatCommand("unmute", c)).toEqual({ reply: "Unmuted." });
    expect(c.unmute).toHaveBeenCalledOnce();
  });
  it("answers usage, hooks and help", async () => {
    expect(await runChatCommand("usage", ctx())).toEqual({ reply: "USAGE" });
    expect(await runChatCommand("hooks", ctx())).toEqual({ reply: "HOOKS" });
    expect(await runChatCommand("help", ctx({ assistant: true }))).toEqual({ reply: helpText(true) });
  });
  it("returns null for anything else, and for a bare word where a slash is needed", async () => {
    expect(await runChatCommand("please keep it", ctx())).toBeNull();
    const c = ctx({ requireSlash: true });
    expect(await runChatCommand("radar", c)).toBeNull();
    expect(c.radar).not.toHaveBeenCalled();
  });
});
