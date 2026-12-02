// The phone bridge's deps (05.12c): every entry the builder hands RemoteBridge, and the ones that fall back or delegate.
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { remoteBridgeDeps, type RemoteDepsInput } from "./remote-deps.js";

function input(over: Partial<RemoteDepsInput> = {}) {
  const calls: string[] = [];
  const machine = {
    phoneControls: () => ({ state: () => "controls", apply: () => "applied" }),
    phoneHotspot: () => ({ state: () => "hotspot", apply: () => "applied" }),
    phoneAwake: () => ({ state: () => "awake" }),
  };
  const addons = {
    chatModels: () => [{ id: "m" }],
    remotePhone: () => ({ marker: "addon-phone" }),
    projectIcons: () => null,
    workspaceActions: () => null,
    enabledIds: () => ["a"],
    newChat: () => null,
  };
  const monitor = { snapshot: { sessions: [] }, onSnapshot: vi.fn(() => () => undefined) };
  const base = {
    config: {
      supportDir: "/tmp/squeak-remote-deps",
      remoteVerbose: true,
      remoteDatabaseUrl: "https://x.firebaseio.com",
    },
    projectId: "p",
    store: { marker: "store" },
    cloudLocation: null,
    cloud: null,
    localChannel: () => null,
    addons,
    router: { marker: "router" },
    runtime: { monitor, diff: { marker: "diff" } },
    subagents: {},
    claudeLimits: () => null,
    refreshUsage: async () => ({ refreshed: false, throttled: false }),
    usageStats: { view: (range: string, agent: string) => ({ range, agent }) },
    machine,
    telegramAvatar: { apply: (request: unknown) => ({ avatar: request }) },
    channelsSetup: { state: () => "channels", telegram: () => "t", cliq: () => "c" },
    voice: { marker: "voice" },
    notify: { state: () => "notify", apply: () => ({ ok: false, reason: "no" }) },
    sendDefault: { state: () => "steer", apply: () => ({ ok: false, reason: "no" }) },
    claudeAccounts: { state: () => null, apply: async () => ({ ok: false, reason: "no" }) },
    presets: { state: () => "presets", apply: () => ({ ok: false, reason: "no" }) },
    answers: { pending: () => null, answer: async () => ({ status: "refused", reason: "x" }) },
    archiveThread: async () => ({ ok: true }),
    newChatHost: () => null,
    announce: (text: string) => void calls.push(text),
    hostOff: "off",
    ...over,
  };
  return { deps: remoteBridgeDeps(base as unknown as RemoteDepsInput), calls, base };
}

describe("the phone bridge's deps", () => {
  it("hands the bridge every entry it is built from", () => {
    const { deps } = input();
    expect(Object.keys(deps).sort()).toEqual(
      [
        "accountRelay",
        "activity",
        "addonPhone",
        "addons",
        "answerer",
        "archiver",
        "awake",
        "background",
        "channelsSetup",
        "claudeAccounts",
        "claudeLimits",
        "closer",
        "configPath",
        "controls",
        "databaseUrl",
        "diff",
        "hotspot",
        "image",
        "liveActivity",
        "localEndpoint",
        "location",
        "native",
        "newChat",
        "notify",
        "onDevicesChanged",
        "onOwnDeviceAdded",
        "onSnapshot",
        "preferredChannelId",
        "presets",
        "projectIcons",
        "projectId",
        "question",
        "refreshUsage",
        "renamer",
        "replier",
        "sendDefault",
        "snapshot",
        "stats",
        "store",
        "subagentActivity",
        "telegramAvatar",
        "verbose",
        "voice",
        "workspaceActions",
      ].sort(),
    );
    expect(deps.configPath).toBe(path.join("/tmp/squeak-remote-deps", "remote.json"));
    expect(deps.projectId).toBe("p");
    expect(deps.verbose).toBe(true);
    expect(deps.databaseUrl).toBe("https://x.firebaseio.com");
  });

  it("takes the Mac's controls, hotspot and awake session from the machine host, and the rest from its parts", () => {
    const { deps, base } = input();
    expect(deps.controls?.state()).toBe("controls");
    expect(deps.hotspot?.state()).toBe("hotspot");
    expect(deps.awake?.state()).toBe("awake");
    expect(deps.store).toBe(base.store);
    expect(deps.replier).toBe(base.router);
    expect(deps.diff).toBe(base.runtime.diff);
    expect(deps.addonPhone).toEqual({ marker: "addon-phone" });
    expect(deps.addons?.()).toEqual(["a"]);
    expect(deps.stats?.("week" as never, "claude" as never)).toEqual({ range: "week", agent: "claude" });
    expect(deps.notify).toBe(base.notify);
    expect(deps.voice).toBe(base.voice);
  });

  it("answers a host app's feature with the way to turn it on when no add-on offers it", async () => {
    const { deps } = input();
    const off = { ok: false, reason: "off" };
    expect(deps.workspaceActions?.repos()).toEqual([]);
    expect(await deps.workspaceActions?.archive("w")).toEqual(off);
    expect(await deps.workspaceActions?.create("r")).toEqual(off);
    expect(deps.workspaceActions?.prPrompt("w")).toBeNull();
    expect(deps.newChat?.workspaces()).toEqual([]);
    expect(await deps.newChat?.start({} as never)).toEqual(off);
    expect(deps.projectIcons?.()).toEqual({});
  });

  it("reads no session detail for a session without a transcript, and tells the owner of a device added without a code", () => {
    const { deps, calls } = input();
    const session = { agent: "claude", transcriptPath: null } as never;
    expect(deps.activity?.(session)).toBeNull();
    expect(deps.background?.(session)).toEqual([]);
    expect(deps.subagentActivity?.(session, "t", 1, 1)).toBeNull();
    expect(deps.question?.(session)).toBeNull();
    expect(deps.liveActivity?.(session, 1, 1)).toBeNull();
    deps.onOwnDeviceAdded?.({ text: "A new device joined." } as never);
    expect(calls).toEqual(["A new device joined."]);
  });
});
