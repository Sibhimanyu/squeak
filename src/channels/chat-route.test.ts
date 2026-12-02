import { describe, expect, it } from "vitest";

import type { FleetSession } from "../fleet/types.js";
import { replyMatchesTurn, routeOf, textStamp, turnStamp } from "./chat-route.js";

const base = {
  key: "claude-transcript:t",
  hostSessionId: null,
  origin: "terminal",
  state: "idle",
} as unknown as FleetSession;
const caps = {
  stop: true,
  rename: true,
  close: true,
  model: true,
  archiveWorkspace: true,
  queue: true,
  earlierHost: true,
  earlierNative: true,
  archiveChat: true,
  diff: true,
};

describe("routeOf", () => {
  it("names the owner of each shape", () => {
    expect(routeOf(base).owner).toBe("terminal");
    expect(routeOf({ ...base, origin: "squeak", key: "squeak:native:n" }).owner).toBe("squeak");
    expect(routeOf({ ...base, hostSessionId: "h" }).owner).toBe("host");
    expect(routeOf({ ...base, hostId: "acme" }).owner).toBe("host");
  });

  it("keeps the legacy alias inside: a host-session-only chat is Conductor's", () => {
    expect(routeOf({ ...base, hostSessionId: "h" }).source).toEqual({ id: "conductor", label: "Conductor" });
    expect(routeOf({ ...base, hostSessionId: "h", hostId: "acme" }).source).toEqual({ id: "acme", label: "acme" });
    expect(routeOf({ ...base, origin: "squeak" }).source).toEqual({ id: "squeak", label: "Squeak" });
    expect(routeOf(base).source).toBeNull();
  });

  it("offers a terminal chat no handle and no actions", () => {
    expect(routeOf(base, { canReply: () => true }).handle).toBeNull();
    expect(routeOf(base, { canReply: () => true }).actions(caps, "delta")).toEqual([]);
  });

  it("lists a host chat's actions, and a Squeak chat's", () => {
    const host = routeOf({ ...base, hostSessionId: "h" }, {});
    expect(host.actions(caps, "delta")).toEqual([
      "reply",
      "stop",
      "rename",
      "close",
      "model",
      "archive",
      "queue",
      "photos",
      "earlier",
      "delta",
      "archiveChat",
      "diff",
    ]);
    const native = routeOf({ ...base, origin: "squeak" }, { canReply: () => true });
    expect(native.actions(caps, null)).toEqual(["reply", "earlier", "archiveChat", "diff"]);
  });

  it("names a chat by handle or by its host-session id", () => {
    const route = routeOf({ ...base, hostSessionId: "h", hostId: "acme" });
    expect(route.names("h")).toBe(true);
    expect(route.names("other")).toBe(false);
  });
});

describe("the reply-turn rule", () => {
  const replier = { lastTurnText: () => "Pick one?", lastTurnId: () => "t9" };

  it("writes each surface's stamp its own way", () => {
    expect(turnStamp(replier, "x", "text")).toBe(textStamp("Pick one?"));
    expect(turnStamp(replier, "x", "text-or-id")).toBe(textStamp("Pick one?"));
    expect(turnStamp(replier, "x", "id")).toBe("t9");
    const noText = { lastTurnText: () => null, lastTurnId: () => "t9" };
    expect(turnStamp(noText, "x", "text-or-id")).toBe("id:t9");
    expect(turnStamp(noText, "x", "text")).toBe("none");
    expect(turnStamp({ lastTurnText: () => null }, "x", "text-or-id")).toBe("none");
    expect(turnStamp({ lastTurnText: () => null }, "x", "id")).toBeNull();
  });

  it("allows a reply only while the chat is on the turn that was shown", () => {
    expect(replyMatchesTurn(replier, "x", "t9", "id")).toBe(true);
    expect(replyMatchesTurn(replier, "x", "t8", "id")).toBe(false);
    expect(replyMatchesTurn(replier, "x", null, "id")).toBe(false);
    expect(replyMatchesTurn({ lastTurnText: () => null }, "x", null, "id")).toBe(true);
    expect(replyMatchesTurn(replier, "x", textStamp("Pick one?"), "text")).toBe(true);
    expect(replyMatchesTurn(replier, "x", "stale", "text-or-id")).toBe(false);
  });
});
