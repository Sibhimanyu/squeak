// Pins the whole phone view (`RemoteBridge.phoneView`, `phoneViewParts`) for a rich Mac: every field family, in key
// order, for a phone that names no caps and for one that names them all. The golden files were written from the code
// before the view builder moved out of remote-bridge.ts (04.11); a diff means the view changed. Regenerate only on a
// deliberate shape change: `UPDATE_GOLDEN=1 npx vitest run src/remote/phone-view.test.ts`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import type { FleetSession } from "../fleet/types.js";
import { RemoteBridge, type ChannelStore, type RemoteBridgeDependencies } from "./remote-bridge.js";

const NOW = Date.parse("2026-09-25T03:00:00.000Z");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.SQUEAK_DUCKS_OWN_BRANCH;
});

function chat(overrides: Partial<FleetSession>): FleetSession {
  return {
    key: "claude-transcript:s1",
    source: "claude-transcript",
    agent: "claude",
    origin: "conductor",
    sourceId: "s1",
    agentSessionId: "s1",
    hostSessionId: "s1",
    cwd: "/repo/farm/ws/arm",
    repoName: "farm",
    branch: "arm",
    title: "Farm",
    state: "finished",
    detail: "D1?",
    lastActivityAt: "2026-09-25T02:59:00.000Z",
    transcriptPath: null,
    pid: null,
    alive: false,
    stateSource: "transcript",
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    git: null,
    ...overrides,
  } as FleetSession;
}

function native(key: string, over: Partial<FleetSession>): FleetSession {
  return chat({
    key: `squeak-native:${key}`,
    source: "squeak-native",
    origin: "squeak",
    sourceId: key,
    agentSessionId: null,
    hostSessionId: null,
    projectId: "p1",
    ...over,
  } as Partial<FleetSession>);
}

const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const active: FleetSession[] = [
  chat({}),
  chat({
    key: "claude-transcript:s2",
    sourceId: "s2",
    agentSessionId: "s2",
    hostSessionId: "s2",
    branch: "timer",
    title: "Timer",
    state: "working",
    detail: "Run tests",
    model: "Opus 5.5 · 1M",
    effort: "Medium",
    fast: true,
    modelId: "opus-5-5-1m",
    effortId: "medium",
    contextPercent: 41,
    git: { branch: "timer", dirty: 3, ahead: 1, behind: 0 } as never,
    hostWorkspaceId: "w-timer",
    waitingOn: "model",
    waitingSince: ago(30),
    stateSource: "transcript",
  }),
  chat({
    key: "claude-transcript:s3",
    sourceId: "s3",
    agentSessionId: "s3",
    hostSessionId: "s3",
    branch: "pr",
    title: "PR",
    asks: "Want me to open a PR?",
  }),
  chat({
    key: "claude-transcript:s4",
    sourceId: "s4",
    agentSessionId: "s4",
    hostSessionId: "s4",
    title: "Broken",
    state: "error",
    closed: false,
  }),
  chat({
    key: "claude-transcript:s5",
    sourceId: "s5",
    agentSessionId: "s5",
    hostSessionId: "s5",
    title: "Question",
    state: "awaiting_input",
  }),
  native("n1", {
    title: "Approval",
    state: "awaiting_approval",
    detail: "Bash: npm test",
    nativeRequest: { id: "r1", kind: "tool", summary: "Bash: npm test" },
    duckId: "duck-1",
  } as Partial<FleetSession>),
  native("n2", {
    title: "Helpers",
    state: "working",
    cwd: "/repo/farm",
    branch: "master",
    duckId: "duck-2",
    backgroundOnly: true,
    ducklings: {
      running: 1,
      items: [
        { id: "d1", kind: "agent", title: "lint", status: "running", startedAt: ago(5) },
        { id: "d2", kind: "shell", title: "dev server", status: "unknown", startedAt: ago(9), lastSeenAt: ago(7) },
      ],
    },
  } as Partial<FleetSession>),
];

