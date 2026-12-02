// Characterisation for 05.15b: what each surface decides today for every shape of chat, written down BEFORE the
// "who handles this chat" model and the reply-turn rule were shared. It must pass unchanged after. The refusal
// sentences stay in their own surfaces; a second block pins that they are still there verbatim.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import type { AttentionItem, AttentionKind, FleetSession } from "../fleet/types.js";
import { canReplyFromCard, canTakeMessageNow, type FleetReplier } from "./chat-route.js";
import { RemoteBridge } from "../remote/remote-bridge.js";
import { textStamp as cliqStamp } from "./chat-route.js";

function make(overrides: Partial<FleetSession>): FleetSession {
  return {
    key: "x",
    source: "x",
    agent: "claude",
    origin: "terminal",
    sourceId: "x",
    agentSessionId: null,
    hostSessionId: null,
    cwd: null,
    repoName: null,
    branch: null,
    title: null,
    state: "idle",
    detail: null,
    lastActivityAt: "2026-09-20T11:58:00.000Z",
    transcriptPath: null,
    pid: null,
    alive: true,
    stateSource: "host",
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    git: null,
    ...overrides,
  } as FleetSession;
}

const SHAPES: Record<string, FleetSession> = {
  native: make({ key: "squeak:native:n1", origin: "squeak", rules: { label: "Squeak" } as never }),
  nativeWorking: make({ key: "squeak:native:n1", origin: "squeak", state: "working" }),
  hostChat: make({ key: "conductor:h1", origin: "conductor", hostSessionId: "h1", hostId: "conductor" }),
  legacyHostChat: make({ key: "conductor:h1", origin: "conductor", hostSessionId: "h1" }),
  otherHost: make({
    key: "acme:a1",
    origin: "conductor",
    hostSessionId: "a1",
    hostId: "acme",
    rules: { label: "Acme" } as never,
  }),
  otherHostNoSession: make({ key: "acme:a2", origin: "conductor", hostId: "acme" }),
  hostWorking: make({ key: "conductor:h1", origin: "conductor", hostSessionId: "h1", state: "working" }),
  terminal: make({ key: "claude-transcript:t1", origin: "terminal" }),
  terminalWaiting: make({ key: "claude-transcript:t1", origin: "terminal", state: "awaiting_input" }),
  transcriptOnly: make({ key: "claude-transcript:t2", origin: "sdk" }),
  finished: make({ key: "claude-transcript:t3", origin: "terminal", state: "finished" }),
};

const KINDS: AttentionKind[] = ["finished_unreviewed", "asked_question", "blocked_question", "blocked_approval"];
const CAN_REPLY: Array<boolean | undefined> = [undefined, true, false];

function replier(canReply: boolean | undefined): FleetReplier {
  return {
    lastTurnText: () => null,
    send: vi.fn(),
    ...(canReply === undefined ? {} : { canReply: () => canReply }),
  } as never;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function bridge(canReply: boolean | undefined) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-route-"));
  dirs.push(dir);
  const store = {
    get: async () => null,
    set: async () => undefined,
    list: async () => [],
    delete: async () => undefined,
  };
  const b = new RemoteBridge({
    configPath: path.join(dir, "remote.json"),
    projectId: "squeak-test",
    store: store as never,
    replier: {
      lastTurnText: () => null,
      lastTurnId: () => null,
      send: vi.fn(),
      ...(canReply === undefined ? {} : { canReply: () => canReply }),
    } as never,
    snapshot: () => ({ sessions: [], active: [], attention: [] }) as unknown as FleetSnapshot,
    refreshUsage: vi.fn(),
    stats: async () => ({}) as never,
    answerer: null,
    now: () => 0,
    macName: "Test Mac",
  } as never);
  return b as unknown as {
    actionsFor(s: FleetSession): string[];
    handleOf(s: FleetSession): string | null;
    sourceOf(s: FleetSession): { id: string; label: string } | null;
    namesSession(s: FleetSession, id: string): boolean;
    stop(): void;
  };
}

function item(session: FleetSession, kind: AttentionKind): AttentionItem {
  return { session, kind, score: 1, since: "" };
}

function table(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, session] of Object.entries(SHAPES)) {
    const row: Record<string, unknown> = {};
    for (const canReply of CAN_REPLY) {
      const key = `canReply=${canReply}`;
      const b = bridge(canReply);
      row[key] = {
        card: Object.fromEntries(KINDS.map((k) => [k, canReplyFromCard(item(session, k), replier(canReply))])),
        takeNow: canTakeMessageNow(session, replier(canReply)),
        phoneReply: b.actionsFor(session).includes("reply"),
      };
      b.stop();
    }
    const b = bridge(true);
    row.handle = b.handleOf(session);
    row.source = b.sourceOf(session);
    row.namesByHost = b.namesSession(session, "h1");
    row.noReplier = {
      card: canReplyFromCard(item(session, "finished_unreviewed"), null),
      takeNow: canTakeMessageNow(session, null),
    };
    b.stop();
    out[name] = row;
  }
  return out;
}

describe("who handles a chat, and whether each surface lets a reply in (today)", () => {
  it("matches the recorded table", () => {
    expect(table()).toMatchSnapshot();
  });
});

describe("the reply-turn stamp each surface keeps", () => {
  it("Cliq and voice stamp the text, else 'none'", () => {
    expect(cliqStamp(null)).toBe("none");
    expect(cliqStamp("Pick one?")).toMatch(/^[0-9a-f]{16}$/);
    expect(cliqStamp("Pick one?")).toBe(cliqStamp("Pick one?"));
    expect(cliqStamp("a")).not.toBe(cliqStamp("b"));
  });
});

describe("refusal sentences stay verbatim in their own surface", () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  const cases: Array<[string, string]> = [
    ["fleet/fleet-controller.ts", "That chat has moved on since this card, so I sent nothing."],
    ["fleet/fleet-controller.ts", "has moved on since that card, so I sent nothing."],
    ["fleet/fleet-controller.ts", "That session cannot be replied to from here."],
    ["cliq/channel.ts", "has moved on since that card, so I sent nothing. Type *radar* to see where it is."],
    ["voice/voice-channel.ts", "but it has moved on since the call, so I sent nothing."],
    ["remote/remote-bridge.ts", "That chat has moved on since your phone last looked. Check it and reply again."],
    ["remote/remote-bridge.ts", "That chat isn't on your phone any more."],
    ["remote/commands/chat-ops.ts", "That turn already ended."],
    ["remote/commands/chat-ops.ts", "That chat has moved on since your phone last looked. Check it and try again."],
  ];
  for (const [file, sentence] of cases) {
    it(`${file}: ${sentence}`, () => {
      expect(read(file)).toContain(sentence);
    });
  }
});