const quiet: FleetSession[] = [
  chat({
    key: "claude-transcript:r1",
    sourceId: "r1",
    agentSessionId: "r1",
    hostSessionId: "r1",
    title: "Yesterday",
    lastActivityAt: ago(24 * 60),
    closed: true,
    repoName: "orchard",
  }),
  chat({
    key: "claude-transcript:r2",
    sourceId: "r2",
    agentSessionId: "r2",
    hostSessionId: "r2",
    title: "Last week",
    lastActivityAt: ago(6 * 24 * 60),
    closed: false,
    repoName: "orchard",
  }),
  chat({
    key: "claude-transcript:r3",
    sourceId: "r3",
    agentSessionId: "r3",
    hostSessionId: "r3",
    title: "A month back",
    lastActivityAt: ago(25 * 24 * 60),
    repoName: "barn",
  }),
  chat({
    key: "claude-transcript:r4",
    sourceId: "r4",
    agentSessionId: "r4",
    hostSessionId: "r4",
    title: "Archived",
    lastActivityAt: ago(60),
    archivedAt: ago(30),
  } as Partial<FleetSession>),
];

const snapshot = {
  sessions: [...active, ...quiet],
  active,
  attention: [],
  generatedAt: "",
  codexUsage: {
    planType: "pro",
    primary: { usedPercent: 9.04, windowMinutes: 300, resetsAt: "2026-09-25T06:40:00.000Z" },
    secondary: { usedPercent: 31.44, windowMinutes: 10080, resetsAt: "2026-09-30T03:00:00.000Z" },
    hasCredits: false,
    creditBalance: null,
    observedAt: "2026-09-25T02:59:30.000Z",
  },
} as unknown as FleetSnapshot;

const noStore = {
  get: async () => null,
  set: async () => {},
  list: async () => [],
  delete: async () => {},
  watch: () => () => {},
} as unknown as ChannelStore;

const settings = { mode: "steer" };

function deps(configPath: string, extra: Partial<RemoteBridgeDependencies> = {}): RemoteBridgeDependencies {
  return {
    configPath,
    projectId: "squeak-test",
    store: noStore,
    replier: {
      lastTurnText: (id: string) =>
        id === "s1" ? "D1 - Arm it?\n\nA) Arm it now (recommended)\nB) Leave it off" : `Said by ${id}`,
      lastTurnId: (id: string) => `turn-${id}`,
      lastTurnError: (id: string) => (id === "s4" ? "Rate limited. ".repeat(30) : null),
      isCompacting: (id: string) => id === "s2",
      workBetween: () => null,
      transcript: () => ({
        messages: [
          { role: "user", text: "Fix the timer ".repeat(30), at: "2026-09-25T02:30:00.000Z" },
          { role: "assistant", text: "On it", at: "2026-09-25T02:31:00.000Z" },
        ],
      }),
      send: async () => ({ status: "refused", reason: "fixture" }),
    } as never,
    snapshot: () => snapshot,
    activity: (target: FleetSession) =>
      target.state === "working"
        ? {
            total: 9,
            steps: Array.from({ length: 8 }, (_, i) => ({ kind: "note", text: `Step ${i} `.repeat(40), at: null })),
          }
        : null,
    background: (target: FleetSession) =>
      target.state === "working"
        ? [
            {
              id: "t1",
              kind: "subagent",
              label: "lint",
              status: "running",
              background: true,
              startedAt: ago(3),
              summary: "checking",
              agentId: "a1",
              hasSteps: true,
            },
            { id: "t2", kind: "shell", label: "dev", status: "done", endedAt: ago(1) },
          ]
        : [],
    question: (target: FleetSession) =>
      target.state === "awaiting_input"
        ? { toolUseId: "tu1", questions: [{ question: "Which?", header: "Pick", options: [], multiSelect: false }] }
        : null,
    newChat: {
      workspaces: () => [
        { id: "w-arm", repoName: "farm", branch: "arm", lastActivityAt: ago(1), defaultAgent: "claude" },
        { id: "w-timer", repoName: "farm", branch: "timer", lastActivityAt: ago(60), defaultAgent: "codex" },
      ],
      models: () => [{ agent: "claude", id: "opus-5-5-1m", label: "Opus 5.5 · 1M", levels: ["low", "high"] }],
      start: async () => ({ ok: true, sessionId: "new-1" }),
    } as never,
    workspaceActions: { repos: () => [{ id: "repo1", name: "farm" }], archive: async () => ({}) } as never,
    projectIcons: () => ({ farm: "data:image/png;base64,AAAA" }),
    addons: () => ["conductor", "rasanai"],
    hotspot: { state: () => ({ ssid: "Pocket", on: false }), apply: async () => ({ ok: true }) } as never,
    notify: {
      state: () => ({ telegram: { finished: "replyable", blocked: true }, cliq: { finished: "replyable" } }),
      apply: () => ({ ok: true, state: {} }),
    },
    sendDefault: { state: () => settings.mode as never, apply: () => ({ ok: true, state: settings.mode as never }) },
    claudeAccounts: {
      state: () => ({ current: "work", accounts: ["work", "home"] }),
      apply: async () => ({ ok: true }),
    },
    presets: { state: () => ({ agent: "claude" }), apply: () => ({ ok: true, state: {} }) },
    voice: {
      state: () => ({ on: true, natural: { engine: "kokoro" } }),
      calls: () => [{ id: "c1", steps: ["rang"] }],
      apply: () => ({ ok: true, state: {} }),
      test: () => ({ ok: true }),
      changePin: async () => ({ ok: true }),
      pinAction: async () => ({ ok: true }),
      preview: async () => Buffer.from("x"),
    },
    telegramAvatar: { apply: async () => ({ ok: true, message: "ok" }) },
    channelsSetup: {
      state: () => ({ telegram: { set: true } }),
      telegram: async () => ({ ok: true, message: "" }),
      cliq: () => ({ ok: true, message: "" }),
    },
    stats: async () => ({}) as never,
    controls: {
      state: () => ({ volume: 40 }) as never,
      apply: async () => ({ ok: false, reason: "x" }),
    },
    localEndpoint: () => ({ port: 4711, hosts: ["10.0.0.2"], tag: "tag1" }),
    awake: {
      state: () => ({
        until: "2026-09-25T05:00:00.000Z",
        lid: true,
        lidStatus: "on",
        lidProblem: "p",
        safety: "Battery at 38%",
        lowPower: true,
      }),
      lidReady: () => true,
      lidActions: () => ({ displayOff: true, mute: false, lowPower: true, freezeApps: true }),
      openActions: () => ({ displayOff: false }) as never,
      rules: () => ({ lowPowerPercent: 35, endPercent: 8, heat: true }),
      lastEnd: () => ({ reason: "battery", at: ago(60), why: "Battery at 8%" }),
      sleepProblem: () => "Sleep is disabled",
      power: () => ({ percent: 38, onBattery: true, watts: 9, lidClosed: true }),
      heat: () => ({ cpu: 71, fans: [2400] }) as never,
      apply: () => ({ ok: true, state: null }),
    },
    claudeLimits: () => ({
      fiveHour: { utilization: 0.4234, resetsAt: "2026-09-25T05:10:00.000Z" },
      sevenDay: { utilization: 0.18, resetsAt: "2026-09-29T08:00:00.000Z" },
      observedAt: "2026-09-25T00:00:00.000Z",
    }),
    native: {
      detail: (_id: string, summary: { id: string; kind: string; summary: string }) => ({
        id: summary.id,
        kind: summary.kind,
        summary: summary.summary,
        tool: "Bash",
        command: "npm test",
        chatRule: true,
      }),
      projects: () => [
        { id: "p1", name: "farm", rootPath: "/repo/farm", workspaces: [{ id: "w1", name: "arm", branch: "arm" }] },
      ],
      models: () => [{ agent: "claude", id: "opus-5-5-1m", label: "Opus 5.5 · 1M", levels: ["low"] }],
      allowBypass: () => true,
      ponds: async () => [
        {
          id: "p-shop",
          name: "Shop",
          shared: true,
          members: [{ name: "Asha", online: true }],
          pondId: "p-shop",
          projectId: "p1",
          folder: "/repo/farm",
          colour: "teal",
          labels: ["web"],
          streams: [
            { id: "w1", name: "Arm", branch: "arm", pinned: true },
            { id: "w2", name: "Timer", branch: "timer" },
          ],
          archivedStreams: 2,
        },
        {
          id: "p-docs",
          name: "Docs",
          shared: false,
          members: [],
          pondId: "p-docs",
          projectId: "proj-docs",
          hidden: true,
          streams: [],
        },
        { id: "p-theirs", name: "Theirs", shared: true, members: [], kind: "joined", access: "remote" },
      ],
      projectIcons: async () => ({ orchard: "data:image/png;base64,BBBB" }),
      pondOrder: async () => ({ mode: "manual", ids: ["proj-docs", "p1"] }),
      pondDetail: async (id: string) => ({ id, invites: [], waiting: [{ name: "Ravi" }], ripples: [] }),
      currentRequest: async () => null,
      respond: async () => {},
      start: async () => ({ id: "n9" }),
    } as never,
    addonPhone: {
      viewFields: () => ({ films: [{ id: "f1" }] }),
      sessionFields: (s: FleetSession) => (s.key === "claude-transcript:s1" ? { workflow: { step: 2 } } : {}),
      command: () => null,
      image: () => null,
      media: () => null,
    } as never,
    verbose: true,
    now: () => NOW,
    macName: "Test Mac",
    ...extra,
  } as unknown as RemoteBridgeDependencies;
}

const ALL_CAPS = ["generic-sessions", "native", "ponds2", "ducklings", "films", "calls", "z", "split"];

async function viewFor(caps: string[], flagOn: boolean, wanted?: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-view-"));
  dirs.push(dir);
  process.env.SQUEAK_DUCKS_OWN_BRANCH = flagOn ? "on" : "off";
  const bridge = new RemoteBridge(deps(path.join(dir, "remote.json")));
  const priv = bridge as unknown as Record<string, unknown>;
  priv.config = { projectId: "p", channelId: "c".repeat(22), key: "k", devices: [], account: { email: "me@x.io" } };
  priv.phoneCaps = caps;
  priv.presencePond = "p-shop";
  if (wanted) {
    priv.recentWanted = wanted;
    priv.phoneSeenAt = NOW - 1000;
  }
  await (priv.refreshPonds as () => Promise<void>).call(bridge);
  await (priv.refreshNativeIcons as () => Promise<void>).call(bridge);
  await (priv.refreshPondDetail as () => Promise<void>).call(bridge);
  const view = bridge.phoneView();
  const parts = bridge.phoneViewParts();
  const addonKeys = (priv.addonViewKeys as string[]).slice();
  return `${JSON.stringify({ view, parts, addonKeys }, null, 1)}\n`;
}

function golden(name: string, text: string) {
  const file = path.join(import.meta.dirname, "fixtures-view", `${name}.json`);
  if (process.env.UPDATE_GOLDEN || !fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  // Compared as parsed text (key order kept), so prettier may lay the golden file out as it likes.
  expect(JSON.stringify(JSON.parse(text))).toBe(JSON.stringify(JSON.parse(fs.readFileSync(file, "utf8"))));
}

describe("the phone view, as published", () => {
  it("is the same for a phone that names no caps", async () => {
    golden("no-caps", await viewFor([], false));
  });

  it("is the same for a phone that names every cap, flag off", async () => {
    golden("all-caps", await viewFor(ALL_CAPS, false));
  });

  it("is the same for a phone that names every cap, ducks own their branch", async () => {
    golden("all-caps-ducks", await viewFor(ALL_CAPS, true));
  });

  it("is the same when the phone asked for more recent chats", async () => {
    golden("show-more", await viewFor(["generic-sessions"], false, 50));
  });
});
