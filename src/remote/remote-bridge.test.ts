import type { Answerer } from "../fleet/answer-command.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { applyAwakeAction, AwakeSession, readAwakeAction } from "../machine/awake-session.js";
import { LidActions, readSettings as readLidActionSettings } from "../machine/lid-actions.js";
import { awakeRules } from "../machine/power-monitor.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import type { TranscriptMessage } from "../fleet/transcript.js";
import type { PhoneImageResult } from "./phone-image.js";
import type { QueueAction, QueueItem, ReplyOutcome } from "../fleet/reply-types.js";
import type { FleetSession } from "../fleet/types.js";
import type { ChannelDoc } from "../cloud/store.js";
import type { NewChatWorkspace } from "../fleet/new-chat.js";
import type { StartChatOutcome } from "../fleet/chat-starter.js";
import {
  phoneUsage,
  MEDIA_CHUNK_BYTES,
  RemoteBridge,
  START_MIN_GAP_MS,
  type ChannelStore,
  type RemoteChatStarter,
  type QueueCommand,
  type RemoteBridgeDependencies,
  type RemoteDiffReader,
  type RemoteCommand,
  type RemoteAddonPhone,
  type StartCommand,
} from "./remote-bridge.js";
import { open, seal } from "./remote-crypto.js";
import { openTestChannel, requestTestPairing } from "./test-pairing.js";
import { AddonHost } from "../addon-host.js";
import type { AddonHandle } from "../addons.js";
import { historyPageDoc, liveHandle } from "./live-turn.js";
import { flockThreadDoc, reduceFlockEvents, type FlockThreadDoc } from "./flock-thread.js";
import { pondThreadsDoc, type PondThreadsDoc } from "./pond-threads.js";
import { pondRoomDoc, type PondRoomDoc } from "./pond-room.js";
import { historyDeltaDoc } from "./history-delta.js";
import { subagentFeedDoc } from "./subagent-feed.js";
import type { SubagentActivity } from "../fleet/subagent-activity.js";
import { logger } from "../utils/logger.js";

const NOW = Date.parse("2026-09-25T03:00:00.000Z");

class MemoryStore implements ChannelStore {
  readonly docs = new Map<string, ChannelDoc>();
  async get(p: string) {
    return this.docs.get(p) ?? null;
  }
  async set(p: string, doc: ChannelDoc) {
    this.docs.set(p, doc);
  }
  async list(collection: string) {
    return [...this.docs.entries()]
      .filter(([p]) => p.startsWith(`${collection}/`) && !p.slice(collection.length + 1).includes("/"))
      .map(([p, doc]) => ({ id: p.split("/").pop()!, doc }));
  }
  async delete(p: string) {
    this.docs.delete(p);
  }
}

/** A device key signing like CryptoKit: raw r‖s over the box string. */
function device() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x963 = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]).toString("base64");
  const sign = (message: string) =>
    crypto.sign("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
  return { x963, sign };
}

function session(overrides: Partial<FleetSession> = {}): FleetSession {
  return {
    key: "claude-transcript:s1",
    source: "claude-transcript",
    agent: "claude",
    origin: "conductor",
    sourceId: "s1",
    agentSessionId: "s1",
    hostSessionId: "s1",
    cwd: "/w",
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

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const QUEUED_ID = "0f4c8a52-3c1e-4b9e-9a57-6f0e2d1c7b31";

function fixture(
  options: {
    outcome?: ReplyOutcome;
    turn?: string;
    newChat?: RemoteChatStarter;
    /** The chat's queue as the replier reads it; `"none"` = a replier without queue support. */
    queue?: QueueItem[] | null | "none";
    queueOutcome?: { ok: true } | { ok: false; reason: string };
    /** What the replier's Stop answers; `"none"` = a replier that cannot stop. */
    stopOutcome?: { ok: true } | { ok: false; reason: string } | "none";
    answerer?: Answerer | null;
    diff?: RemoteDiffReader | null;
    image?: ((source: string, cwd: string, root?: string) => Promise<PhoneImageResult>) | null;
    hotspot?: RemoteBridgeDependencies["hotspot"];
    claudeAccounts?: RemoteBridgeDependencies["claudeAccounts"];
    addonPhone?: RemoteAddonPhone | null;
    renamer?: RemoteBridgeDependencies["renamer"];
    closer?: RemoteBridgeDependencies["closer"];
    archiver?: RemoteBridgeDependencies["archiver"];
    /** The chat's latest message, as the replier reads it. */
    lastText?: string;
    /** Why the chat's newest turn failed, as the replier reads it. */
    failure?: string | null;
    /** A store that streams, like the Realtime Database. */
    streaming?: boolean;
    /** The replier's paged transcript reader. */
    transcript?: (
      sessionId: string,
      limit: number,
      before?: number | null,
    ) => { messages: TranscriptMessage[]; nextBefore?: string | null };
    /** The session as the snapshot shows it. */
    session?: Partial<FleetSession>;
    /** The replier's reader of the work between two messages. */
    workBetween?: (
      sessionId: string,
      messageId: string,
    ) => { steps: Array<{ kind: "tool" | "thinking"; text: string }>; more: number } | null;
    verbose?: boolean;
    activity?: RemoteBridgeDependencies["activity"];
    sendDefault?: RemoteBridgeDependencies["sendDefault"];
    native?: RemoteBridgeDependencies["native"];
    projectIcons?: RemoteBridgeDependencies["projectIcons"];
    /** The add-ons enabled now; absent: an older Mac that does not say. */
    addons?: string[];
    /** The replier's answer for a session no host owns; absent: a replier without `canReply`. */
    canReply?: (session: FleetSession) => boolean;
    notify?: RemoteBridgeDependencies["notify"];
    workspaceActions?: RemoteBridgeDependencies["workspaceActions"];
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-"));
  dirs.push(dir);
  const store = options.streaming ? new WatchingStore() : new MemoryStore();
  const sends: Array<{ sessionId: string; text: string }> = [];
  let now = NOW;
  const replier = {
    lastTurnText: () => options.lastText ?? "Pick one?\nA) Arm now\nB) Later",
    lastTurnError: vi.fn(() => options.failure ?? null),
    lastTurnId: vi.fn(() => options.turn ?? "turn-1"),
    ...(options.canReply ? { canReply: options.canReply } : {}),
    send: vi.fn(async (sessionId: string, text: string) => {
      sends.push({ sessionId, text });
      return options.outcome ?? ({ status: "started", via: "conductor" } as ReplyOutcome);
    }),
    ...(options.transcript ? { transcript: options.transcript } : {}),
    ...(options.workBetween ? { workBetween: options.workBetween } : {}),
    ...(options.stopOutcome === "none"
      ? {}
      : {
          stopTurn: vi.fn<(sessionId: string) => Promise<{ ok: true } | { ok: false; reason: string }>>(async () =>
            options.stopOutcome === "none" ? { ok: true } : (options.stopOutcome ?? { ok: true }),
          ),
        }),
    ...(options.queue === "none"
      ? {}
      : {
          queue: vi.fn<(sessionId: string) => Promise<QueueItem[] | null>>(async () =>
            options.queue === undefined || options.queue === "none"
              ? [{ id: QUEUED_ID, text: "Then add tests", mode: "queue" as const, position: 0 }]
              : options.queue,
          ),
          queueAction: vi.fn<
            (
              sessionId: string,
              messageId: string,
              action: QueueAction,
            ) => Promise<{ ok: true } | { ok: false; reason: string }>
          >(async () => options.queueOutcome ?? { ok: true }),
        }),
  };
  let snapshot = {
    sessions: [session(options.session)],
    active: [session(options.session)],
    attention: [],
    generatedAt: "",
    codexUsage: null,
  } as FleetSnapshot;
  const listeners = new Set<(s: FleetSnapshot) => void>();
  const emit = (active: FleetSession[], sessions: FleetSession[] = active) => {
    snapshot = { ...snapshot, sessions, active };
    for (const listener of listeners) listener(snapshot);
  };
  const configPath = path.join(dir, "remote.json");
  const bridge = new RemoteBridge({
    configPath,
    projectId: "squeak-test",
    store,
    replier,
    snapshot: () => snapshot,
    newChat: options.newChat ?? null,
    native: options.native ?? null,
    ...(options.projectIcons ? { projectIcons: options.projectIcons } : {}),
    ...(options.verbose === undefined ? {} : { verbose: options.verbose }),
    ...(options.activity ? { activity: options.activity } : {}),
    answerer: options.answerer ?? null,
    sendDefault: options.sendDefault ?? null,
    diff: options.diff ?? null,
    renamer: options.renamer ?? null,
    closer: options.closer ?? null,
    archiver: options.archiver ?? null,
    ...(options.addons ? { addons: () => options.addons! } : {}),
    notify: options.notify ?? null,
    workspaceActions: options.workspaceActions ?? null,
    image: options.image ?? null,
    hotspot: options.hotspot ?? null,
    claudeAccounts: options.claudeAccounts ?? null,
    addonPhone: options.addonPhone ?? null,
    onSnapshot: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    now: () => now,
    macName: "Test Mac",
  });

  const payload = openTestChannel(bridge);
  const channel = `channels/${payload.c}`;
  const phone = device();

  const pair = async () => {
    requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
    await bridge.tick();
    await bridge.approve("iphone-1");
  };

  const command = (overrides: Partial<RemoteCommand> = {}, signer = phone) => {
    const body: RemoteCommand = {
      v: 1,
      sessionId: "s1",
      answersTurn: "turn-1",
      text: "B",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const startCommand = (overrides: Partial<StartCommand> = {}, signer = phone) => {
    const body: StartCommand = {
      v: 1,
      kind: "start",
      workspaceId: "w1",
      agent: "claude",
      text: "Add a timer",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const answerCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "answer",
      sessionId: "s1",
      toolUseId: "toolu_q1",
      answers: [{ question: 0, picked: ["Red"] }],
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const queueCommand = (overrides: Partial<QueueCommand> = {}, signer = phone) => {
    const body: QueueCommand = {
      v: 1,
      kind: "queue",
      sessionId: "s1",
      messageId: QUEUED_ID,
      action: "promote",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const stopCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "stop",
      sessionId: "s1",
      answersTurn: "turn-1",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const renameCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "rename",
      sessionId: "s1",
      title: "Coupon codes at checkout",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const pondCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "pond",
      op: "hide",
      pondId: "proj-shop",
      hidden: true,
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const attachCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "attach",
      sessionId: "s1",
      uploadId: crypto.randomBytes(8).toString("hex"),
      index: 0,
      total: 1,
      data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 9)]).toString("base64"),
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const diffCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "diff",
      sessionId: "s1",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const workCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "work",
      sessionId: "s1",
      messageId: "2",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const imageCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "image",
      sessionId: "s1",
      source: "/w/.context/shot.png",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const historyCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "history",
      key: "claude-transcript:s1",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const hotspotCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "hotspot",
      action: "join",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const claudeAccountCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "claudeAccount",
      use: "home",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const workflowCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "workflow",
      sessionKey: "claude-transcript:d1",
      step: "look",
      revision: "look@1",
      type: "choose",
      value: "wild",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const mediaCommand = (overrides: Record<string, unknown> = {}, signer = phone) => {
    const body = {
      v: 1,
      kind: "media",
      sessionKey: "claude-transcript:d1",
      source: "exports/film.mp4",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...overrides,
    };
    const box = seal(payload.k, body);
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const nativeCommand = (body: Record<string, unknown>, signer = phone) => {
    const box = seal(payload.k, {
      v: 1,
      kind: "native",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: now + 60_000,
      ...body,
    });
    return { box, sig: signer.sign(box), device: "iphone-1" };
  };

  const result = (id: string) => {
    const doc = store.docs.get(`${channel}/results/${id}`);
    return doc ? open<Record<string, unknown>>(payload.k, doc.box) : null;
  };

  return {
    bridge,
    store,
    sends,
    replier,
    payload,
    channel,
    phone,
    pair,
    command,
    startCommand,
    answerCommand,
    queueCommand,
    stopCommand,
    renameCommand,
    pondCommand,
    attachCommand,
    diffCommand,
    workCommand,
    imageCommand,
    historyCommand,
    hotspotCommand,
    claudeAccountCommand,
    workflowCommand,
    mediaCommand,
    nativeCommand,
    dir,
    result,
    configPath,
    emit,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("RemoteBridge channel", () => {
  it("makes a channel with a key and project, and keeps the secret on disk 0600", () => {
    const { payload, configPath } = fixture();
    expect(payload).toMatchObject({ v: 1, p: "squeak-test", n: "Test Mac" });
    expect(payload.c).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(payload.k, "base64")).toHaveLength(32);
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
  });
});

describe("RemoteBridge commands", () => {
  it("sends a signed, current, fresh reply exactly once and reports how it went", async () => {
    const f = fixture();
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command());
    await f.bridge.tick();

    expect(f.sends).toEqual([{ sessionId: "s1", text: "B" }]);
    expect(f.result("c1")).toMatchObject({ status: "sent", via: "conductor" });
    expect(f.store.docs.has(`${f.channel}/commands/c1`)).toBe(false);
  });

  it("passes a signed steer through, defaults to steer, and reports the delivery", async () => {
    const f = fixture({ outcome: { status: "started", via: "conductor", delivery: "steered" } });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command({ mode: "steer" }));
    await f.store.set(`${f.channel}/commands/c2`, f.command());
    await f.bridge.tick();
    expect(f.replier.send.mock.calls.map((call) => (call as unknown[])[3])).toEqual([
      { mode: "steer" },
      { mode: "steer" },
    ]);
    expect(f.result("c1")).toMatchObject({ status: "sent", delivery: "steered" });
  });

  it("does nothing, and says nothing, for a command signed by an unpaired key", async () => {
    const f = fixture();
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command({}, device()));
    await f.bridge.tick();
    expect(f.sends).toEqual([]);
    expect(f.result("c1")).toBeNull();
  });

  it("does nothing for an unsigned command, even one sealed with the right key", async () => {
    const f = fixture();
    await f.pair();
    const { box } = f.command();
    await f.store.set(`${f.channel}/commands/c1`, { box, device: "iphone-1" });
    await f.bridge.tick();
    expect(f.sends).toEqual([]);
  });

  it("stops obeying a device the moment it is revoked", async () => {
    const f = fixture();
    await f.pair();
    f.bridge.revoke("iphone-1");
    await f.store.set(`${f.channel}/commands/c1`, f.command());
    await f.bridge.tick();
    expect(f.sends).toEqual([]);
  });

  it("refuses an expired command, and one claiming to live longer than allowed", async () => {
    const f = fixture();
    await f.pair();
    await f.store.set(`${f.channel}/commands/old`, f.command({ expiresAt: NOW - 1 }));
    await f.store.set(`${f.channel}/commands/far`, f.command({ expiresAt: NOW + 3_600_000 }));
    await f.bridge.tick();
    expect(f.sends).toEqual([]);
    expect(f.result("old")).toMatchObject({ status: "refused" });
    expect(f.result("far")).toMatchObject({ status: "refused" });
  });

  it("refuses a replayed command", async () => {
    const f = fixture();
    await f.pair();
    const signed = f.command();
    await f.store.set(`${f.channel}/commands/c1`, signed);
    await f.bridge.tick();
    await f.store.set(`${f.channel}/commands/c2`, signed);
    await f.bridge.tick();
    expect(f.sends).toHaveLength(1);
    expect(f.result("c2")).toMatchObject({ status: "refused", reason: expect.stringContaining("already") });
  });

  it("refuses a letter meant for a question the chat has moved past", async () => {
    const f = fixture({ turn: "turn-2" });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command({ answersTurn: "turn-1" }));
    await f.bridge.tick();
    expect(f.sends).toEqual([]);
    expect(f.result("c1")).toMatchObject({ status: "refused", reason: expect.stringContaining("moved on") });
  });

  it("passes the replier's own refusal back to the phone", async () => {
    const f = fixture({ outcome: { status: "refused", reason: "That chat is still working in Conductor." } });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command());
    await f.bridge.tick();
    expect(f.result("c1")).toEqual({ id: "c1", status: "refused", reason: "That chat is still working in Conductor." });
  });
});

describe("RemoteBridge command order and the send default", () => {
  it("writes the result before deleting the command", async () => {
    const f = fixture();
    await f.pair();
    const order: string[] = [];
    const set = f.store.set.bind(f.store);
    const del = f.store.delete.bind(f.store);
    f.store.set = async (p: string, d: never) => {
      if (p.includes("/results/")) order.push("result");
      return set(p, d);
    };
    f.store.delete = async (p: string) => {
      if (p.includes("/commands/")) order.push("delete");
      return del(p);
    };
    await f.store.set(`${f.channel}/commands/c1`, f.command());
    await f.bridge.tick();
    expect(order.indexOf("result")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("result")).toBeLessThan(order.indexOf("delete"));
  });

  it("handles a reply before the other commands in the same batch, still checking every one", async () => {
    const f = fixture();
    await f.pair();
    const handled: string[] = [];
    const real = f.bridge.handleCommand.bind(f.bridge);
    f.bridge.handleCommand = (async (config: never, id: string, doc: never) => {
      handled.push(id);
      return real(config, id, doc);
    }) as typeof f.bridge.handleCommand;
    await f.store.set(`${f.channel}/commands/a-stop`, f.stopCommand());
    await f.store.set(`${f.channel}/commands/b-queue`, f.queueCommand());
    await f.store.set(`${f.channel}/commands/c-reply`, f.command());
    await f.store.set(`${f.channel}/commands/d-forged`, f.command({}, device()));
    await f.bridge.tick();
    expect(handled[0]).toBe("c-reply");
    expect(new Set(handled)).toEqual(new Set(["a-stop", "b-queue", "c-reply", "d-forged"]));
    expect(f.result("d-forged")).toBeNull();
    expect(f.result("c-reply")).toMatchObject({ status: "sent" });
  });

  it("changes the default through a signed command, exactly its keys", async () => {
    let mode: "queue" | "steer" = "queue";
    const f = fixture({
      sendDefault: {
        state: () => mode,
        apply: (request) => {
          const next = (request as { mode?: unknown }).mode;
          if (next !== "queue" && next !== "steer") return { ok: false, reason: "no" };
          mode = next;
          return { ok: true, state: mode };
        },
      },
    });
    await f.pair();
    const signed = (fields: Record<string, unknown>) => {
      const box = seal(f.payload.k, {
        v: 1,
        kind: "sendDefault",
        nonce: crypto.randomBytes(16).toString("hex"),
        expiresAt: NOW + 60_000,
        ...fields,
      });
      return { box, sig: f.phone.sign(box), device: "iphone-1" };
    };
    const config = JSON.parse(fs.readFileSync(path.join(path.dirname(f.configPath), "remote.json"), "utf8"));
    expect((await f.bridge.handleCommand(config, "s1", signed({ mode: "steer" }))).result).toEqual({
      id: "s1",
      status: "sent",
    });
    expect(mode).toBe("steer");
    expect((await f.bridge.handleCommand(config, "s2", signed({ mode: "interrupt" }))).result).toMatchObject({
      status: "refused",
    });
    expect((await f.bridge.handleCommand(config, "s3", signed({ mode: "queue", extra: 1 }))).result).toMatchObject({
      status: "refused",
    });
    expect(mode).toBe("steer");
  });
});

describe("RemoteBridge honest delivery", () => {
  it("reports a message the Mac could not prove arrived as unconfirmed, never as sent", async () => {
    const f = fixture({ outcome: { status: "unconfirmed", reason: "I could not see it arrive." } });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command());
    await f.bridge.tick();
    expect(f.result("c1")).toEqual({ id: "c1", status: "unconfirmed", reason: "I could not see it arrive." });
  });

  it("answers a reply that blew up with unconfirmed, so the phone is never left waiting", async () => {
    const f = fixture();
    f.replier.send.mockRejectedValueOnce(new Error("boom"));
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command());
    await f.bridge.tick();
    expect(f.result("c1")).toMatchObject({ status: "unconfirmed" });
    expect(f.store.docs.has(`${f.channel}/commands/c1`)).toBe(false);
  });

  it("tells the phone a reply expired before the Mac saw it", async () => {
    const f = fixture();
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command());
    f.advance(11 * 60_000);
    await f.bridge.tick();
    expect(f.sends).toEqual([]);
    expect(f.result("c1")).toMatchObject({ status: "refused", reason: expect.stringContaining("expired") });
  });

  it("writes the result again when the network drops it once", async () => {
    const f = fixture();
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.command());
    const set = f.store.set.bind(f.store);
    let failed = 0;
    f.store.set = async (path: string, doc: never) => {
      if (path.includes("/results/c1") && failed++ < 1) {
        throw new Error("fetch failed");
      }
      return set(path, doc);
    };
    await f.bridge.tick();
    expect(f.result("c1")).toMatchObject({ status: "sent" });
  });
});

describe("RemoteBridge image", () => {
  const shown = "Here it is.\n\n![Shot](</w/.context/shot.png>)";
  const ok = async (): Promise<PhoneImageResult> => ({ ok: true, image: { mime: "image/jpeg", data: "AAAA" } });

  it("sends an image the chat's own message names, read in the chat's workspace", async () => {
    const image = vi.fn(ok);
    const f = fixture({ image, lastText: shown });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.imageCommand());
    await f.bridge.tick();
    expect(image).toHaveBeenCalledWith("/w/.context/shot.png", "/w", "/w");
    expect(f.result("c1")).toEqual({ id: "c1", status: "sent", image: { mime: "image/jpeg", data: "AAAA" } });
  });

  it("refuses a path the chat never named, without reading anything", async () => {
    const image = vi.fn(ok);
    const f = fixture({ image, lastText: shown });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.imageCommand({ source: "/Users/me/.ssh/id_rsa.png" }));
    await f.bridge.tick();
    expect(f.result("c1")).toMatchObject({ status: "refused", reason: "That image isn't in this chat." });
    expect(image).not.toHaveBeenCalled();
  });
});

describe("RemoteBridge history pages", () => {
  const messages = (count: number): TranscriptMessage[] =>
    Array.from({ length: count }, (_, index) => ({
      id: `m${index}`,
      cursor: String(100 + index),
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      text: `message ${index}`,
      at: null,
      turnId: null,
    }));
  function withHistory(total = 30) {
    const calls: Array<{ limit: number; before: number | null | undefined }> = [];
    const f = fixture({
      streaming: true,
      transcript: (_id, limit, before) => {
        calls.push({ limit, before });
        const all = messages(total).filter((m) => before == null || Number(m.cursor) < before);
        const page = all.slice(-limit);
        return { messages: page, nextBefore: all.length > limit ? page[0]!.cursor! : null };
      },
    });
    const page = (id: string) => {
      const doc = [...f.store.docs.entries()].find(([key]) => key.includes("/live/") && key.endsWith(id));
      return doc ? open<Record<string, unknown>>(f.payload.k, doc[1].box) : null;
    };
    return { f, calls, page };
  }

  it("answers with a sealed live document of up to 12 entries and the cursor to go further back", async () => {
    const { f, page } = withHistory();
    await f.pair();
    await f.store.set(`${f.channel}/commands/h1`, f.historyCommand({ n: 99 }));
    await f.bridge.tick();
    const result = f.result("h1") as { status: string; doc: string };
    expect(result.status).toBe("sent");
    expect(result.doc).toBe(historyPageDoc("claude-transcript:s1", null));
    const first = page(result.doc) as { entries: Array<{ id: string }>; nextBefore: string; complete: boolean };
    expect(first.entries).toHaveLength(12);
    expect(first.entries.at(-1)!.id).toBe("129");
    expect(first.complete).toBe(false);
    expect(first.nextBefore).toBe(first.entries[0]!.id);

    await f.store.set(`${f.channel}/commands/h2`, f.historyCommand({ before: first.nextBefore, n: 12 }));
    await f.bridge.tick();
    const second = page((f.result("h2") as { doc: string }).doc) as { entries: unknown[]; nextBefore: string | null };
    expect(second.entries).toHaveLength(12);
    await f.store.set(`${f.channel}/commands/h3`, f.historyCommand({ before: "106", n: 12 }));
    await f.bridge.tick();
    const last = page((f.result("h3") as { doc: string }).doc) as { complete: boolean; nextBefore: string | null };
    expect(last).toMatchObject({ complete: true, nextBefore: null });
  });

  it("never runs on a bad signature, an expired or replayed command, or a key the phone is not shown", async () => {
    const { f, calls } = withHistory();
    await f.pair();
    const stranger = device();
    await f.store.set(`${f.channel}/commands/b1`, f.historyCommand({}, stranger));
    await f.bridge.tick();
    expect(f.result("b1")).toBeNull();
    await f.store.set(`${f.channel}/commands/b2`, f.historyCommand({ expiresAt: NOW - 1 }));
    await f.bridge.tick();
    expect(f.result("b2")).toMatchObject({ status: "refused" });
    const replay = f.historyCommand({ nonce: "n".repeat(20) });
    await f.store.set(`${f.channel}/commands/b3`, replay);
    await f.bridge.tick();
    expect(f.result("b3")).toMatchObject({ status: "sent" });
    await f.store.set(`${f.channel}/commands/b4`, f.historyCommand({ nonce: "n".repeat(20) }));
    await f.bridge.tick();
    expect(f.result("b4")).toMatchObject({ status: "refused", reason: "That reply was already received." });
    await f.store.set(`${f.channel}/commands/b5`, f.historyCommand({ key: "claude-transcript:elsewhere" }));
    await f.bridge.tick();
    expect(f.result("b5")).toMatchObject({ status: "refused", reason: "That chat isn't on your phone any more." });
    await f.store.set(`${f.channel}/commands/b6`, f.historyCommand({ before: "12abc" }));
    await f.bridge.tick();
    expect(f.result("b6")).toMatchObject({ status: "refused" });
    // The phone view's own lastUser reads (limit 4) are not history pages.
    expect(calls.filter((call) => call.limit === 60)).toHaveLength(1);
  });
});

describe("RemoteBridge history cache (after a cursor)", () => {
  const all: TranscriptMessage[] = Array.from({ length: 30 }, (_, index) => ({
    id: `m${index}`,
    cursor: String(100 + index),
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text: `message ${index}`,
    at: null,
    turnId: null,
  }));
  function withDelta(caps: string[] | null) {
    const f = fixture({
      streaming: true,
      transcript: (_id, limit, before) => {
        const rows = all.filter((m) => before == null || Number(m.cursor) < before);
        const page = rows.slice(-limit);
        return { messages: page, nextBefore: rows.length > limit ? page[0]!.cursor! : null };
      },
    });
    const caught = async () => {
      if (caps) {
        await f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, caps }) });
      }
      await f.pair();
      await f.bridge.tick();
    };
    const page = (id: string) => {
      const doc = [...f.store.docs.entries()].find(([key]) => key.includes("/live/") && key.endsWith(id));
      return doc ? open<Record<string, unknown>>(f.payload.k, doc[1].box) : null;
    };
    return { f, caught, page };
  }

  it("sends only what came after the cursor, oldest first, with no cursor left when it is all", async () => {
    const { f, caught, page } = withDelta(["histdelta"]);
    await caught();
    await f.store.set(`${f.channel}/commands/d1`, f.historyCommand({ after: "125" }));
    await f.bridge.tick();
    const result = f.result("d1") as { status: string; doc: string };
    expect(result.status).toBe("sent");
    expect(result.doc).toBe(historyDeltaDoc("claude-transcript:s1", "125"));
    const doc = page(result.doc) as { entries: Array<{ id: string }>; nextAfter: string | null; reset: boolean };
    expect(doc.entries.map((e) => e.id)).toEqual(["126", "127", "128", "129"]);
    expect(doc).toMatchObject({ nextAfter: null, reset: false });
  });

  it("pages a long delta by nextAfter and covers a message appended in between", async () => {
    const { f, caught, page } = withDelta(["histdelta"]);
    await caught();
    await f.store.set(`${f.channel}/commands/d1`, f.historyCommand({ after: "100", n: 10 }));
    await f.bridge.tick();
    const first = page((f.result("d1") as { doc: string }).doc) as {
      entries: Array<{ id: string }>;
      nextAfter: string;
    };
    expect(first.entries).toHaveLength(10);
    expect(first.nextAfter).toBe("110");
    all.push({ id: "m30", cursor: "130", role: "user", text: "later", at: null, turnId: null });
    await f.store.set(`${f.channel}/commands/d2`, f.historyCommand({ after: first.nextAfter, n: 50 }));
    await f.bridge.tick();
    const rest = page((f.result("d2") as { doc: string }).doc) as { entries: Array<{ id: string }>; nextAfter: null };
    expect(rest.entries[0]!.id).toBe("111");
    expect(rest.entries.at(-1)!.id).toBe("130");
    expect(rest.nextAfter).toBeNull();
    all.pop();
  });
});

describe("RemoteBridge steer and lastUser", () => {
  it("refuses a steer while the chat waits on a question, and sends one otherwise", async () => {
    const waiting = fixture({ session: { state: "awaiting_input" } });
    await waiting.pair();
    await waiting.store.set(
      `${waiting.channel}/commands/c1`,
      waiting.command({ mode: "steer", answersTurn: "turn-1" }),
    );
    await waiting.bridge.tick();
    expect(waiting.result("c1")).toMatchObject({ status: "refused" });
    expect(waiting.sends).toHaveLength(0);
  });
});

describe("RemoteBridge diff", () => {
  const file = { path: "src/a.ts", insertions: 3, deletions: 1, binary: false, untracked: false };
  const summary = { baseRef: "origin/main", files: [file], insertions: 3, deletions: 1, truncated: false };
  const reader = () => ({
    readSummary: vi.fn(async () => summary),
    readFilePatch: vi.fn(async () => "@@ -1 +1 @@\n-a\n+b"),
  });

  it("answers with the chat's file list, read from the Mac's own folder and base branch", async () => {
    const diff = reader();
    const f = fixture({ diff });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.diffCommand());
    await f.bridge.tick();
    expect(diff.readSummary).toHaveBeenCalledWith("/w", null);
    expect(f.result("c1")).toEqual({ id: "c1", status: "sent", diff: summary });
    expect(diff.readFilePatch).not.toHaveBeenCalled();
  });

  it("adds one file's patch when the phone names its index", async () => {
    const diff = reader();
    const f = fixture({ diff });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.diffCommand({ file: 0 }));
    await f.bridge.tick();
    expect(f.result("c1")).toMatchObject({ patch: { index: 0, path: "src/a.ts", text: "@@ -1 +1 @@\n-a\n+b" } });
    await f.store.set(`${f.channel}/commands/c2`, f.diffCommand({ file: 5 }));
    await f.bridge.tick();
    expect(f.result("c2")).toMatchObject({ status: "refused", reason: "That file isn't in the changes any more." });
  });
});

describe("RemoteBridge work between messages", () => {
  const steps = [{ kind: "tool" as const, text: "Read a.ts" }];
  const work = (steps0 = steps) => vi.fn((_s: string, id: string) => (id === "2" ? { steps: steps0, more: 0 } : null));

  it("answers with the steps, for a chat the phone is shown, and advertises the capability", async () => {
    const workBetween = work();
    const f = fixture({ workBetween });
    await f.pair();
    expect(f.bridge.phoneView()).toMatchObject({ workSteps: true });
    await f.store.set(`${f.channel}/commands/w1`, f.workCommand());
    await f.bridge.tick();
    expect(workBetween).toHaveBeenCalledWith("s1", "2");
    expect(f.result("w1")).toEqual({ id: "w1", status: "sent", work: { steps, more: 0 } });
  });

  it("refuses an unknown message, a chat not shown, extra keys, and a replay", async () => {
    const f = fixture({ workBetween: work() });
    await f.pair();
    const ask = async (name: string, overrides: Record<string, unknown>) => {
      await f.store.set(`${f.channel}/commands/${name}`, f.workCommand(overrides));
      await f.bridge.tick();
      return f.result(name);
    };
    expect(await ask("a", { messageId: "99" })).toMatchObject({ status: "refused" });
    expect(await ask("b", { sessionId: "s-elsewhere" })).toMatchObject({
      status: "refused",
      reason: "That chat isn't on your phone any more.",
    });
    expect(await ask("c", { extra: 1 })).toMatchObject({ status: "refused" });
    expect(await ask("d", { messageId: "nope" })).toMatchObject({ status: "refused" });
    const replay = f.workCommand({ nonce: "a".repeat(32) });
    await f.store.set(`${f.channel}/commands/e1`, replay);
    await f.bridge.tick();
    await f.store.set(`${f.channel}/commands/e2`, replay);
    await f.bridge.tick();
    expect(f.result("e1")).toMatchObject({ status: "sent" });
    expect(f.result("e2")).toMatchObject({ status: "refused" });
  });
});

describe("RemoteBridge photos", () => {
  const tmp: string[] = [];
  const folder = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-photo-"));
    tmp.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of tmp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("saves a photo for a chat the phone is shown, in that chat's own folder, and says where", async () => {
    const dir = folder();
    const f = fixture();
    f.emit([session({ cwd: dir })]);
    await f.pair();
    await f.store.set(`${f.channel}/commands/p1`, f.attachCommand());
    await f.bridge.tick();
    const result = f.result("p1") as { status: string; ref?: string };
    expect(result.status).toBe("sent");
    expect(result.ref).toMatch(/^\.context\/attachments\/[0-9a-f]{8}\/image-1\.jpg$/);
    expect(fs.existsSync(path.join(dir, result.ref!))).toBe(true);
  });

  it("refuses a chat that is not shown, a closed one, both targets or neither, and a file that is not a photo", async () => {
    const dir = folder();
    const f = fixture();
    f.emit([session({ cwd: dir }), session({ hostSessionId: "gone", key: "k:gone", cwd: dir, closed: true })]);
    await f.pair();
    const send = async (name: string, overrides: Record<string, unknown>) => {
      await f.store.set(`${f.channel}/commands/${name}`, f.attachCommand(overrides));
      await f.bridge.tick();
      return f.result(name);
    };
    expect(await send("a", { sessionId: "s-elsewhere" })).toMatchObject({ status: "refused" });
    expect(await send("b", { sessionId: "gone" })).toMatchObject({ status: "refused" });
    expect(await send("c", { workspaceId: "w1" })).toMatchObject({ status: "refused" });
    expect(await send("d", { sessionId: undefined })).toMatchObject({ status: "refused" });
    expect(await send("e", { data: Buffer.from("not an image").toString("base64") })).toMatchObject({
      status: "refused",
    });
    expect(fs.existsSync(path.join(dir, ".context"))).toBe(false);
  });
});

describe("RemoteBridge archive", () => {
  const archiveCommand = (f: ReturnType<typeof fixture>, overrides: Record<string, unknown> = {}) =>
    f.renameCommand({ kind: "archive", title: undefined, archived: true, ...overrides });

  it("archives a chat the phone is shown, by its fleet key", async () => {
    const calls: Array<[string, boolean]> = [];
    const f = fixture({ archiver: { archive: async (key, archived) => (calls.push([key, archived]), { ok: true }) } });
    await f.pair();
    await f.store.set(`${f.channel}/commands/a1`, archiveCommand(f));
    await f.bridge.tick();
    expect(f.result("a1")).toEqual({ id: "a1", status: "sent" });
    expect(calls).toEqual([["claude-transcript:s1", true]]);
  });
});

describe("RemoteBridge close", () => {
  const closeCommand = (f: ReturnType<typeof fixture>, overrides: Record<string, unknown> = {}) =>
    f.renameCommand({ kind: "close", title: undefined, ...overrides });

  it("closes a chat the phone is shown", async () => {
    const closed: string[] = [];
    const f = fixture({ closer: { close: (id) => (closed.push(id), "closed") } });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, closeCommand(f));
    await f.bridge.tick();
    expect(f.result("c1")).toEqual({ id: "c1", status: "sent" });
    expect(closed).toEqual(["s1"]);
  });
});

describe("RemoteBridge stop", () => {
  it("stops a working chat when the phone signs it for the turn it saw", async () => {
    const f = fixture();
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.stopCommand());
    await f.bridge.tick();
    expect(f.replier.stopTurn!.mock.calls).toEqual([["s1"]]);
    expect(f.result("c1")).toEqual({ id: "c1", status: "sent" });
    expect(f.sends).toEqual([]);
  });

  it("refuses a Stop for a turn that already ended", async () => {
    const f = fixture({ turn: "turn-2" });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.stopCommand());
    await f.bridge.tick();
    expect(f.result("c1")).toMatchObject({ status: "refused", reason: "That turn already ended." });
    expect(f.replier.stopTurn).not.toHaveBeenCalled();
  });
});

describe("RemoteBridge queued messages", () => {
  it("steers a queued message in, and deletes one, when the phone signs it", async () => {
    const f = fixture();
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.queueCommand());
    await f.bridge.tick();
    await f.store.set(`${f.channel}/commands/c2`, f.queueCommand({ action: "cancel" }));
    await f.bridge.tick();
    expect(f.replier.queueAction!.mock.calls).toEqual([
      ["s1", QUEUED_ID, "promote"],
      ["s1", QUEUED_ID, "cancel"],
    ]);
    expect(f.result("c1")).toEqual({ id: "c1", status: "sent" });
    expect(f.result("c2")).toEqual({ id: "c2", status: "sent" });
    expect(f.sends).toEqual([]);
  });

  it("refuses a message that has already left the queue", async () => {
    const f = fixture({ queue: [] });
    await f.pair();
    await f.store.set(`${f.channel}/commands/c1`, f.queueCommand());
    await f.bridge.tick();
    expect(f.result("c1")).toMatchObject({ status: "refused", reason: "That message already went to the agent." });
    expect(f.replier.queueAction).not.toHaveBeenCalled();
  });

  it("keeps every shared check: signature, expiry, replay", async () => {
    const f = fixture();
    await f.pair();
    const stranger = device();
    await f.store.set(`${f.channel}/commands/c1`, f.queueCommand({}, stranger));
    await f.store.set(`${f.channel}/commands/c2`, f.queueCommand({ expiresAt: NOW - 1 }));
    const once = f.queueCommand();
    await f.store.set(`${f.channel}/commands/c3`, once);
    await f.bridge.tick();
    await f.store.set(`${f.channel}/commands/c4`, once);
    await f.bridge.tick();
    expect(f.result("c1")).toBeNull();
    expect(f.result("c2")).toMatchObject({ status: "refused" });
    expect(f.result("c3")).toMatchObject({ status: "sent" });
    expect(f.result("c4")).toMatchObject({ status: "refused", reason: "That reply was already received." });
    expect(f.replier.queueAction).toHaveBeenCalledTimes(1);
  });
});

function workspace(id: string, overrides: Partial<NewChatWorkspace> = {}): NewChatWorkspace {
  return {
    id,
    repoName: "farm",
    branch: `b-${id}`,
    lastActivityAt: "2026-09-25T02:00:00Z",
    defaultAgent: "codex",
    ...overrides,
  };
}

const CHAT_MODELS = [
  {
    agent: "claude" as const,
    id: "opus-5-5-1m",
    label: "Opus 5.5 · 1M",
    levels: ["low", "medium", "high"],
    favorite: true,
  },
  {
    agent: "codex" as const,
    id: "gpt-6.1-sol",
    label: "GPT 6.1 Sol",
    levels: ["low", "medium", "high"],
    favorite: false,
  },
  { agent: "claude" as const, id: "haiku-4-5", label: "Haiku 4.5", levels: [], favorite: false },
];

function chatStarter(workspaces: NewChatWorkspace[] = [workspace("w1")], outcome?: StartChatOutcome) {
  const starts: Array<{
    workspaceId: string;
    agent: string;
    text: string;
    model?: string;
    thinking?: string;
    split?: unknown;
  }> = [];
  const starter: RemoteChatStarter = {
    workspaces: vi.fn(() => workspaces),
    models: vi.fn(() => CHAT_MODELS),
    start: vi.fn(async (args): Promise<StartChatOutcome> => {
      starts.push(args);
      return outcome ?? ({ ok: true, sessionId: "new-session" } as const);
    }),
  };
  return { starter, starts, workspaces };
}

describe("RemoteBridge starting a chat", () => {
  async function run(f: ReturnType<typeof fixture>, doc: ReturnType<ReturnType<typeof fixture>["startCommand"]>) {
    await f.store.set(`${f.channel}/commands/n1`, doc);
    await f.bridge.tick();
    return f.result("n1");
  }

  it("starts a chat with the model and thinking level the phone chose, when this Mac offers them", async () => {
    const { starter, starts } = chatStarter();
    const f = fixture({ newChat: starter });
    await f.pair();
    expect(await run(f, f.startCommand({ model: "opus-5-5-1m", thinking: "high" }))).toMatchObject({ status: "sent" });
    expect(starts).toEqual([
      { workspaceId: "w1", agent: "claude", text: "Add a timer", model: "opus-5-5-1m", thinking: "high" },
    ]);
  });

  it("refuses a model this Mac does not offer for that agent, a level the model lacks, and a level with no model", async () => {
    const { starter, starts } = chatStarter();
    const f = fixture({ newChat: starter });
    await f.pair();
    const attempt = async (overrides: Partial<StartCommand>, id: string) => {
      await f.store.set(`${f.channel}/commands/${id}`, f.startCommand(overrides));
      await f.bridge.tick();
      f.advance(START_MIN_GAP_MS);
      return f.result(id);
    };
    expect(await attempt({ model: "gpt-6.1-sol" }, "a")).toMatchObject({ status: "refused" });
    expect(await attempt({ model: "nope" }, "b")).toMatchObject({ status: "refused" });
    expect(await attempt({ model: "opus-5-5-1m", thinking: "max" }, "c")).toMatchObject({ status: "refused" });
    expect(await attempt({ model: "haiku-4-5", thinking: "low" }, "d")).toMatchObject({ status: "refused" });
    expect(await attempt({ thinking: "low" }, "e")).toMatchObject({ status: "refused" });
    expect(starts).toEqual([]);
  });

  it("counts a finished chat that asks you something as needing you, and sends the question only then", () => {
    const f = fixture();
    f.emit([session({ asks: "Want me to open a PR?" }), session({ key: "k:2", hostSessionId: "s2" })]);
    const view = f.bridge.phoneView();
    expect(view.duck.blockedCount).toBe(1);
    // The chat is still finished, so the phone can reply to it; `asks` is what marks it as waiting.
    expect(view.sessions[0]).toMatchObject({ state: "finished", asks: "Want me to open a PR?" });
    expect(view.sessions[1]).not.toHaveProperty("asks");
    // A stale `asks` on a chat that moved on is never sent.
    f.emit([session({ state: "working", asks: "Want me to open a PR?" })]);
    expect(f.bridge.phoneView().sessions[0]).not.toHaveProperty("asks");
    expect(f.bridge.phoneView().duck.blockedCount).toBe(0);
  });

  it("answers a pending question through the Mac's answerer, exactly as the phone signed it", async () => {
    const calls: Array<{ id: string; input: unknown }> = [];
    const answerer: Answerer = {
      answer: async (id, input) => {
        calls.push({ id, input });
        return { status: "answered", via: "stopped-and-sent" };
      },
    };
    const f = fixture({ answerer });
    await f.pair();
    expect(await run(f, f.answerCommand())).toMatchObject({ status: "answered", via: "stopped-and-sent" });
    expect(calls).toEqual([
      { id: "s1", input: { toolUseId: "toolu_q1", answers: [{ question: 0, picked: ["Red"] }] } },
    ]);
    expect(f.sends).toEqual([]); // never goes through the reply path
  });

  it("starts a chat in a listed workspace, with the agent and trimmed text the phone signed", async () => {
    const { starter, starts } = chatStarter();
    const f = fixture({ newChat: starter });
    await f.pair();
    expect(await run(f, f.startCommand({ agent: "codex", text: "  Add a timer \n" }))).toEqual({
      id: "n1",
      status: "sent",
      sessionId: "new-session",
    });
    expect(starts).toEqual([{ workspaceId: "w1", agent: "codex", text: "Add a timer" }]);
    expect(f.sends).toEqual([]); // never goes through the reply path
  });

  it("passes the relay's own refusal back", async () => {
    const { starter } = chatStarter([workspace("w1")], { ok: false, reason: "Conductor isn't connected." });
    const f = fixture({ newChat: starter });
    await f.pair();
    expect(await run(f, f.startCommand())).toEqual({
      id: "n1",
      status: "refused",
      reason: "Conductor isn't connected.",
    });
  });

  it("refuses everything when this Mac offers no new chats", async () => {
    const f = fixture();
    await f.pair();
    expect(await run(f, f.startCommand())).toMatchObject({ status: "refused" });
  });

  it("refuses a workspace the Mac does not publish, judged against the registry now", async () => {
    const { starter, starts } = chatStarter([workspace("w1")]);
    const f = fixture({ newChat: starter });
    await f.pair();
    expect(await run(f, f.startCommand({ workspaceId: "archived-one" }))).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("isn't available"),
    });
    expect(starts).toEqual([]);
  });

  it("refuses an empty message, one over 20,000 characters, and an unknown agent", async () => {
    const { starter, starts } = chatStarter();
    const f = fixture({ newChat: starter });
    await f.pair();
    await f.store.set(`${f.channel}/commands/a`, f.startCommand({ text: "   " }));
    await f.store.set(`${f.channel}/commands/b`, f.startCommand({ text: "x".repeat(20_001) }));
    await f.store.set(`${f.channel}/commands/c`, f.startCommand({ agent: "gemini" as never }));
    await f.bridge.tick();
    for (const id of ["a", "b", "c"]) expect(f.result(id)).toMatchObject({ status: "refused" });
    expect(starts).toEqual([]);
  });

  it("allows one start per device every 15 seconds", async () => {
    const { starter, starts } = chatStarter();
    const f = fixture({ newChat: starter });
    await f.pair();
    await f.store.set(`${f.channel}/commands/a`, f.startCommand());
    await f.bridge.tick();
    await f.store.set(`${f.channel}/commands/b`, f.startCommand());
    await f.bridge.tick();
    expect(f.result("a")).toMatchObject({ status: "sent" });
    expect(f.result("b")).toMatchObject({ status: "refused", reason: expect.stringContaining("just started") });
    expect(starts).toHaveLength(1);
    f.advance(START_MIN_GAP_MS);
    await f.store.set(`${f.channel}/commands/c`, f.startCommand());
    await f.bridge.tick();
    expect(f.result("c")).toMatchObject({ status: "sent" });
    expect(starts).toHaveLength(2);
  });

  it("keeps every existing check: signature, expiry, replay, revocation", async () => {
    const { starter, starts } = chatStarter();
    const f = fixture({ newChat: starter });
    await f.pair();
    await f.store.set(`${f.channel}/commands/forged`, f.startCommand({}, device()));
    await f.store.set(`${f.channel}/commands/old`, f.startCommand({ expiresAt: NOW - 1 }));
    await f.store.set(`${f.channel}/commands/far`, f.startCommand({ expiresAt: NOW + 3_600_000 }));
    await f.bridge.tick();
    expect(f.result("forged")).toBeNull();
    expect(f.result("old")).toMatchObject({ status: "refused" });
    expect(f.result("far")).toMatchObject({ status: "refused" });
    const signed = f.startCommand();
    await f.store.set(`${f.channel}/commands/one`, signed);
    await f.bridge.tick();
    f.advance(START_MIN_GAP_MS);
    await f.store.set(`${f.channel}/commands/replay`, signed);
    await f.bridge.tick();
    expect(f.result("replay")).toMatchObject({ status: "refused", reason: expect.stringContaining("already") });
    f.bridge.revoke("iphone-1");
    await f.store.set(`${f.channel}/commands/late`, f.startCommand());
    await f.bridge.tick();
    expect(f.result("late")).toBeNull();
    expect(starts).toHaveLength(1);
  });
});

describe("RemoteBridge snapshot", () => {
  it("publishes an encrypted view with the full message, its choices and the current turn", async () => {
    const f = fixture();
    await f.pair();
    await f.bridge.tick();
    const doc = f.store.docs.get(`${f.channel}/state/snapshot`)!;
    expect(doc.box).not.toContain("Arm now");
    const view = open<{ sessions: Array<Record<string, unknown>> }>(f.payload.k, doc.box);
    expect(view.sessions[0]).toMatchObject({
      conductorSessionId: "s1",
      label: "farm · arm",
      turnId: "turn-1",
      choices: {
        options: [
          { letter: "A", title: "Arm now" },
          { letter: "B", title: "Later" },
        ],
      },
    });
  });

  it("publishes a state change within about 300 ms instead of waiting for the next pass", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      await f.pair();
      f.bridge.start();
      await vi.advanceTimersByTimeAsync(0);
      f.emit([session()]); // first snapshot only sets the baseline
      const readState = () =>
        open<{ sessions: Array<{ state: string }> }>(f.payload.k, f.store.docs.get(`${f.channel}/state/snapshot`)!.box)
          .sessions[0]!.state;
      expect(readState()).toBe("finished");

      f.advance(2_000); // past the minimum gap between publishes
      f.emit([session({ state: "working" })]);
      await vi.advanceTimersByTimeAsync(100);
      expect(readState()).toBe("finished"); // debounced
      await vi.advanceTimersByTimeAsync(250);
      expect(readState()).toBe("working");

      // A newer timestamp alone is not a change worth a write.
      const before = f.store.docs.get(`${f.channel}/state/snapshot`)!.box;
      f.advance(2_000);
      f.emit([session({ state: "working", lastActivityAt: "2026-09-25T03:00:01.000Z" })]);
      await vi.advanceTimersByTimeAsync(500);
      expect(f.store.docs.get(`${f.channel}/state/snapshot`)!.box).toBe(before);
      f.bridge.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a failed change publish after 5 s, then 15 s, and stops once it works", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      await f.pair();
      f.bridge.start();
      await vi.advanceTimersByTimeAsync(0);
      f.emit([session()]);
      f.advance(2_000);
      const sets = vi.spyOn(f.store, "set").mockRejectedValue(new Error("offline"));
      f.emit([session({ state: "working" })]);
      await vi.advanceTimersByTimeAsync(400);
      expect(sets).toHaveBeenCalledTimes(1);
      f.advance(5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sets).toHaveBeenCalledTimes(2);
      f.advance(15_000);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sets).toHaveBeenCalledTimes(3);
      // Out of retries: left to the regular pass.
      f.advance(30_000);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(sets).toHaveBeenCalledTimes(3);
      f.bridge.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes nothing before any phone is paired", async () => {
    const f = fixture();
    await f.bridge.tick();
    expect(f.store.docs.has(`${f.channel}/state/snapshot`)).toBe(false);
  });
});

describe("RemoteBridge pending plan", () => {
  it("sends a plan waiting on approval with its text, so the phone can show the plan card", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-plan-"));
    dirs.push(dir);
    const waiting = session({ state: "awaiting_input" });
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store: new MemoryStore(),
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () =>
        ({ sessions: [waiting], active: [waiting], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      question: () => ({ toolUseId: "toolu_p", questions: [], plan: "## Plan\n1. Do it" }),
      now: () => NOW,
      macName: "Test Mac",
    });
    expect(bridge.phoneView().sessions[0]).toMatchObject({
      question: { toolUseId: "toolu_p", questions: [], plan: "## Plan\n1. Do it" },
    });
  });
});

describe("RemoteBridge phone view activity", () => {
  function viewWith(sessions: FleetSession[], steps: number) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-activity-"));
    dirs.push(dir);
    const snapshot = { sessions, active: sessions, attention: [], generatedAt: "", codexUsage: null } as FleetSnapshot;
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store: new MemoryStore(),
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => snapshot,
      activity: () => ({
        total: steps,
        steps: Array.from({ length: steps }, (_, index) => ({
          kind: index % 2 ? ("tool" as const) : ("thinking" as const),
          text: `step ${index} ${"x".repeat(index === steps - 1 ? 400 : 0)}`.trim(),
          at: "2026-09-25T02:59:00.000Z",
        })),
      }),
      now: () => NOW,
      macName: "Test Mac",
    });
    return bridge.phoneView();
  }

  it("sends a working session's newest steps, clipped, without timestamps", () => {
    const view = viewWith([session({ state: "working" })], 9);
    const activity = view.sessions[0]!.activity!;

    expect(activity.total).toBe(9);
    expect(activity.steps.map((step) => step.text.slice(0, 6))).toEqual([
      "step 3",
      "step 4",
      "step 5",
      "step 6",
      "step 7",
      "step 8",
    ]);
    expect(activity.steps.at(-1)!.text.length).toBe(200);
    expect(activity.steps.at(-1)!.text.endsWith("…")).toBe(true);
    expect(Object.keys(activity.steps[0]!)).toEqual(["kind", "text"]);
  });
});

describe("phoneUsage", () => {
  it("normalises both readings to percent used, with when each was observed", () => {
    const usage = phoneUsage(
      {
        planType: "pro",
        primary: { usedPercent: 9.04, windowMinutes: 300, resetsAt: "2026-09-25T06:40:00.000Z" },
        secondary: null,
        hasCredits: false,
        creditBalance: null,
        observedAt: "2026-09-25T02:59:30.000Z",
      },
      {
        fiveHour: { utilization: 0.4234, resetsAt: "2026-09-25T05:10:00.000Z" },
        sevenDay: null,
        observedAt: "2026-09-25T00:00:00.000Z",
      },
    );
    expect(usage.claude).toEqual({
      fiveHour: { usedPercent: 42.3, resetsAt: "2026-09-25T05:10:00.000Z" },
      sevenDay: null,
      observedAt: "2026-09-25T00:00:00.000Z",
    });
    expect(usage.codex?.fiveHour?.usedPercent).toBe(9);
    expect(usage.codex?.weekly).toBeNull();
  });
});

/** A MemoryStore that streams like the Realtime Database: every write under a watched path wakes its watcher. */
class WatchingStore extends MemoryStore {
  readonly watchers = new Map<string, () => void>();
  stopped: string[] = [];
  watch(p: string, onChange: () => void) {
    this.watchers.set(p, onChange);
    return () => {
      this.watchers.delete(p);
      this.stopped.push(p);
    };
  }
  override async set(p: string, doc: ChannelDoc) {
    await super.set(p, doc);
    for (const [watched, onChange] of this.watchers) if (p === watched || p.startsWith(`${watched}/`)) onChange();
  }
}

describe("RemoteBridge on a streaming store (Realtime Database)", () => {
  const DB = "https://squeak-test-default-rtdb.asia-southeast1.firebasedatabase.app";

  function streaming() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-rtdb-"));
    dirs.push(dir);
    const store = new WatchingStore();
    const sends: string[] = [];
    const replier = {
      lastTurnText: () => "Pick one?",
      lastTurnId: () => "turn-1",
      send: vi.fn(async (_sessionId: string, text: string) => {
        sends.push(text);
        return { status: "started", via: "conductor" } as ReplyOutcome;
      }),
    };
    const snapshot = {
      sessions: [session()],
      active: [session()],
      attention: [],
      generatedAt: "",
      codexUsage: null,
    } as FleetSnapshot;
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      databaseUrl: DB,
      replier,
      snapshot: () => snapshot,
      now: () => Date.now(),
      macName: "Test Mac",
    });
    const payload = openTestChannel(bridge);
    return { bridge, store, sends, payload, channel: `channels/${payload.c}`, phone: device() };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("watches only what phones write: presence and commands", async () => {
    vi.useFakeTimers();
    const { bridge, store, channel } = streaming();
    bridge.start();
    expect([...store.watchers.keys()].sort()).toEqual([`${channel}/commands`, `${channel}/state/presence`]);
    bridge.stop();
    expect(store.watchers.size).toBe(0);
  });

  it("runs a command as soon as it is written, without waiting for a poll", async () => {
    vi.useFakeTimers();
    const { bridge, store, channel, payload, phone, sends } = streaming();
    bridge.start();
    await vi.advanceTimersByTimeAsync(10);
    requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
    await vi.advanceTimersByTimeAsync(100);
    await bridge.approve("iphone-1");

    const body: RemoteCommand = {
      v: 1,
      sessionId: "s1",
      answersTurn: "turn-1",
      text: "B",
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: Date.now() + 60_000,
    };
    const box = seal(payload.k, body);
    await store.set(`${channel}/commands/c1`, { box, sig: phone.sign(box), device: "iphone-1" });
    await vi.advanceTimersByTimeAsync(100);
    expect(sends).toEqual(["B"]);
    expect(store.docs.has(`${channel}/commands/c1`)).toBe(false);
    expect(open(payload.k, store.docs.get(`${channel}/results/c1`)!.box)).toMatchObject({ status: "sent" });
    bridge.stop();
  });

  it("an unsigned command written to the stream still runs nothing", async () => {
    vi.useFakeTimers();
    const { bridge, store, channel, payload, sends } = streaming();
    bridge.start();
    await vi.advanceTimersByTimeAsync(10);
    await store.set(`${channel}/commands/forged`, { box: seal(payload.k, { v: 1, sessionId: "s1", text: "rm -rf" }) });
    await vi.advanceTimersByTimeAsync(100);
    expect(sends).toEqual([]);
    bridge.stop();
  });
});

describe("RemoteBridge verbose view (live turn)", () => {
  function verbose(
    options: {
      verbose?: boolean;
      firestore?: boolean;
      queue?: (sessionId: string) => Promise<QueueItem[] | null>;
      transcript?: (sessionId: string, limit: number) => { messages: TranscriptMessage[] };
    } = {},
  ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-live-"));
    dirs.push(dir);
    const store = options.firestore ? new MemoryStore() : new WatchingStore();
    let now = NOW;
    const working = session({ key: "claude-transcript:s1", state: "working" });
    let active = [working];
    let others: FleetSession[] = [];
    const liveActivity = vi.fn((_session: FleetSession, _limit: number, stepChars: number) => ({
      total: 1,
      steps: [{ kind: "thinking" as const, text: "x".repeat(Math.min(stepChars, 900)), at: null }],
    }));
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: {
        lastTurnText: () => null,
        lastTurnId: () => null,
        send: vi.fn(),
        ...(options.queue ? { queue: options.queue } : {}),
        ...(options.transcript ? { transcript: options.transcript } : {}),
      },
      snapshot: () =>
        ({
          sessions: [...active, ...others],
          active,
          attention: [],
          generatedAt: "",
          codexUsage: null,
        }) as FleetSnapshot,
      liveActivity,
      ...(options.verbose === undefined ? {} : { verbose: options.verbose }),
      now: () => now,
    });
    const payload = openTestChannel(bridge);
    const channel = `channels/${payload.c}`;
    const phone = device();
    const presence = (watching?: string, caps?: string[]) =>
      store.set(`${channel}/state/presence`, {
        box: seal(payload.k, { at: now, ...(watching ? { watching } : {}), ...(caps ? { caps } : {}) }),
      });
    const liveDocs = () => [...store.docs.keys()].filter((key) => key.startsWith(`${channel}/live/`));
    const pair = async () => {
      requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
      await bridge.tick();
      await bridge.approve("iphone-1");
    };
    return {
      bridge,
      store,
      payload,
      presence,
      liveDocs,
      pair,
      liveActivity,
      advance: (ms: number) => (now += ms),
      setActive: (next: FleetSession[]) => (active = next),
      setOthers: (next: FleetSession[]) => (others = next),
    };
  }

  // The publisher's own timer and writes run on microtasks; let them land.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("publishes the watched session's whole turn, sealed, while the phone watches it", async () => {
    const t = verbose();
    await t.pair();
    await t.presence("claude-transcript:s1");
    await t.bridge.tick();
    await settle();
    const [doc] = t.liveDocs();
    expect(doc).toBeDefined();
    const turn = open<{ key: string; steps: Array<{ text: string }> }>(t.payload.k, t.store.docs.get(doc!)!.box);
    expect(turn.key).toBe("claude-transcript:s1");
    expect(turn.steps[0]!.text).toHaveLength(900); // not clipped to the snapshot's 200
    t.bridge.stop();
  });

  it("a recent chat the phone opens gets its history and queue, never steps; an unknown key gets nothing", async () => {
    const transcript = vi.fn((sessionId: string) => ({
      messages: [{ id: "a", role: "user" as const, text: `hello ${sessionId}`, at: null, turnId: "t1" }],
    }));
    const queue = vi.fn(async (): Promise<QueueItem[] | null> => []);
    const t = verbose({ transcript, queue });
    const older = session({
      key: "claude-transcript:old",
      hostSessionId: "old",
      sourceId: "old",
      state: "finished",
      lastActivityAt: "2026-09-24T03:00:00.000Z",
    });
    t.setOthers([older]);
    await t.pair();
    await t.presence("claude-transcript:old");
    await t.bridge.tick();
    await settle();
    const [doc] = t.liveDocs();
    expect(doc).toBeDefined();
    const turn = open<{ key: string; working: boolean; steps: unknown[]; history?: unknown[]; queue?: unknown[] }>(
      t.payload.k,
      t.store.docs.get(doc!)!.box,
    );
    expect(turn).toMatchObject({ key: "claude-transcript:old", working: false, steps: [], queue: [] });
    expect(turn.history).toEqual([{ role: "user", text: "hello old", at: null }]);
    expect(transcript).toHaveBeenCalledWith("old", 40);
    expect(t.liveActivity).not.toHaveBeenCalledWith(older, expect.anything(), expect.anything());

    // A key the phone cannot see (not active, not recent) publishes nothing and clears the old document.
    await t.presence("claude-transcript:nobody");
    await t.bridge.tick();
    await settle();
    expect(t.liveDocs()).toEqual([]);
    t.bridge.stop();
  });

  it("deletes it when the phone stops watching", async () => {
    const t = verbose();
    await t.pair();
    await t.presence("claude-transcript:s1");
    await t.bridge.tick();
    await settle();
    await t.presence();
    await t.bridge.tick();
    await settle();
    expect(t.liveDocs()).toEqual([]);
    t.bridge.stop();
  });

  it("for a phone that reads it apart: history in its own document, the turn with its state, turn and seq", async () => {
    const transcript = vi.fn(() => ({
      messages: [{ id: "a", role: "user" as const, text: "Fix it", at: null, turnId: "t1" }],
    }));
    const t = verbose({ transcript });
    await t.pair();
    await t.presence("claude-transcript:s1", ["z", "split"]);
    await t.bridge.tick();
    await settle();
    const docs = t.liveDocs();
    expect(docs).toHaveLength(2);
    const turnPath = docs.find((d) => !d.endsWith("-h"))!;
    const turn = open<Record<string, unknown>>(t.payload.k, t.store.docs.get(turnPath)!.box);
    expect(turn).toMatchObject({ split: true, state: "working", key: "claude-transcript:s1" });
    expect(turn).not.toHaveProperty("history");
    expect(typeof turn.seq).toBe("number");
    const history = open<Record<string, unknown>>(t.payload.k, t.store.docs.get(`${turnPath}-h`)!.box);
    expect(history).toMatchObject({ key: "claude-transcript:s1", history: [{ role: "user", text: "Fix it" }] });

    // A new step rewrites the turn, not the unchanged history.
    const sets = vi.spyOn(t.store, "set");
    t.liveActivity.mockReturnValueOnce({ total: 2, steps: [{ kind: "thinking", text: "more", at: null }] });
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    expect(sets.mock.calls.map(([p]) => p.endsWith("-h"))).not.toContain(true);
    expect(sets.mock.calls.some(([p]) => p === turnPath)).toBe(true);

    // Leaving deletes both.
    await t.presence(undefined, ["z", "split"]);
    await t.bridge.tick();
    await settle();
    expect(t.liveDocs()).toEqual([]);
    t.bridge.stop();
  });
});

describe("RemoteBridge awake session from the phone", () => {
  async function awake(options: { offered?: boolean } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-awake-"));
    dirs.push(dir);
    const store = new MemoryStore();
    const session = new AwakeSession({ path: null, hold: () => undefined, now: () => NOW });
    const apply = vi.fn((request: unknown) => {
      const action = readAwakeAction(request);
      return action ? applyAwakeAction(session, action) : { ok: false as const, reason: "Not a request." };
    });
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      ...(options.offered === false ? {} : { awake: { state: () => session.state, apply } }),
      now: () => NOW,
    });
    const payload = openTestChannel(bridge);
    const phone = device();
    requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
    await bridge.tick();
    await bridge.approve("iphone-1");
    const config = JSON.parse(fs.readFileSync(path.join(dir, "remote.json"), "utf8"));
    const command = (fields: Record<string, unknown>, signer = phone) => {
      const box = seal(payload.k, {
        v: 1,
        kind: "awake",
        ...fields,
        nonce: crypto.randomBytes(16).toString("hex"),
        expiresAt: NOW + 60_000,
      });
      return { box, sig: signer.sign(box), device: "iphone-1" };
    };
    return { bridge, config, command, apply, session };
  }

  it("starts a timed session, adds time, ends it, and the phone view follows", async () => {
    const t = await awake();
    expect(t.bridge.phoneView()).toMatchObject({ keepAwake: false });
    expect(t.bridge.phoneView()).not.toHaveProperty("awakeUntil");
    const started = await t.bridge.handleCommand(t.config, "a1", t.command({ on: true, minutes: 60 }));
    expect(started.result).toMatchObject({ status: "sent" });
    expect(t.bridge.phoneView()).toMatchObject({
      keepAwake: true,
      awakeUntil: new Date(NOW + 60 * 60_000).toISOString(),
    });
    await t.bridge.handleCommand(t.config, "a2", t.command({ on: true, extend: 30 }));
    expect(t.bridge.phoneView().awakeUntil).toBe(new Date(NOW + 90 * 60_000).toISOString());
    await t.bridge.handleCommand(t.config, "a3", t.command({ on: false }));
    expect(t.bridge.phoneView()).toMatchObject({ keepAwake: false });
    t.session.stop();
    t.bridge.stop();
  });

  it("passes lid through, and shows the lid session and whether it can start", async () => {
    const t = await awake();
    expect(t.bridge.phoneView()).not.toHaveProperty("awakeLidReady");
    await t.bridge.handleCommand(t.config, "a0", t.command({ on: true, minutes: 60, lid: true }));
    expect(t.apply).toHaveBeenLastCalledWith({ on: true, minutes: 60, extend: undefined, lid: true });
    t.session.stop();
    t.bridge.stop();
  });
});

describe("RemoteBridge detailed usage for the phone", () => {
  async function statsT(offered = true) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-stats-"));
    dirs.push(dir);
    const store = new MemoryStore();
    const stats = vi.fn(async (range: string) => ({ range, totals: { tokens: 42 } }) as never);
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      ...(offered ? { stats } : {}),
      now: () => NOW,
    });
    const payload = openTestChannel(bridge);
    const phone = device();
    requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
    await bridge.tick();
    await bridge.approve("iphone-1");
    const config = JSON.parse(fs.readFileSync(path.join(dir, "remote.json"), "utf8"));
    const command = (range: unknown, agent?: unknown) => {
      const box = seal(payload.k, {
        v: 1,
        kind: "stats",
        range,
        ...(agent === undefined ? {} : { agent }),
        nonce: crypto.randomBytes(16).toString("hex"),
        expiresAt: NOW + 60_000,
      });
      return { box, sig: phone.sign(box), device: "iphone-1" };
    };
    return { bridge, config, command, stats };
  }

  it("answers one range in the result, and only says in the view that it can", async () => {
    const t = await statsT();
    expect(t.bridge.phoneView()).toMatchObject({ usageStats: true });
    const verdict = await t.bridge.handleCommand(t.config, "s1", t.command("30d"));
    expect(verdict.result).toEqual({ id: "s1", status: "sent", stats: { range: "30d", totals: { tokens: 42 } } });
    // An older phone names no agent: both together.
    expect(t.stats).toHaveBeenLastCalledWith("30d", undefined);
    expect(JSON.stringify(t.bridge.phoneView())).not.toContain('"tokens":42');
    // An agent, when named, must be one there is.
    const named = await t.bridge.handleCommand(t.config, "a1", t.command("7d", "codex"));
    expect(named.result).toMatchObject({ status: "sent" });
    expect(t.stats).toHaveBeenLastCalledWith("7d", "codex");
    expect((await t.bridge.handleCommand(t.config, "a2", t.command("7d", "gemini"))).result).toMatchObject({
      status: "refused",
    });
    for (const [i, bad] of ["1y", 30, null, { range: "7d" }].entries()) {
      const refused = await t.bridge.handleCommand(t.config, `b${i}`, t.command(bad));
      expect(refused.result).toMatchObject({ status: "refused" });
    }
    expect(t.stats).toHaveBeenCalledTimes(2);
    t.bridge.stop();
  });
});

describe("RemoteBridge live controls from the phone", () => {
  async function controlsT(options: { offered?: boolean } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-controls-"));
    dirs.push(dir);
    const store = new MemoryStore();
    const state = {
      volume: 40,
      muted: false,
      brightness: 57,
      screenAwake: false,
      fans: { mode: "auto" as const, choice: "auto" as const, available: true, rpm: [2300, 2500] },
    };
    const apply = vi.fn(async () => ({ ok: true as const, state }));
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      ...(options.offered === false ? {} : { controls: { state: () => state, apply } }),
      now: () => NOW,
    });
    const payload = openTestChannel(bridge);
    const phone = device();
    requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
    await bridge.tick();
    await bridge.approve("iphone-1");
    const config = JSON.parse(fs.readFileSync(path.join(dir, "remote.json"), "utf8"));
    const command = (change: unknown, signer = phone) => {
      const box = seal(payload.k, {
        v: 1,
        kind: "controls",
        change,
        nonce: crypto.randomBytes(16).toString("hex"),
        expiresAt: NOW + 60_000,
      });
      return { box, sig: signer.sign(box), device: "iphone-1" };
    };
    return { bridge, config, command, apply, state };
  }

  it("shows the controls and applies one signed change", async () => {
    const t = await controlsT();
    expect(t.bridge.phoneView().macControls).toEqual(t.state);
    const verdict = await t.bridge.handleCommand(t.config, "c1", t.command({ fans: "60" }));
    expect(verdict.result).toEqual({ id: "c1", status: "sent" });
    expect(t.apply).toHaveBeenCalledWith({ fans: "60" });
    await t.bridge.handleCommand(t.config, "p1", t.command({ power: "high" }));
    expect(t.apply).toHaveBeenLastCalledWith({ power: "high" });
    await t.bridge.handleCommand(t.config, "c2", t.command({ volume: 25 }));
    expect(t.apply).toHaveBeenLastCalledWith({ volume: 25 });
    t.bridge.stop();
  });
});

describe("RemoteBridge lid actions from the phone", () => {
  async function lidT(options: { offered?: boolean } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-lid-"));
    dirs.push(dir);
    const store = new MemoryStore();
    const lid = new LidActions({
      settingsPath: path.join(dir, "awake-settings.json"),
      journalPath: path.join(dir, "lid-actions.json"),
      setLowPowerWanted: () => undefined,
      lidSessionOn: () => false,
    });
    // What the daemon's applyAwake does with a lid-actions request.
    const apply = vi.fn((request: unknown) => {
      const { settings, mode } = request as { action?: string; settings?: object; mode?: string };
      if (mode === "open") lid.updateOpenSettings(settings as object);
      else lid.updateSettings(readLidActionSettings({ ...lid.settings, ...settings }));
      return { ok: true as const, state: null };
    });
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      ...(options.offered === false
        ? { awake: { state: () => null, apply } }
        : {
            awake: {
              state: () => null,
              apply,
              lidActions: () => lid.settings,
              openActions: () => lid.openSettings,
              rules: () => awakeRules({ lowPowerPercent: 35, endPercent: 8 }),
              lastEnd: () => ({ reason: "battery" as const, at: "2026-10-23T01:00:00.000Z", why: "Battery at 8%" }),
              sleepProblem: () => "Sleep is disabled.",
            },
          }),
      now: () => NOW,
    });
    const payload = openTestChannel(bridge);
    const phone = device();
    requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
    await bridge.tick();
    await bridge.approve("iphone-1");
    const config = JSON.parse(fs.readFileSync(path.join(dir, "remote.json"), "utf8"));
    const command = (fields: Record<string, unknown>, extra: Record<string, unknown> = {}, signer = phone) => {
      const box = seal(payload.k, {
        v: 1,
        kind: "lidActions",
        settings: fields,
        nonce: crypto.randomBytes(16).toString("hex"),
        expiresAt: NOW + 60_000,
        ...extra,
      });
      return { box, sig: signer.sign(box), device: "iphone-1" };
    };
    return { bridge, config, command, apply, lid, dir };
  }

  it("applies the settings through the awake entry and shows the new ones", async () => {
    const t = await lidT();
    expect(t.bridge.phoneView().awakeLidActions).toEqual({
      displayOff: true,
      mute: true,
      lowPower: true,
      freezeApps: false,
    });
    const verdict = await t.bridge.handleCommand(t.config, "l1", t.command({ mute: false, freezeApps: true }));
    expect(verdict.result).toEqual({ id: "l1", status: "sent" });
    expect(t.apply).toHaveBeenCalledWith({
      action: "lid-actions",
      mode: "closed",
      settings: { mute: false, freezeApps: true },
    });
    expect(t.lid.settings).toEqual({ displayOff: true, mute: false, lowPower: true, freezeApps: true });
    expect(t.bridge.phoneView().awakeLidActions).toEqual(t.lid.settings);
    expect(JSON.parse(fs.readFileSync(path.join(t.dir, "awake-settings.json"), "utf8"))).toMatchObject({
      mute: false,
      freezeApps: true,
    });
    t.bridge.stop();
  });
});

describe("RemoteBridge usage refresh from the phone", () => {
  async function usage(options: { refresh?: boolean } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-usage-"));
    dirs.push(dir);
    const store = new MemoryStore();
    const refreshUsage = vi.fn(async () => ({ refreshed: true, throttled: false }));
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      ...(options.refresh === false ? {} : { refreshUsage }),
      now: () => NOW,
    });
    const payload = openTestChannel(bridge);
    const phone = device();
    requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
    await bridge.tick();
    await bridge.approve("iphone-1");
    const config = JSON.parse(fs.readFileSync(path.join(dir, "remote.json"), "utf8"));
    const command = (nonce = crypto.randomBytes(16).toString("hex"), signer = phone) => {
      const box = seal(payload.k, { v: 1, kind: "usage", nonce, expiresAt: NOW + 60_000 });
      return { box, sig: signer.sign(box), device: "iphone-1" };
    };
    return { bridge, config, command, refreshUsage, phone };
  }

  it("a signed request takes a reading and says whether it was fresh", async () => {
    const t = await usage();
    const verdict = await t.bridge.handleCommand(t.config, "u1", t.command());
    expect(t.refreshUsage).toHaveBeenCalledTimes(1);
    expect(verdict.result).toMatchObject({ status: "sent", refreshed: true, throttled: false });
    t.bridge.stop();
  });

  it("an unsigned or replayed request takes nothing", async () => {
    const t = await usage();
    const forged = await t.bridge.handleCommand(t.config, "u1", t.command(undefined, device()));
    expect(forged.write).toBe(false);
    const nonce = crypto.randomBytes(16).toString("hex");
    await t.bridge.handleCommand(t.config, "u2", t.command(nonce));
    const again = await t.bridge.handleCommand(t.config, "u3", t.command(nonce));
    expect(again.result).toMatchObject({ status: "refused" });
    expect(t.refreshUsage).toHaveBeenCalledTimes(1);
    t.bridge.stop();
  });
});

describe("RemoteBridge recent chats", () => {
  function recent(
    sessions: FleetSession[],
    active: FleetSession[],
    extra: Partial<ConstructorParameters<typeof RemoteBridge>[0]> = {},
  ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-recent-"));
    dirs.push(dir);
    return new RemoteBridge({
      ...extra,
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store: new MemoryStore(),
      replier: {
        lastTurnText: (id) => `Last words of ${id}. ${"x".repeat(3_000)}`,
        lastTurnId: (id) => `turn-${id}`,
        send: vi.fn(),
      },
      snapshot: () => ({ sessions, active, attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      now: () => NOW,
    });
  }
  const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
  const chat = (id: string, minutesAgo: number, overrides: Partial<FleetSession> = {}) =>
    session({ key: `k:${id}`, hostSessionId: id, state: "idle", lastActivityAt: at(minutesAgo), ...overrides });

  it("lists inactive Conductor chats newest first, each with its turn so a reply is accepted", () => {
    const working = chat("w", 1, { state: "working" });
    const bridge = recent([working, chat("old", 120), chat("new", 30)], [working]);
    const view = bridge.phoneView();
    expect(view.sessions.map((s) => s.key)).toEqual(["k:w"]);
    expect(view.recent.map((s) => s.key)).toEqual(["k:new", "k:old"]);
    expect(view.recent[0]).toMatchObject({ conductorSessionId: "new", turnId: "turn-new" });
  });

  it("leaves out closed or archived chats, other agents' sessions, and anything older than a week", () => {
    const bridge = recent(
      [
        chat("closed", 10, { retired: true }),
        chat("terminal", 10, { hostSessionId: null, key: "claude-transcript:t" }),
        chat("stale", 8 * 24 * 60),
        chat("ok", 10),
      ],
      [],
    );
    expect(bridge.phoneView().recent.map((s) => s.key)).toEqual(["k:ok"]);
  });

  it("lists a chat closed in Conductor flagged, keeps every open one, and refuses to act on a closed one", () => {
    const bridge = recent(
      [
        chat("open", 10, { closed: false, workspaceRetired: false, retired: false }),
        chat("closed", 20, { closed: true, workspaceRetired: false, retired: true }),
        chat("archived", 30, { closed: true, workspaceRetired: true, retired: true }),
        // Open but quiet for two weeks: still listed, since the phone can filter to what is open.
        chat("quiet", 14 * 24 * 60, { closed: false, workspaceRetired: false, retired: false }),
        chat("old-closed", 14 * 24 * 60, { closed: true, workspaceRetired: false, retired: true }),
      ],
      [],
    );
    const view = bridge.phoneView();
    expect(view.recent.map((s) => [s.key, (s as { open?: boolean }).open])).toEqual([
      ["k:open", true],
      ["k:closed", false],
      ["k:quiet", true],
    ]);
    expect((bridge as unknown as { phoneShows(id: string): boolean }).phoneShows("open")).toBe(true);
    expect((bridge as unknown as { phoneShows(id: string): boolean }).phoneShows("closed")).toBe(false);
  });
});

describe("RemoteBridge recent chats, Show more", () => {
  const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
  const chat = (id: string, minutesAgo: number) =>
    session({ key: `k:${id}`, hostSessionId: id, state: "idle", lastActivityAt: at(minutesAgo) });

  async function more(sessions: FleetSession[], wanted?: number) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-more-"));
    dirs.push(dir);
    const store = new MemoryStore();
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => "x".repeat(3_000), lastTurnId: () => "t", send: vi.fn() },
      snapshot: () => ({ sessions, active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      now: () => NOW,
    });
    const payload = openTestChannel(bridge);
    await store.set(`channels/${payload.c}/state/presence`, {
      box: seal(payload.k, { at: NOW, ...(wanted === undefined ? {} : { recent: wanted }) }),
    });
    await bridge.tick();
    const view = bridge.phoneView();
    bridge.stop();
    return view;
  }

  const many = Array.from({ length: 60 }, (_, i) => chat(`c${i}`, (i + 1) * 60 * 10)); // every 10h, back 25 days

  it("sends a week's ten by default and says there are more", async () => {
    const view = await more(many);
    expect(view.recent).toHaveLength(10);
    expect(view.recentMore).toBe(true);
  });

  it("sends what the phone asks for, back a month, with short previews past the first ten", async () => {
    const view = await more(many, 30);
    expect(view.recent).toHaveLength(30);
    expect(view.recent[9]!.message!.length).toBeGreaterThan(1_000);
    expect(view.recent[10]!.message!.length).toBeLessThanOrEqual(301);
    expect(view.recentMore).toBe(true);
  });
});

describe("RemoteBridge alive answer", () => {
  async function alive() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-alive-"));
    dirs.push(dir);
    const store = new MemoryStore();
    let now = NOW;
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      now: () => now,
    });
    const payload = openTestChannel(bridge);
    const channel = `channels/${payload.c}`;
    return {
      bridge,
      ping: (at: number) => store.set(`${channel}/state/presence`, { box: seal(payload.k, { at }) }),
      answer: async () => {
        const doc = await store.get(`${channel}/state/alive`);
        return doc ? open<{ at: number }>(payload.k, doc.box).at : null;
      },
      advance: (ms: number) => (now += ms),
      now: () => now,
    };
  }

  it("answers a phone's presence with a sealed stamp of the Mac's own time", async () => {
    const t = await alive();
    await t.ping(t.now());
    await t.bridge.tick();
    expect(await t.answer()).toBe(NOW);
    t.bridge.stop();
  });

  it("answers each new ping, but not the same ping twice nor faster than every ten seconds", async () => {
    const t = await alive();
    await t.ping(t.now());
    await t.bridge.tick();
    t.advance(20_000);
    await t.bridge.tick(); // same ping again: no new answer
    expect(await t.answer()).toBe(NOW);
    await t.ping(t.now());
    await t.bridge.tick();
    expect(await t.answer()).toBe(NOW + 20_000);
    t.advance(3_000);
    await t.ping(t.now());
    await t.bridge.tick();
    expect(await t.answer()).toBe(NOW + 20_000);
    t.bridge.stop();
  });
});

describe("RemoteBridge channel upkeep", () => {
  const presence = (f: ReturnType<typeof fixture>, at: number) =>
    f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at }) });

  it("counts a phone whose clock runs behind as open, timed by when its new ping arrived", async () => {
    const f = fixture();
    await f.pair();
    const behind = NOW - 5 * 60_000;
    await presence(f, behind);
    await f.bridge.tick(); // the first read keeps the phone's stamp: it may be an old ping
    expect(f.store.docs.has(`${f.channel}/state/alive`)).toBe(false);
    f.advance(20_000);
    await presence(f, behind + 20_000);
    await f.bridge.tick();
    expect(f.store.docs.has(`${f.channel}/state/alive`)).toBe(true);
    // The same ping read again is not a sign of life: it lapses after the window.
    f.advance(61_000);
    f.store.docs.delete(`${f.channel}/state/alive`);
    f.advance(20_000);
    await f.bridge.tick();
    expect(f.store.docs.has(`${f.channel}/state/alive`)).toBe(false);
  });

  it("publishes a working chat's new steps while a phone looks, and not while none does", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      await f.pair();
      f.bridge.start();
      await vi.advanceTimersByTimeAsync(0);
      const working = (at: string) => session({ state: "working", lastActivityAt: at });
      f.emit([working("2026-09-25T03:00:00.000Z")]);
      f.advance(2_000);
      f.emit([working("2026-09-25T03:00:00.000Z")]);
      await vi.advanceTimersByTimeAsync(500);
      const sets = vi.spyOn(f.store, "set");

      // No phone open: a step alone writes nothing.
      f.emit([working("2026-09-25T03:00:01.000Z")]);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(sets.mock.calls.filter(([p]) => p.endsWith("/state/snapshot"))).toHaveLength(0);

      await presence(f, NOW);
      await f.bridge.tick();
      sets.mockClear();
      f.advance(5_000);
      f.emit([working("2026-09-25T03:00:02.000Z")]);
      await vi.advanceTimersByTimeAsync(3_100);
      expect(sets.mock.calls.filter(([p]) => p.endsWith("/state/snapshot"))).toHaveLength(1);
      f.bridge.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RemoteBridge formats for the phone in front of it", () => {
  const presence = (f: ReturnType<typeof fixture>, caps?: string[]) =>
    f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, ...(caps ? { caps } : {}) }) });
  const read = (f: ReturnType<typeof fixture>, doc: string) =>
    open<Record<string, unknown>>(f.payload.k, f.store.docs.get(`${f.channel}/state/${doc}`)!.box);

  it("writes one whole view, with a seq, for a phone that names no capabilities", async () => {
    const f = fixture({ streaming: true });
    await f.pair();
    await presence(f);
    await f.bridge.tick();
    const view = read(f, "snapshot");
    expect(view).toHaveProperty("recent");
    expect(view).not.toHaveProperty("split");
    expect(typeof view.seq).toBe("number");
    expect(f.store.docs.has(`${f.channel}/state/recent`)).toBe(false);
  });

  it("sends a chat's ducklings only to a phone whose caps name them", async () => {
    const ducklings = {
      running: 1,
      items: [
        { id: "toolu_1", kind: "agent", title: "scan", status: "running", startedAt: "2026-09-25T03:00:00.000Z" },
      ],
    };
    const f = fixture({ streaming: true });
    await f.pair();
    f.emit([session({ ducklings } as never)]);
    await presence(f);
    await f.bridge.tick();
    expect(read(f, "snapshot").sessions).toMatchObject([{ state: expect.any(String) }]);
    expect((read(f, "snapshot").sessions as Record<string, unknown>[])[0]).not.toHaveProperty("ducklings");
    await presence(f, ["ducklings"]);
    f.advance(5_000);
    await f.bridge.tick();
    expect((read(f, "snapshot").sessions as Record<string, unknown>[])[0]!.ducklings).toEqual(ducklings);
  });

  it("splits the recent list off and compresses both for a phone that reads them", async () => {
    const f = fixture({ streaming: true });
    await f.pair();
    f.emit([session()]);
    await presence(f, ["z", "split"]);
    await f.bridge.tick();
    const view = read(f, "snapshot");
    expect(view.split).toBe(true);
    expect(view).not.toHaveProperty("recent");
    expect(view).not.toHaveProperty("workspaces");
    const recent = read(f, "recent");
    expect(recent).toHaveProperty("recent");
    expect((recent.seq as number) <= (view.seq as number)).toBe(true);
    // Compressed: the plaintext starts with the zero byte, which no JSON does.
    const raw = Buffer.from(f.store.docs.get(`${f.channel}/state/snapshot`)!.box, "base64");
    const key = Buffer.from(f.payload.k, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    expect(plain[0]).toBe(0);
  });
});

describe("RemoteBridge phone view: an errored chat", () => {
  it("says why it failed, clipped, and only for an errored chat", () => {
    const f = fixture({ failure: `You've hit your session limit · resets 7:20pm ${"x".repeat(300)}` });
    f.emit([session({ state: "error" })]);
    const failure = (f.bridge.phoneView().sessions[0] as { failure?: string | null }).failure;
    expect(failure?.startsWith("You've hit your session limit")).toBe(true);
    expect(failure?.length).toBe(201);
    f.emit([session({ state: "finished" })]);
    expect(f.bridge.phoneView().sessions[0]).not.toHaveProperty("failure");
  });
});

/**
 * Phone commands, cards, pictures and media that an add-on owns (RasanAI's films). Core's side of the contract: the
 * device's signature, decryption, expiry and nonce are checked before any add-on handler runs, a handler runs only
 * while its add-on is enabled and is handed the Mac's own snapshot and never the document, the key or the store, and
 * core writes the sealed result and the upload. What a handler checks is the add-on's own (addons/rasanai tests).
 */
function demoPhone(handle: AddonHandle, enabled = true): RemoteAddonPhone {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-addon-"));
  dirs.push(dir);
  const host = new AddonHost(dir);
  host.register({ id: "demo", name: "Demo", blurb: "" }, handle);
  if (enabled) host.setEnabled("demo", true);
  return host.remotePhone();
}

describe("RemoteBridge add-on cards and commands", () => {
  const status = {
    provider: "demo",
    projectDir: "/films/quotidian",
    title: "Quotidian",
    revision: "look@1",
    since: "2026-09-25T02:58:00.000Z",
    prompt: "Pick a look",
  };
  const film = session({
    key: "claude-transcript:d1",
    hostSessionId: null,
    origin: "sdk",
    cwd: "/films/quotidian",
    state: "awaiting_input",
    detail: "Demo · Pick a look",
    workflow: status,
  });
  const card = { provider: "demo", revision: "look@1", prompt: "Pick a look" };
  const workflows = () => ({
    view: vi.fn(() => card),
    allowsImage: vi.fn((_: unknown, source: string) => source === ".demo/w.png"),
    act: vi.fn<(dir: string, type: string, value: unknown) => { ok: true; said: string }>(() => ({
      ok: true,
      said: "Picked Wild: Foil",
    })),
  });
  /** A handle shaped like the RasanAI add-on's, over mocks: the Mac's snapshot names the session, never the phone. */
  const handleFor = (workflow: ReturnType<typeof workflows>): AddonHandle => ({
    phoneSessionFields: (s) => (s.workflow ? { workflow: workflow.view() } : {}),
    phoneCommands: {
      workflow: (command, call) => {
        const found = call.snapshot.active.find((s) => s.key === command.sessionKey && s.workflow);
        if (!found?.workflow) return { ok: false, reason: "That isn't waiting on you any more." };
        if (typeof command.type !== "string" || !/^[a-z-]{2,20}$/.test(command.type)) {
          return { ok: false, reason: "Not a request this Mac understands." };
        }
        const result = workflow.act(found.workflow.projectDir, command.type, command.value);
        return result.ok ? { ok: true, said: result.said } : { ok: false, reason: result as never as string };
      },
    },
    phoneImages: {
      fields: ["sessionKey"],
      resolve: (command, call) => {
        const found = call.snapshot.active.find((s) => s.key === command.sessionKey && s.workflow);
        if (!found?.workflow) return { refuse: "That isn't waiting on you any more." };
        if (!workflow.allowsImage(found.workflow, command.source as string)) {
          return { refuse: "That picture isn't on this card." };
        }
        return { projectDir: found.workflow.projectDir };
      },
    },
  });

  it("puts what an enabled add-on says on the session's row, and nothing while it is off", async () => {
    const f = fixture({ addonPhone: demoPhone(handleFor(workflows())) });
    f.emit([film]);
    const shown = f.bridge.phoneView().sessions[0] as Record<string, unknown>;
    expect(shown.workflow).toEqual(card);
    expect(shown.detail).toBe("Demo · Pick a look");
    const off = fixture({ addonPhone: demoPhone(handleFor(workflows()), false) });
    off.emit([film]);
    expect(off.bridge.phoneView().sessions[0]).not.toHaveProperty("workflow");
  });

  it("hands a command to the handler with the session's own project folder, never the phone's", async () => {
    const workflow = workflows();
    const f = fixture({ addonPhone: demoPhone(handleFor(workflow)) });
    await f.pair();
    f.emit([film]);
    await f.store.set(`${f.channel}/commands/c1`, f.workflowCommand({ projectDir: "/etc" }));
    await f.bridge.tick();
    expect(workflow.act).toHaveBeenCalledWith("/films/quotidian", "choose", "wild");
    expect(f.result("c1")).toEqual({ id: "c1", status: "sent", said: "Picked Wild: Foil" });
  });

  it("refuses everything when no add-on has the kind, and when its add-on is disabled", async () => {
    const f = fixture();
    await f.pair();
    f.emit([film]);
    await f.store.set(`${f.channel}/commands/c1`, f.workflowCommand());
    await f.bridge.tick();
    expect(f.result("c1")).toMatchObject({ status: "refused", reason: "Not a request this Mac understands." });
    const workflow = workflows();
    const off = fixture({ addonPhone: demoPhone(handleFor(workflow), false) });
    await off.pair();
    off.emit([film]);
    await off.store.set(`${off.channel}/commands/c1`, off.workflowCommand());
    await off.bridge.tick();
    expect(off.result("c1")).toMatchObject({ status: "refused", reason: "This Mac can't answer that from a phone." });
    expect(workflow.act).not.toHaveBeenCalled();
  });

  it("never reaches the handler for an unsigned, expired or replayed command, or an oversized one", async () => {
    const workflow = workflows();
    const f = fixture({ addonPhone: demoPhone(handleFor(workflow)) });
    await f.pair();
    f.emit([film]);
    const stranger = device();
    await f.store.set(`${f.channel}/commands/s1`, f.workflowCommand({}, stranger));
    await f.store.set(`${f.channel}/commands/e1`, f.workflowCommand({ expiresAt: NOW - 1 }));
    const once = f.workflowCommand({ nonce: "n".repeat(16) });
    await f.store.set(`${f.channel}/commands/r1`, once);
    await f.store.set(`${f.channel}/commands/r2`, once);
    await f.store.set(`${f.channel}/commands/big`, f.workflowCommand({ value: "x".repeat(70_000) }));
    const tampered = f.workflowCommand();
    const raw = Buffer.from(tampered.box, "base64");
    raw[20] = raw[20]! ^ 1;
    await f.store.set(`${f.channel}/commands/t1`, { ...tampered, box: raw.toString("base64") });
    await f.bridge.tick();
    expect(f.result("s1")).toBeNull();
    expect(f.result("t1")).toBeNull();
    expect(f.result("e1")).toMatchObject({ status: "refused" });
    expect(f.result("r1")).toMatchObject({ status: "sent" });
    expect(f.result("r2")).toMatchObject({ status: "refused" });
    expect(f.result("big")).toMatchObject({ status: "refused" });
    expect(workflow.act).toHaveBeenCalledTimes(1);
  });

  it("sends a picture on the card, read in the add-on's folder, and nothing else", async () => {
    const image = vi.fn(
      async (): Promise<PhoneImageResult> => ({ ok: true, image: { mime: "image/jpeg", data: "AAAA" } }),
    );
    const f = fixture({ addonPhone: demoPhone(handleFor(workflows())), image });
    await f.pair();
    f.emit([film]);
    await f.store.set(
      `${f.channel}/commands/c1`,
      f.imageCommand({ sessionId: "", sessionKey: "claude-transcript:d1", source: ".demo/w.png" }),
    );
    await f.store.set(
      `${f.channel}/commands/c2`,
      f.imageCommand({ sessionId: "", sessionKey: "claude-transcript:d1", source: ".demo/director.log" }),
    );
    await f.bridge.tick();
    expect(image).toHaveBeenCalledTimes(1);
    expect(image).toHaveBeenCalledWith(".demo/w.png", "/films/quotidian");
    expect(f.result("c1")).toMatchObject({ status: "sent" });
    expect(f.result("c2")).toMatchObject({ status: "refused", reason: "That picture isn't on this card." });
  });
});

describe("RemoteBridge add-on media", () => {
  const film = session({
    key: "claude-transcript:d1",
    hostSessionId: null,
    origin: "sdk",
    cwd: "/films/q",
    state: "awaiting_input",
    workflow: {
      provider: "demo",
      projectDir: "/films/q",
      title: "Q",
      revision: "render@1",
      since: "2026-09-25T02:58:00.000Z",
      prompt: "Review the film",
    },
  });

  function withFile(bytes: Buffer) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-media-"));
    dirs.push(dir);
    const file = path.join(dir, "copy.m4v");
    fs.writeFileSync(file, bytes);
    return vi.fn(async () => ({
      ok: true as const,
      file: { path: file, mime: "video/mp4", bytes: bytes.length },
    }));
  }
  /** An add-on that plays one file from a waiting session's folder. */
  const phoneFor = (prepare: ReturnType<typeof withFile>, enabled = true) =>
    demoPhone(
      {
        phoneMedia: {
          fields: ["sessionKey", "filmId"],
          resolve: (command, call) => {
            const found = call.snapshot.active.find((s) => s.key === command.sessionKey && s.workflow);
            if (!found?.workflow) return { refuse: "That isn't waiting on you any more." };
            if (command.source !== "exports/film.mp4") return { refuse: "That isn't on this card." };
            return { source: command.source, projectDir: found.workflow.projectDir };
          },
          prepare,
        },
      },
      enabled,
    );

  it("leaves the phone copy in sealed chunks that put back together into the same bytes", async () => {
    const bytes = crypto.randomBytes(MEDIA_CHUNK_BYTES * 2 + 1234);
    const media = withFile(bytes);
    const f = fixture({ streaming: true, addonPhone: phoneFor(media) });
    await f.pair();
    f.emit([film]);
    await f.store.set(`${f.channel}/commands/c1`, f.mediaCommand());
    await f.bridge.tick();
    expect(media).toHaveBeenCalledWith("exports/film.mp4", "/films/q");
    const answer = f.result("c1") as {
      status: string;
      media: { id: string; chunks: number; bytes: number; sha256: string };
    };
    expect(answer).toMatchObject({ status: "sent", media: { chunks: 3, bytes: bytes.length, mime: "video/mp4" } });
    const parts = Array.from({ length: answer.media.chunks }, (_, index) => {
      const doc = f.store.docs.get(`${f.channel}/media/${answer.media.id}-${index}`)!;
      expect(doc.box.length).toBeLessThan(900_000);
      return open<{ i: number; n: number; data: string }>(f.payload.k, doc.box);
    });
    const joined = Buffer.concat(parts.map((part) => Buffer.from(part.data, "base64")));
    expect(joined.equals(bytes)).toBe(true);
    expect(crypto.createHash("sha256").update(joined).digest("hex")).toBe(answer.media.sha256);
  });
});

describe("RemoteBridge add-on view fields", () => {
  const presence = (f: ReturnType<typeof fixture>, caps?: string[]) =>
    f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, ...(caps ? { caps } : {}) }) });
  const item = { id: "x1", title: "26keys" };
  const phoneWith = (list: () => unknown[], enabled = true) =>
    demoPhone({ phoneViewFields: (_snapshot, caps) => (caps.includes("films") ? { films: list() } : {}) }, enabled);

  it("adds an add-on's fields only for a phone whose presence says it reads them, and only while enabled", async () => {
    const list = vi.fn(() => [item]);
    const f = fixture({ addonPhone: phoneWith(list) });
    await f.pair();
    expect(f.bridge.phoneView()).not.toHaveProperty("films");
    await presence(f, ["z", "films"]);
    await f.bridge.tick();
    expect((f.bridge.phoneView() as Record<string, unknown>).films).toEqual([item]);
    const off = fixture({ addonPhone: phoneWith(list, false) });
    await off.pair();
    await presence(off, ["films"]);
    await off.bridge.tick();
    expect(off.bridge.phoneView()).not.toHaveProperty("films");
    const bare = fixture();
    await bare.pair();
    await presence(bare, ["films"]);
    await bare.bridge.tick();
    expect(bare.bridge.phoneView()).not.toHaveProperty("films");
  });
});

describe("RemoteBridge changing a chat's model", () => {
  function setupFixture(outcome: { ok: true } | { ok: false; reason: string } = { ok: true }) {
    const { starter } = chatStarter();
    const f = fixture({ newChat: starter });
    const setSetup = vi.fn<
      (
        sessionId: string,
        setup: { model: string; thinkingLevel?: string; fastMode: boolean },
      ) => Promise<typeof outcome>
    >(async () => outcome);
    Object.assign(f.replier, { setSetup });
    const command = (overrides: Record<string, unknown>) =>
      f.stopCommand({ kind: "setup", answersTurn: undefined, model: "opus-5-5-1m", ...overrides });
    return { f, setSetup, command };
  }

  it("sets a model this Mac offers for the chat's own agent, keeping its level and fast mode", async () => {
    const { f, setSetup, command } = setupFixture();
    f.emit([session({ effortId: "high", fast: true })]);
    await f.pair();
    await f.store.set(`${f.channel}/commands/m1`, command({}));
    await f.bridge.tick();
    expect(f.result("m1")).toEqual({ id: "m1", status: "sent" });
    expect(setSetup.mock.calls).toEqual([["s1", { model: "opus-5-5-1m", thinkingLevel: "high", fastMode: true }]]);
  });

  it("refuses another provider's model, an unknown level, a chat it doesn't show, and a malformed request", async () => {
    const { f, setSetup, command } = setupFixture();
    await f.pair();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ model: "gpt-6.1-sol" }, "That model isn't one this Mac offers for this chat's agent. Pick another."],
      [{ thinking: "max" }, "That thinking level isn't available for that model."],
      [{ sessionId: "s-elsewhere" }, "That chat isn't on your phone any more."],
      [{ fast: "yes" }, "Not a request this Mac understands."],
    ];
    for (const [index, [overrides, reason]] of cases.entries()) {
      await f.store.set(`${f.channel}/commands/m${index}`, command(overrides));
      await f.bridge.tick();
      expect(f.result(`m${index}`)).toMatchObject({ status: "refused", reason });
    }
    expect(setSetup).not.toHaveBeenCalled();
  });
});

describe("RemoteBridge the phone counts by ChatStatus (01.3b)", () => {
  it("counts an unseen failure and a stall as needing you, and stops when the failure is seen or old", () => {
    const f = fixture();
    f.emit([session({ state: "error" })]);
    expect(f.bridge.phoneView().duck.blockedCount).toBe(1);
    f.emit([session({ state: "error", errorSeenAt: "2026-09-25T02:59:30.000Z" })]);
    expect(f.bridge.phoneView().duck.blockedCount).toBe(0);
    f.emit([session({ state: "error", lastActivityAt: new Date(NOW - 25 * 3_600_000).toISOString() })]);
    expect(f.bridge.phoneView().duck.blockedCount).toBe(0);
    const since = new Date(NOW - 11 * 60_000).toISOString();
    f.emit([session({ state: "working", waitingOn: "model", waitingSince: since, stateSource: "transcript" })]);
    const view = f.bridge.phoneView();
    expect(view.duck).toEqual({ blockedCount: 1, workingCount: 0 });
  });
});

describe("RemoteBridge a chat that seems stuck", () => {
  it("tells the phone what it waits on and since when, only once it has waited long enough", async () => {
    const f = fixture();
    const since = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
    await f.pair();
    f.emit([session({ state: "working", waitingOn: "model", waitingSince: since(11), stateSource: "transcript" })]);
    expect(JSON.stringify(f.bridge.phoneView())).toContain(`"stalled":{"on":"model","since":"${since(11)}"}`);
    f.emit([session({ state: "working", waitingOn: "model", waitingSince: since(4), stateSource: "transcript" })]);
    expect(JSON.stringify(f.bridge.phoneView())).not.toContain('"stalled"');
    f.emit([session({ state: "working", waitingOn: "tool", waitingSince: since(40), stateSource: "transcript" })]);
    expect(JSON.stringify(f.bridge.phoneView())).not.toContain('"stalled"');
  });
});

describe("RemoteBridge background work", () => {
  it("lists a working Claude chat's subagents and shells, and nothing for a resting one", async () => {
    const f = fixture();
    (f.bridge as unknown as { deps: RemoteBridgeDependencies }).deps.background = () => [
      {
        id: "toolu_1",
        kind: "agent",
        label: "Audit the relay",
        background: true,
        status: "running",
        startedAt: "2026-09-25T02:55:00.000Z",
      },
      {
        id: "toolu_2",
        kind: "shell",
        label: "Run the suite",
        background: true,
        status: "done",
        startedAt: "2026-09-25T02:50:00.000Z",
        endedAt: "2026-09-25T02:58:00.000Z",
        summary: "completed (exit code 0)",
      },
    ];
    await f.pair();
    f.emit([session({ state: "working" })]);
    const view = JSON.stringify(f.bridge.phoneView());
    expect(view).toContain(
      '"background":[{"id":"toolu_1","kind":"agent","label":"Audit the relay","status":"running","background":true,"startedAt":"2026-09-25T02:55:00.000Z"}',
    );
    expect(view).toContain('"summary":"completed (exit code 0)"');
    f.emit([session({ state: "finished" })]);
    expect(JSON.stringify(f.bridge.phoneView())).not.toContain("Audit the relay");
  });
});

describe("RemoteBridge workspace actions", () => {
  function withActions(overrides: Partial<NonNullable<RemoteBridgeDependencies["workspaceActions"]>> = {}) {
    const f = fixture({ newChat: chatStarter().starter });
    const actions = {
      repos: vi.fn(() => [{ id: "r1", name: "farm" }]),
      archive: vi.fn(async () => ({ ok: true as const })),
      create: vi.fn(async () => ({ ok: true as const, workspaceId: "w-new" })),
      prPrompt: vi.fn(() => "Open a pull request."),
      ...overrides,
    };
    (f.bridge as unknown as { deps: RemoteBridgeDependencies }).deps.workspaceActions = actions;
    const command = (overrides: Record<string, unknown>) =>
      f.stopCommand({ kind: "workspace", answersTurn: undefined, sessionId: undefined, ...overrides });
    return { f, actions, command };
  }

  it("makes a workspace in a listed repository and says its id", async () => {
    const { f, actions, command } = withActions();
    await f.pair();
    expect(JSON.stringify(f.bridge.phoneView())).toContain('"repos":[{"id":"r1","name":"farm"}]');
    await f.store.set(`${f.channel}/commands/w1`, command({ action: "create", repoId: "r1" }));
    await f.bridge.tick();
    expect(f.result("w1")).toEqual({ id: "w1", status: "sent", workspaceId: "w-new" });
    await f.store.set(`${f.channel}/commands/w2`, command({ action: "create", repoId: "r9" }));
    await f.bridge.tick();
    expect(f.result("w2")).toMatchObject({ status: "refused", reason: "That repository isn't in Conductor any more." });
    expect(vi.mocked(actions.create).mock.calls).toEqual([["r1"]]);
  });

  it("asks a resting chat for a PR on the turn the phone saw, and not one mid-turn", async () => {
    const { f, command } = withActions();
    f.emit([session({ hostWorkspaceId: "w1" } as Partial<FleetSession>)]);
    await f.pair();
    await f.store.set(
      `${f.channel}/commands/p1`,
      command({ action: "createPr", sessionId: "s1", answersTurn: "turn-1" }),
    );
    await f.bridge.tick();
    expect(f.result("p1")).toMatchObject({ status: "sent" });
    expect(f.sends).toEqual([{ sessionId: "s1", text: "Open a pull request." }]);
    await f.store.set(`${f.channel}/commands/p2`, command({ action: "createPr", sessionId: "s1", answersTurn: "old" }));
    await f.bridge.tick();
    expect(f.result("p2")).toMatchObject({ status: "refused" });
    f.emit([session({ hostWorkspaceId: "w1", state: "working" } as Partial<FleetSession>)]);
    await f.store.set(
      `${f.channel}/commands/p3`,
      command({ action: "createPr", sessionId: "s1", answersTurn: "turn-1" }),
    );
    await f.bridge.tick();
    expect(f.result("p3")).toMatchObject({ status: "refused", reason: expect.stringMatching(/mid-turn/) });
    expect(f.sends).toHaveLength(1);
  });
});

describe("RemoteBridge subagent feed", () => {
  const KEY = "claude-transcript:s1";
  const TASK = "toolu_AAAAAAAA1";

  function harness(options: { verbose?: boolean; known?: string[]; enabled?: boolean } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-sub-"));
    dirs.push(dir);
    const store = new WatchingStore();
    const now = NOW;
    let active = [session({ key: KEY, state: "working" })];
    let steps = [{ kind: "tool" as const, text: "Read radar.ts", at: null as string | null }];
    const subagentActivity = vi.fn(
      (_session: FleetSession, taskId: string, _limit: number, stepChars: number): SubagentActivity | null =>
        (options.known ?? [TASK]).includes(taskId)
          ? {
              taskId,
              agentId: "a1b2c3d4e5f607182",
              label: "Survey the tests",
              status: "running",
              available: true,
              steps: steps.map((step) => ({ ...step, text: step.text.slice(0, stepChars) })),
              total: steps.length,
              startedAt: null,
              endedAt: null,
            }
          : null,
    );
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => ({ sessions: active, active, attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      liveActivity: () => ({ total: 0, steps: [] }),
      ...(options.enabled === false ? {} : { subagentActivity }),
      ...(options.verbose === undefined ? {} : { verbose: options.verbose }),
      now: () => now,
    });
    const payload = openTestChannel(bridge);
    const channel = `channels/${payload.c}`;
    const phone = device();
    const presence = (watching?: string) =>
      store.set(`${channel}/state/presence`, {
        box: seal(payload.k, { at: now, ...(watching ? { watching } : {}) }),
      });
    const command = (overrides: Record<string, unknown> = {}, signer = phone) => {
      const body = {
        v: 1,
        kind: "subagent",
        key: KEY,
        taskId: TASK,
        nonce: crypto.randomBytes(16).toString("hex"),
        expiresAt: now + 60_000,
        ...overrides,
      };
      const box = seal(payload.k, body);
      return { box, sig: signer.sign(box), device: "iphone-1" };
    };
    const send = async (id: string, doc: ReturnType<typeof command>) => {
      await store.set(`${channel}/commands/${id}`, doc);
      await bridge.tick();
      await settle();
      const result = store.docs.get(`${channel}/results/${id}`);
      return result ? open<Record<string, unknown>>(payload.k, result.box) : null;
    };
    const feedDoc = () => store.docs.get(`${channel}/live/${subagentFeedDoc(KEY)}`);
    const pair = async () => {
      requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
      await bridge.tick();
      await bridge.approve("iphone-1");
    };
    return {
      bridge,
      store,
      payload,
      channel,
      presence,
      command,
      send,
      feedDoc,
      pair,
      phone,
      subagentActivity,
      setActive: (next: FleetSession[]) => (active = next),
      setSteps: (next: typeof steps) => (steps = next),
    };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("publishes the picked subagent's steps, sealed, and deletes them when the phone leaves the chat", async () => {
    const t = harness();
    await t.pair();
    await t.presence(KEY);
    await t.bridge.tick();
    const result = await t.send("s1", t.command());
    expect(result).toEqual({ id: "s1", status: "sent", doc: `${liveHandle(KEY)}-s` });
    const feed = open<Record<string, unknown>>(t.payload.k, t.feedDoc()!.box);
    expect(feed).toMatchObject({
      v: 1,
      key: KEY,
      taskId: TASK,
      agentId: "a1b2c3d4e5f607182",
      label: "Survey the tests",
      status: "running",
      available: true,
      total: 1,
      steps: [{ kind: "tool", text: "Read radar.ts", at: null }],
    });
    expect(typeof feed.seq).toBe("number");
    // The phone moves to another chat: the next pass deletes it.
    await t.presence("claude-transcript:other");
    await t.bridge.tick();
    await settle();
    expect(t.feedDoc()).toBeUndefined();
    t.bridge.stop();
  });

  it("refuses anything but exact keys, a strict task id, and a v of 1", async () => {
    const t = harness();
    await t.pair();
    await t.presence(KEY);
    await t.bridge.tick();
    let n = 0;
    for (const overrides of [
      { extra: 1 },
      { taskId: "../../etc/passwd" },
      { taskId: "short" },
      { taskId: 7 },
      { taskId: undefined },
      { key: 7 },
      { v: 2 },
    ]) {
      const result = await t.send(`bad${n++}`, t.command(overrides));
      expect(result, JSON.stringify(overrides)).toMatchObject({ status: "refused" });
    }
    expect(t.feedDoc()).toBeUndefined();
    t.bridge.stop();
  });
});

describe("RemoteBridge Telegram and Cliq setup from the phone", () => {
  const SECRET_TOKEN = "123456789:SECRETtokenABCDEFGHIJKLMNOP";
  const SECRET_HOOK = "https://cliq.zoho.in/api/v2/bots/b/incoming?zapikey=SECRETZAPIKEY";

  async function setupT(options: { offered?: boolean; fail?: boolean } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-bridge-channels-"));
    dirs.push(dir);
    const store = new MemoryStore();
    const telegram = vi.fn(async (change: unknown) => {
      if (options.fail) throw new Error(`boom ${JSON.stringify(change)}`);
      return (change as { token?: string }).token === "bad"
        ? { ok: false as const, reason: "That doesn't look like a bot token." }
        : { ok: true as const, message: "Saved." };
    });
    const cliq = vi.fn((change: unknown) => {
      if (options.fail) throw new Error(`boom ${JSON.stringify(change)}`);
      return { ok: true as const, message: "Saved." };
    });
    const state = () => ({ telegram: { tokenSet: true, chats: [], linking: null }, cliq: { webhookSet: false } });
    const bridge = new RemoteBridge({
      configPath: path.join(dir, "remote.json"),
      projectId: "squeak-test",
      store,
      replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() },
      snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
      ...(options.offered === false ? {} : { channelsSetup: { state, telegram, cliq } }),
      now: () => NOW,
    });
    const payload = openTestChannel(bridge);
    const phone = device();
    requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
    await bridge.tick();
    await bridge.approve("iphone-1");
    const config = JSON.parse(fs.readFileSync(path.join(dir, "remote.json"), "utf8"));
    const command = (
      kind: string,
      fields: Record<string, unknown>,
      signer = phone,
      nonce = crypto.randomBytes(16).toString("hex"),
    ) => {
      const box = seal(payload.k, { v: 1, kind, nonce, expiresAt: NOW + 60_000, ...fields });
      return { box, sig: signer.sign(box), device: "iphone-1" };
    };
    return { bridge, config, command, telegram, cliq };
  }

  it("shows only non-secret state, and hides it on a Mac without the setup", async () => {
    const t = await setupT();
    expect(t.bridge.phoneView().channelsSetup).toEqual({
      telegram: { tokenSet: true, chats: [], linking: null },
      cliq: { webhookSet: false },
    });
    t.bridge.stop();
    const off = await setupT({ offered: false });
    expect(off.bridge.phoneView()).not.toHaveProperty("channelsSetup");
    off.bridge.stop();
  });

  it("applies one signed change per command and answers only sent or a fixed reason", async () => {
    const t = await setupT();
    const sent = await t.bridge.handleCommand(
      t.config,
      "a",
      t.command("telegram", { change: { token: SECRET_TOKEN } }),
    );
    expect(sent.result).toEqual({ id: "a", status: "sent" });
    expect(t.telegram).toHaveBeenCalledWith({ token: SECRET_TOKEN });
    const hook = await t.bridge.handleCommand(t.config, "b", t.command("cliq", { change: { webhook: SECRET_HOOK } }));
    expect(hook.result).toEqual({ id: "b", status: "sent" });
    expect(t.cliq).toHaveBeenCalledWith({ webhook: SECRET_HOOK });
    const refused = await t.bridge.handleCommand(t.config, "c", t.command("telegram", { change: { token: "bad" } }));
    expect(refused.result).toEqual({
      id: "c",
      status: "refused",
      reason: "That doesn't look like a bot token.",
    });
    t.bridge.stop();
  });

  it("refuses extra or missing keys, a wrong version, a replay, a stranger, and a Mac without the setup", async () => {
    const t = await setupT();
    const verdict = async (id: string, kind: string, fields: Record<string, unknown>) =>
      (await t.bridge.handleCommand(t.config, id, t.command(kind, fields))).result;
    expect(await verdict("1", "telegram", { change: { off: true }, extra: 1 })).toMatchObject({ status: "refused" });
    expect(await verdict("2", "telegram", {})).toMatchObject({ status: "refused" });
    expect(await verdict("3", "cliq", { change: { removeWebhook: true }, channel: "x" })).toMatchObject({
      status: "refused",
    });
    expect(await verdict("4", "telegram", { v: 2, change: { off: true } })).toMatchObject({ status: "refused" });
    // The change itself is read strictly by the writer: an array or a string reaches it and is its to refuse.
    expect(t.telegram).not.toHaveBeenCalled();
    expect(t.cliq).not.toHaveBeenCalled();

    const fields = { change: { test: true } };
    const nonce = "t".repeat(32);
    expect(
      (await t.bridge.handleCommand(t.config, "5", t.command("telegram", fields, undefined, nonce))).result,
    ).toEqual({ id: "5", status: "sent" });
    expect(
      (await t.bridge.handleCommand(t.config, "6", t.command("telegram", fields, undefined, nonce))).result,
    ).toMatchObject({ status: "refused" });
    const stranger = await t.bridge.handleCommand(
      t.config,
      "7",
      t.command("telegram", { change: { off: true } }, device()),
    );
    expect(stranger.write).toBe(false);
    expect(t.telegram).toHaveBeenCalledTimes(1);
    t.bridge.stop();

    const off = await setupT({ offered: false });
    expect((await off.bridge.handleCommand(off.config, "8", off.command("telegram", fields))).result).toMatchObject({
      status: "refused",
    });
    expect(
      (await off.bridge.handleCommand(off.config, "9", off.command("cliq", { change: { removeWebhook: true } })))
        .result,
    ).toMatchObject({ status: "refused" });
    off.bridge.stop();
  });

  it("never logs, answers or shows a secret, even when the writer fails with it in its message", async () => {
    const logs = [vi.spyOn(logger, "info"), vi.spyOn(logger, "warn"), vi.spyOn(logger, "error")];
    const t = await setupT({ fail: true });
    const results = [
      (await t.bridge.handleCommand(t.config, "a", t.command("telegram", { change: { token: SECRET_TOKEN } }))).result,
      (await t.bridge.handleCommand(t.config, "b", t.command("cliq", { change: { webhook: SECRET_HOOK } }))).result,
    ];
    for (const result of results) expect(result).toMatchObject({ status: "refused" });
    const everything = JSON.stringify([results, logs.flatMap((spy) => spy.mock.calls), t.bridge.phoneView()]);
    expect(everything).not.toContain("SECRET");
    expect(everything).not.toContain("zapikey");
    t.bridge.stop();
    vi.restoreAllMocks();
  });
});

describe("RemoteBridge native chats from the phone", () => {
  const KEY = "squeak-native:n1";
  const nativeSession = (overrides: Partial<FleetSession> = {}) => ({
    key: KEY,
    source: "squeak-native" as const,
    origin: "squeak" as const,
    sourceId: "n1",
    hostSessionId: null,
    state: "awaiting_approval" as const,
    nativeRequest: { id: "r1", kind: "tool" as const, summary: "Bash: ls" },
    ...overrides,
  });
  const QUESTION_PAYLOAD = {
    input: {
      questions: [{ question: "Which colour?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false }],
    },
  };

  function fakeNative(
    options: {
      open?: { id: string; kind: string; payload?: unknown } | null;
      respondError?: Error;
      bypass?: boolean;
    } = {},
  ) {
    const responds: Array<[string, unknown]> = [];
    const starts: Array<Record<string, unknown>> = [];
    const open = options.open === undefined ? { id: "r1", kind: "tool", payload: {} } : options.open;
    const native = {
      detail: (_id: string, summary: { id: string; kind: string; summary: string }) => ({
        id: summary.id,
        kind: summary.kind,
        summary: summary.summary,
        command: "ls",
        chatRule: true,
      }),
      projects: () => [
        {
          id: "p1",
          name: "farm",
          rootPath: "/repo/farm",
          workspaces: [{ id: "w1", name: "arm", branch: "arm" }],
          paths: new Map([["w1", "/ws/farm/arm"]]),
        },
      ],
      models: () => [
        { agent: "claude" as const, id: "opus-5-5-1m", label: "Opus", levels: ["low", "high"], favorite: true },
      ],
      allowBypass: () => options.bypass === true,
      currentRequest: async () => (open ? { id: open.id, kind: open.kind, payload: open.payload ?? {} } : null),
      respond: async (requestId: string, body: unknown) => {
        if (options.respondError) throw options.respondError;
        responds.push([requestId, body]);
      },
      start: async (spec: Record<string, unknown>) => {
        starts.push(spec);
        return { id: "n9" };
      },
    } as unknown as NonNullable<RemoteBridgeDependencies["native"]>;
    return { native, responds, starts };
  }

  async function go(f: ReturnType<typeof fixture>, doc: { box: string; sig: string; device: string }) {
    await f.store.set(`${f.channel}/commands/n1`, doc);
    await f.bridge.tick();
    return f.result("n1");
  }
  const respond = (overrides: Record<string, unknown> = {}) => ({
    action: "respond",
    sessionKey: KEY,
    requestId: "r1",
    decision: "allow",
    ...overrides,
  });
  const start = (overrides: Record<string, unknown> = {}) => ({
    action: "start",
    projectId: "p1",
    where: "newWorkspace",
    agent: "claude",
    model: "opus-5-5-1m",
    effort: "high",
    permissionMode: "default",
    text: "Add a timer",
    ...overrides,
  });
  const setup = async (options: Parameters<typeof fakeNative>[0] = {}, session = nativeSession()) => {
    const n = fakeNative(options);
    const f = fixture({ native: n.native, session: session as unknown as Partial<FleetSession> });
    await f.pair();
    return { f, ...n };
  };

  it("answers a Squeak chat's history (prompts and replies), delta and queue from the host's own reads", async () => {
    const rows: TranscriptMessage[] = [
      { id: "1", cursor: "1", role: "user", text: "old prompt", at: null, turnId: null },
      { id: "2", cursor: "2", role: "assistant", text: "old reply", at: null, turnId: null },
      { id: "3", cursor: "3", role: "user", text: "new prompt", at: null, turnId: null },
    ];
    const n = fakeNative();
    Object.assign(n.native, {
      history: (_id: string, limit: number, before?: number | null) => {
        const kept = rows.filter((m) => before == null || Number(m.cursor) < before);
        const page = kept.slice(-limit);
        return {
          messages: page,
          complete: kept.length <= limit,
          nextBefore: kept.length > limit ? page[0]!.cursor! : null,
        };
      },
      queue: async () => [{ id: "q1", text: "queued one", mode: "queue", position: 1, author: "Ada" }],
    });
    const f = fixture({
      native: n.native,
      streaming: true,
      session: nativeSession({ state: "idle", nativeRequest: null }) as unknown as Partial<FleetSession>,
    });
    await f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, caps: ["histdelta"] }) });
    await f.pair();
    await f.bridge.tick();
    const live = (id: string) => {
      const doc = [...f.store.docs.entries()].find(([key]) => key.includes("/live/") && key.endsWith(id));
      return doc ? open<Record<string, unknown>>(f.payload.k, doc[1].box) : null;
    };
    const view = open<{ sessions: Array<{ key: string; actions?: string[] }> }>(
      f.payload.k,
      f.store.docs.get(`${f.channel}/state/snapshot`)!.box,
    );
    const actions = view.sessions.find((s) => s.key === KEY)?.actions ?? [];
    expect(actions).toEqual(expect.arrayContaining(["earlier", "delta"]));
    await f.store.set(`${f.channel}/commands/h1`, f.historyCommand({ key: KEY }));
    await f.bridge.tick();
    const latest = f.result("h1") as { status: string; doc: string };
    expect(latest.status).toBe("sent");
    const page = live(latest.doc) as { entries: Array<{ role: string; text: string }> };
    expect(page.entries.map((e) => [e.role, e.text])).toEqual([
      ["user", "old prompt"],
      ["assistant", "old reply"],
      ["user", "new prompt"],
    ]);
    await f.store.set(`${f.channel}/commands/h2`, f.historyCommand({ key: KEY, after: "2" }));
    await f.bridge.tick();
    const delta = live((f.result("h2") as { doc: string }).doc) as { entries: Array<{ text: string }> };
    expect(delta.entries.map((e) => e.text)).toEqual(["new prompt"]);
  });

  it("allows the current request, once or for the chat", async () => {
    const { f, responds } = await setup();
    expect(await go(f, f.nativeCommand(respond()))).toMatchObject({ status: "sent" });
    expect(responds).toEqual([["r1", { decision: "allow" }]]);
  });

  it("refuses a request that is not the host's current one, and one already gone", async () => {
    const a = await setup({ open: { id: "r2", kind: "tool" } });
    expect(await go(a.f, a.f.nativeCommand(respond()))).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("already answered"),
    });
    const b = await setup({ open: null });
    expect(await go(b.f, b.f.nativeCommand(respond()))).toMatchObject({ status: "refused" });
    expect(a.responds.length + b.responds.length).toBe(0);
  });

  it("answers a question only with an option the host's own request offered", async () => {
    const open = { id: "r1", kind: "question", payload: QUESTION_PAYLOAD };
    const ok = await setup({ open });
    expect(await go(ok.f, ok.f.nativeCommand(respond({ answers: [{ question: 0, picked: "Blue" }] })))).toMatchObject({
      status: "sent",
    });
    expect(ok.responds).toEqual([["r1", { decision: "allow", answers: { "Which colour?": "Blue" } }]]);
    for (const bad of [
      [{ question: 0, picked: "Green" }],
      [{ question: 3, picked: "Red" }],
      [
        { question: 0, picked: "Red" },
        { question: 0, picked: "Blue" },
      ],
      [],
      "Red",
    ]) {
      const t = await setup({ open });
      expect(await go(t.f, t.f.nativeCommand(respond({ answers: bad })))).toMatchObject({ status: "refused" });
      expect(t.responds).toEqual([]);
    }
    const none = await setup({ open });
    expect(await go(none.f, none.f.nativeCommand(respond()))).toMatchObject({ status: "refused" });
    const wrongKind = await setup();
    expect(
      await go(wrongKind.f, wrongKind.f.nativeCommand(respond({ answers: [{ question: 0, picked: "Red" }] }))),
    ).toMatchObject({ status: "refused" });
  });

  it("refuses a chat the Mac does not show, one that is not a Squeak chat, and a Mac without native support", async () => {
    const { f } = await setup();
    expect(await go(f, f.nativeCommand(respond({ sessionKey: "squeak-native:other" })))).toMatchObject({
      status: "refused",
    });
    const conductor = await setup({}, nativeSession({ origin: "conductor" as never }));
    expect(await go(conductor.f, conductor.f.nativeCommand(respond()))).toMatchObject({ status: "refused" });
    const bare = fixture();
    await bare.pair();
    expect(await go(bare, bare.nativeCommand(respond()))).toMatchObject({ status: "refused" });
  });

  it("holds every shared check for a native command: signature, expiry, a nonce used once", async () => {
    const { f, responds } = await setup();
    const forger = device();
    await f.store.set(`${f.channel}/commands/n1`, f.nativeCommand(respond(), forger));
    await f.bridge.tick();
    expect(f.result("n1")).toBeNull();
    const expired = f.nativeCommand(respond({ expiresAt: NOW - 1 }));
    expect(await go(f, expired)).toMatchObject({ status: "refused", reason: expect.stringContaining("expired") });
    const fresh = f.nativeCommand(respond());
    expect(await go(f, fresh)).toMatchObject({ status: "sent" });
    await f.store.set(`${f.channel}/commands/n2`, fresh);
    await f.bridge.tick();
    expect(f.result("n2")).toMatchObject({ status: "refused", reason: expect.stringContaining("already received") });
    expect(responds).toHaveLength(1);
  });

  it("starts a chat in a project the Mac lists, in a new workspace, an existing one, or the project folder", async () => {
    const a = await setup();
    expect(await go(a.f, a.f.nativeCommand(start()))).toMatchObject({ status: "sent", sessionKey: "squeak-native:n9" });
    expect(a.starts[0]).toMatchObject({
      projectId: "p1",
      where: "newWorkspace",
      model: "opus-5-5-1m",
      effort: "high",
      permissionMode: "default",
      cwd: "/repo/farm",
    });
    const b = await setup();
    expect(await go(b.f, b.f.nativeCommand(start({ where: "workspace", workspaceId: "w1" })))).toMatchObject({
      status: "sent",
    });
    expect(b.starts[0]).toMatchObject({ workspaceId: "w1", cwd: "/ws/farm/arm" });
    const c = await setup();
    expect(await go(c.f, c.f.nativeCommand(start({ where: "folder" })))).toMatchObject({ status: "sent" });
    expect(c.starts[0]).toMatchObject({ cwd: "/repo/farm" });
  });

  it("refuses a project, workspace, model or level the Mac does not offer, and a mode it does not know", async () => {
    for (const bad of [
      { projectId: "nope" },
      { where: "workspace", workspaceId: "nope" },
      { where: "workspace" },
      { where: "folder", workspaceId: "w1" },
      { model: "gpt-9" },
      { effort: "max" },
      { permissionMode: "dontAsk" },
      { text: "  " },
      { agent: "codex" },
    ]) {
      const t = await setup();
      expect(await go(t.f, t.f.nativeCommand(start(bad)))).toMatchObject({ status: "refused" });
      expect(t.starts).toEqual([]);
    }
  });

  it("sends the open request and the project list only to a phone that names native", async () => {
    const { f } = await setup();
    const presence = (caps?: string[]) =>
      f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, ...(caps ? { caps } : {}) }) });
    const view = () =>
      f.bridge.phoneView() as unknown as Record<string, unknown> & { sessions: Array<Record<string, unknown>> };
    await presence();
    await f.bridge.tick();
    expect(view().sessions[0]).not.toHaveProperty("nativeRequest");
    expect(view()).not.toHaveProperty("nativeProjects");
    await presence(["native"]);
    await f.bridge.tick();
    expect(view().sessions[0]!.nativeRequest).toMatchObject({ id: "r1", kind: "tool", command: "ls", chatRule: true });
    expect(view().nativeProjects).toEqual([
      { id: "p1", name: "farm", workspaces: [{ id: "w1", name: "arm", branch: "arm" }] },
    ]);
    expect(JSON.stringify(view())).not.toContain("/repo/farm");
    expect(view().nativePermissionModes).toEqual(["default", "acceptEdits", "plan"]);
  });
});

describe("RemoteBridge ponds in the phone view", () => {
  const ponds = [
    { id: "proj-docs", name: "Docs", shared: false, members: [], projectId: "proj-docs" },
    {
      id: "proj-shop",
      name: "Shop",
      shared: true,
      members: [{ name: "Asha", online: true }],
      projectId: "proj-shop",
    },
  ];
  const withPonds = (value: unknown) =>
    ({
      ...({ projects: () => [], models: () => [], allowBypass: () => false } as object),
      ponds: async () => value,
    }) as unknown as NonNullable<RemoteBridgeDependencies["native"]>;

  it("carries ponds newest chat first and each chat's pond, without the matching key", async () => {
    const f = fixture({
      native: withPonds(ponds),
      session: { repoName: "shop", projectId: "proj-shop" } as Partial<FleetSession>,
    });
    await f.pair();
    await f.bridge.tick();
    const view = f.bridge.phoneView() as unknown as {
      ponds: unknown[];
      sessions: Array<{ pond?: unknown }>;
    };
    expect(view.ponds).toEqual([
      { id: "proj-shop", name: "Shop", shared: true, members: [{ name: "Asha", online: true }] },
      { id: "proj-docs", name: "Docs", shared: false, members: [] },
    ]);
    expect(view.sessions[0]?.pond).toEqual({ id: "proj-shop", name: "Shop" });
    f.bridge.stop();
  });

  it("links a chat to its pond by project id: a rename keeps it, same names stay apart, a name never matches", async () => {
    const list = [
      { id: "p-a", name: "Shop", shared: false, members: [], projectId: "proj-a" },
      { id: "p-b", name: "Shop", shared: false, members: [], projectId: "proj-b" },
      { id: "p-n", name: "Blog", shared: false, members: [], kind: "joined" },
    ];
    const pondFor = async (session: Partial<FleetSession>) => {
      const f = fixture({ native: withPonds(list), session });
      await f.pair();
      await f.bridge.tick();
      const view = f.bridge.phoneView() as unknown as { sessions: Array<{ pond?: { id: string } }> };
      f.bridge.stop();
      return view.sessions[0]?.pond?.id;
    };
    expect(await pondFor({ repoName: "Renamed", projectId: "proj-a" })).toBe("p-a");
    expect(await pondFor({ repoName: "Shop", projectId: "proj-b" })).toBe("p-b");
    expect(await pondFor({ repoName: "Shop", projectId: "proj-c" })).toBeUndefined();
    expect(await pondFor({ repoName: "blog", projectId: "proj-z" })).toBeUndefined();
  });

  it("sends every directory row, a project with no pond record too, and keeps referenced ponds past the cap", async () => {
    const many = Array.from({ length: 35 }, (_, i) => ({
      id: `p${i}`,
      name: `Pond ${i}`,
      shared: false,
      members: [],
      projectId: `proj-${i}`,
    }));
    const only = {
      id: "proj-new",
      name: "Brand New",
      shared: false,
      members: [],
      projectId: "proj-new",
    };
    const unused = { ...only, id: "proj-idle", projectId: "proj-idle", name: "Idle" };
    const pondsOf = async (session: Partial<FleetSession>) => {
      const f = fixture({ native: withPonds([...many, only, unused]), session });
      await f.pair();
      await f.bridge.tick();
      const view = f.bridge.phoneView() as unknown as {
        ponds: Array<{ id: string; name: string }>;
        sessions: Array<{ pond?: { id: string; name: string } }>;
      };
      f.bridge.stop();
      return view;
    };
    const fresh = await pondsOf({ repoName: "hong-kong", projectId: "proj-new" });
    expect(fresh.sessions[0]?.pond).toEqual({ id: "proj-new", name: "Brand New" });
    expect(fresh.ponds.map((pond) => pond.id)).toContain("proj-new");
    expect(fresh.ponds.map((pond) => pond.id)).toContain("proj-idle");
    const far = await pondsOf({ repoName: "x", projectId: "proj-34" });
    expect(far.ponds.length).toBeLessThanOrEqual(37);
    expect(far.ponds.map((pond) => pond.id)).toContain("p34");
    expect(far.sessions[0]?.pond?.id).toBe("p34");
  });

  describe("native project icons", () => {
    const withIcons = (icons: () => Promise<Record<string, string> | null>) =>
      ({
        ...({ projects: () => [], models: () => [], allowBypass: () => false } as object),
        projectIcons: icons,
      }) as unknown as NonNullable<RemoteBridgeDependencies["native"]>;
    const iconsOf = async (
      native: NonNullable<RemoteBridgeDependencies["native"]>,
      conductor: Record<string, string>,
    ) => {
      const f = fixture({ native, projectIcons: () => conductor });
      await f.pair();
      await f.bridge.tick();
      const icons = (f.bridge.phoneView() as unknown as { projectIcons?: Record<string, string> }).projectIcons;
      f.bridge.stop();
      return icons;
    };

    it("merges by name and id, and the native icon wins over Conductor's", async () => {
      const icons = await iconsOf(
        withIcons(async () => ({ Shop: "NATIVE", "proj-1": "NATIVE" })),
        { Shop: "COND", Blog: "COND" },
      );
      expect(icons).toEqual({ Shop: "NATIVE", "proj-1": "NATIVE", Blog: "COND" });
    });
  });
});

describe("RemoteBridge ponds2 (prefs, streams, order, detail, pond command)", () => {
  const ponds = [
    {
      id: "proj-docs",
      name: "Docs",
      shared: false,
      members: [],
      projectId: "proj-docs",
      hidden: true,
      colour: "teal",
      labels: ["writing"],
      streams: [{ id: "w1", name: "Draft", branch: "draft" }],
      archivedStreams: 3,
    },
    {
      id: "proj-shop",
      pondId: "rec-shop",
      name: "Shop",
      shared: true,
      members: [{ name: "Asha", online: true }],
      projectId: "proj-shop",
      streams: [
        { id: "w-a", name: "Checkout", branch: "checkout" },
        { id: "w-b", name: "Cart", branch: "cart" },
      ],
      archivedStreams: 0,
    },
  ];
  const calls: unknown[][] = [];
  const makeNative = (over: Record<string, unknown> = {}) =>
    ({
      projects: () => [],
      models: () => [],
      allowBypass: () => false,
      ponds: async () => ponds,
      pondOrder: async () => ({ mode: "manual", ids: ["proj-docs", "proj-shop"] }),
      pondDetail: async (id: string) => ({
        id,
        waiting: [{ name: "Ravi" }],
        ripples: [{ text: "joined", at: "2026-01-01T00:00:00.000Z" }],
      }),
      setPondHidden: async (key: string, hidden: boolean) => void calls.push(["hide", key, hidden]),
      setPondOrder: async (change: unknown) => void calls.push(["order", change]),
      ...over,
    }) as unknown as NonNullable<RemoteBridgeDependencies["native"]>;
  const presence = (f: ReturnType<typeof fixture>, extra: Record<string, unknown>) =>
    f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, ...extra }) });
  const viewOf = (f: ReturnType<typeof fixture>) => f.bridge.phoneView() as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const sessionIn = {
    repoName: "shop",
    projectId: "proj-shop",
    branch: "cart",
    lastActivityAt: new Date(NOW - 1000).toISOString(),
  } as Partial<FleetSession>;

  it("adds the new fields only for a phone that names ponds2", async () => {
    const old = fixture({ native: makeNative(), session: sessionIn });
    await old.pair();
    await old.bridge.tick();
    expect(viewOf(old).ponds[0]).toEqual({
      id: "proj-shop",
      name: "Shop",
      shared: true,
      members: [{ name: "Asha", online: true }],
    });
    expect(viewOf(old).pondOrder).toBeUndefined();
    expect(viewOf(old).pondDetail).toBeUndefined();
    old.bridge.stop();

    const f = fixture({ native: makeNative(), session: sessionIn });
    await f.pair();
    await presence(f, { caps: ["ponds2"], pond: "proj-shop" });
    await f.bridge.tick();
    await f.bridge.tick();
    const view = viewOf(f);
    expect(view.ponds[0]).toMatchObject({ id: "proj-shop", projectId: "proj-shop" });
    expect(view.ponds[0].lastActivityAt).toBe(new Date(NOW - 1000).toISOString());
    // The stream with a chat comes first; no hidden flag on a visible pond.
    expect(view.ponds[0].streams.map((s: { id: string }) => s.id)).toEqual(["w-b", "w-a"]);
    expect(view.ponds[0].hidden).toBeUndefined();
    // The daemon owns the dashboard numbers: one open chat here, not working, not waiting.
    expect(view.ponds[0].counts).toEqual({ open: 1, working: 0, needsYou: 0, closed: 0, total: 1 });
    expect(view.ponds[1]).toMatchObject({ hidden: true, colour: "teal", labels: ["writing"], archivedStreams: 3 });
    expect(view.pondOrder).toEqual({ mode: "manual", ids: ["proj-docs", "proj-shop"] });
    expect(view.pondDetail).toMatchObject({ id: "proj-shop", waiting: [{ name: "Ravi" }] });
    f.bridge.stop();
  });

  it("sends the page only for the pond the phone has open, and leaves fields out when the host cannot say", async () => {
    const f = fixture({ native: makeNative({ pondOrder: async () => null }), session: sessionIn });
    await f.pair();
    await presence(f, { caps: ["ponds2"], pond: "no-such-pond" });
    await f.bridge.tick();
    await f.bridge.tick();
    expect(viewOf(f).pondDetail).toBeUndefined();
    expect(viewOf(f).pondOrder).toBeUndefined();
    f.bridge.stop();
  });

  const setup = async () => {
    calls.length = 0;
    const f = fixture({ native: makeNative(), session: sessionIn });
    await f.pair();
    await presence(f, { caps: ["ponds2"] });
    await f.bridge.tick();
    return f;
  };
  const run = async (f: Awaited<ReturnType<typeof setup>>, id: string, overrides: Record<string, unknown>) => {
    await f.store.set(`${f.channel}/commands/${id}`, f.pondCommand(overrides));
    await f.bridge.tick();
    return f.result(id) as { status: string; reason?: string };
  };

  it("leaves a pond someone else owns through the host, never one this Mac owns, and sends each pond's access", async () => {
    const withJoined = [
      ...ponds,
      { id: "j1", pondId: "j1", kind: "joined", name: "Theirs", shared: true, members: [], access: "remote" },
    ];
    const left: string[] = [];
    calls.length = 0;
    const f = fixture({
      native: makeNative({ ponds: async () => withJoined, leavePond: async (id: string) => void left.push(id) }),
      session: sessionIn,
    });
    await f.pair();
    await presence(f, { caps: ["ponds2"] });
    await f.bridge.tick();
    expect(viewOf(f).ponds.find((p: { id: string }) => p.id === "j1").access).toBe("remote");
    const leave = async (id: string, overrides: Record<string, unknown>) => {
      await f.store.set(`${f.channel}/commands/${id}`, f.pondCommand({ hidden: undefined, ...overrides }));
      await f.bridge.tick();
      return f.result(id) as { status: string };
    };
    expect(await leave("a", { op: "leave", pondId: "proj-shop" })).toMatchObject({ status: "refused" });
    expect(await leave("b", { op: "leave", pondId: "ghost" })).toMatchObject({ status: "refused" });
    expect(await leave("c", { op: "leave", pondId: "j1", hidden: true })).toMatchObject({ status: "refused" });
    expect(left).toEqual([]);
    expect(await leave("d", { op: "leave", pondId: "j1" })).toMatchObject({ status: "sent" });
    expect(left).toEqual(["j1"]);
    f.bridge.stop();
  });

  describe("ducks own their branch", () => {
    const duckSession = {
      ...sessionIn,
      duckId: "duck-1",
      cwd: "/work/shop-cart",
      branch: "cart",
    } as Partial<FleetSession>;
    const shop = ponds.map((p) => (p.id === "proj-shop" ? { ...p, kind: "project", folder: "/work/shop" } : p));
    const placed: unknown[][] = [];
    const ducksNative = () =>
      makeNative({
        ponds: async () => shop,
        placeDuck: async (...args: unknown[]) => {
          placed.push(args);
          return { sessionId: "s2" };
        },
      });
    const setupDucks = async () => {
      placed.length = 0;
      const f = fixture({ native: ducksNative(), session: duckSession });
      await f.pair();
      await presence(f, { caps: ["ponds2"] });
      await f.bridge.tick();
      return f;
    };
    afterEach(() => {
      delete process.env.SQUEAK_DUCKS_OWN_BRANCH;
    });

    it("flag on: the view carries the flag, the pond's branches and the duck's branch", async () => {
      process.env.SQUEAK_DUCKS_OWN_BRANCH = "on";
      const f = await setupDucks();
      const v = viewOf(f);
      expect(v.ducksOwnBranch).toBe(true);
      const shopRow = v.ponds.find((p: { id: string }) => p.id === "proj-shop");
      expect(shopRow.branches).toEqual([expect.objectContaining({ name: "cart", ducks: 1 })]);
      expect(shopRow.streams).toBeDefined();
      expect(v.sessions[0]).toMatchObject({ duckId: "duck-1", branch: "cart" });
      expect(v.sessions[0].onMain).toBeUndefined();
      f.bridge.stop();
    });

    it("moves a duck through the host; refuses unknown ducks, bad shapes and extra keys", async () => {
      process.env.SQUEAK_DUCKS_OWN_BRANCH = "on";
      const f = await setupDucks();
      const move = (id: string, over: Record<string, unknown>) =>
        run(f, id, { op: "duck-place", hidden: undefined, pondId: undefined, duckId: "duck-1", ...over });
      expect(await move("a", { place: { kind: "main" } })).toEqual({ id: "a", status: "sent" });
      expect(await move("b", { place: { kind: "new", branch: "try-two" }, message: "plan it" })).toMatchObject({
        status: "sent",
      });
      expect(await move("c", { place: { kind: "join", branch: "cart" } })).toMatchObject({ status: "sent" });
      expect(placed).toEqual([
        ["duck-1", { kind: "main" }, undefined],
        ["duck-1", { kind: "new", branch: "try-two" }, "plan it"],
        ["duck-1", { kind: "join", branch: "cart" }, undefined],
      ]);
      const before = placed.length;
      for (const [i, over] of [
        { duckId: "ghost", place: { kind: "main" } },
        { place: { kind: "join", duckId: "ghost" } },
        { place: { kind: "join" } },
        { place: { kind: "join", branch: "a", duckId: "duck-1" } },
        { place: { kind: "main", branch: "x" } },
        { place: { kind: "elsewhere" } },
        { place: "main" },
        { place: { kind: "main" }, hidden: true },
        { place: { kind: "main" }, message: 5 },
      ].entries()) {
        expect((await move(`bad${i}`, over)).status).toBe("refused");
      }
      expect(placed.length).toBe(before);
      f.bridge.stop();
    });
  });

  it("refuses unknown ponds, bad shapes, long or duplicate lists, and extra fields", async () => {
    const f = await setup();
    const order = { op: "order", pondId: undefined, hidden: undefined };
    const bad: Array<[string, Record<string, unknown>]> = [
      ["unknown hide", { pondId: "nope" }],
      ["hide not boolean", { hidden: "yes" }],
      ["hide no pond", { pondId: 5 }],
      ["unknown op", { op: "delete" }],
      ["extra field", { extra: 1 }],
      ["hide with ids", { ids: ["proj-shop"] }],
      ["order unknown id", { ...order, ids: ["proj-shop", "ghost"] }],
      ["order non-string", { ...order, ids: ["proj-shop", 4] }],
      ["order dup", { ...order, ids: ["proj-shop", "proj-shop"] }],
      ["order too many", { ...order, ids: Array.from({ length: 201 }, (_, i) => `k${i}`) }],
      ["order no ids", { ...order }],
      ["order bad mode", { ...order, mode: "oldest" }],
      ["order mode and ids", { ...order, mode: "newest", ids: ["proj-shop"] }],
      ["order with pondId", { op: "order", ids: ["proj-shop"] }],
      ["wrong version", { v: 2 }],
    ];
    for (const [index, [name, overrides]] of bad.entries()) {
      const result = await run(f, `c${index}`, overrides);
      expect(result.status, name).toBe("refused");
    }
    expect(calls).toEqual([]);
    f.bridge.stop();
  });

  it("keeps the usual checks: bad signature, expiry and replayed nonce", async () => {
    const f = await setup();
    const other = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    void other;
    await f.store.set(`${f.channel}/commands/e`, f.pondCommand({ expiresAt: NOW - 1 }));
    await f.bridge.tick();
    expect(f.result("e")).toMatchObject({ status: "refused" });
    const same = f.pondCommand({ nonce: "n".repeat(16) });
    await f.store.set(`${f.channel}/commands/r1`, same);
    await f.bridge.tick();
    await f.store.set(`${f.channel}/commands/r2`, same);
    await f.bridge.tick();
    expect(f.result("r1")).toMatchObject({ status: "sent" });
    expect(f.result("r2")).toMatchObject({ status: "refused" });
    const forged = f.pondCommand();
    await f.store.set(`${f.channel}/commands/f`, { ...forged, sig: "AAAA" });
    await f.bridge.tick();
    expect(f.result("f")).toBeNull();
    expect(calls).toHaveLength(1);
    f.bridge.stop();
  });
});

describe("RemoteBridge generic chats (add-on split)", () => {
  const native = (overrides: Partial<FleetSession> = {}) =>
    session({
      key: "squeak:n1",
      source: "squeak",
      origin: "squeak",
      sourceId: "n1",
      hostSessionId: null,
      hostId: undefined,
      cwd: "/w",
      ...overrides,
    } as Partial<FleetSession>);
  const hosted = (overrides: Partial<FleetSession> = {}) =>
    session({ hostId: "conductor", hostSessionId: "s1", rules: { label: "Conductor" }, ...overrides });
  const viewOf = (f: ReturnType<typeof fixture>) => f.bridge.phoneView() as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  it("names the enabled add-ons, and says nothing on a Mac that does not know", async () => {
    expect(viewOf(fixture({ addons: ["conductor"] })).addons).toEqual(["conductor"]);
    expect(viewOf(fixture({ addons: [] })).addons).toEqual([]);
    expect(viewOf(fixture())).not.toHaveProperty("addons");
  });

  it("gives a host chat its handle, its actions and its source, and keeps conductorSessionId", () => {
    const f = fixture({
      session: hosted(),
      closer: { close: () => "closed" },
      renamer: { rename: () => true },
      diff: { readSummary: async () => null, readFilePatch: async () => null },
      transcript: () => ({ messages: [] }),
    });
    const [row] = viewOf(f).sessions;
    expect(row).toMatchObject({
      sessionId: "s1",
      conductorSessionId: "s1",
      source: { id: "conductor", label: "Conductor" },
    });
    expect(row.actions).toEqual(["reply", "stop", "rename", "close", "queue", "photos", "diff"]);
  });

  it("gives a Squeak chat reply and diff only, addressed by its fleet key", () => {
    const f = fixture({
      session: native(),
      canReply: () => true,
      diff: { readSummary: async () => null, readFilePatch: async () => null },
      closer: { close: () => "closed" },
    });
    const [row] = viewOf(f).sessions;
    expect(row).toMatchObject({ sessionId: "squeak:n1", conductorSessionId: null, source: { id: "squeak" } });
    expect(row.actions).toEqual(["reply", "diff"]);
  });

  it("answers a reply addressed by a Squeak chat's handle, with every check", async () => {
    const f = fixture({ session: native(), canReply: () => true });
    // A Squeak chat has no turn id, and a phone leaves out a turn it does not know.
    f.replier.lastTurnId.mockReturnValue(null as never);
    await f.pair();
    await f.store.set(
      `${f.channel}/commands/n1`,
      f.command({ sessionId: "squeak:n1", answersTurn: undefined as never }),
    );
    await f.bridge.tick();
    expect(f.result("n1")).toMatchObject({ status: "sent" });
    expect(f.sends).toEqual([{ sessionId: "squeak:n1", text: "B" }]);
  });

  it("refuses a reply to a fleet key the phone is not shown or may not reply to", async () => {
    const f = fixture({ session: native(), canReply: () => true });
    await f.pair();
    await f.store.set(`${f.channel}/commands/a`, f.command({ sessionId: "claude-transcript:other" }));
    await f.bridge.tick();
    expect(f.result("a")).toMatchObject({ status: "refused" });
    const quiet = fixture({ session: native(), canReply: () => false });
    await quiet.pair();
    await quiet.store.set(`${quiet.channel}/commands/b`, quiet.command({ sessionId: "squeak:n1" }));
    await quiet.bridge.tick();
    expect(quiet.result("b")).toMatchObject({ status: "refused" });
    expect(f.sends).toEqual([]);
    expect(quiet.sends).toEqual([]);
  });

  it("takes the host chat's id for a close", async () => {
    const closed: string[] = [];
    const f = fixture({
      session: hosted({ hostSessionId: "host-id" }),
      closer: { close: (id) => (closed.push(id), "closed") },
    });
    await f.pair();
    await f.store.set(
      `${f.channel}/commands/b`,
      f.renameCommand({ kind: "close", title: undefined, sessionId: "host-id" }),
    );
    await f.bridge.tick();
    expect(closed).toEqual(["host-id"]);
  });
});

describe("RemoteBridge pond threads (the open pond's whole list)", () => {
  // Stream-mode lists; the ducks-own-branch view is covered by its own describe.
  beforeEach(() => {
    process.env.SQUEAK_DUCKS_OWN_BRANCH = "off";
  });
  afterEach(() => {
    delete process.env.SQUEAK_DUCKS_OWN_BRANCH;
  });
  const pond = {
    id: "proj-green",
    name: "greenroom",
    shared: false,
    members: [],
    projectId: "proj-green",
    folder: "/repos/greenroom",
    streams: [{ id: "w-hk", name: "Hong Kong", branch: "hong-kong" }],
  };
  const native = {
    projects: () => [],
    models: () => [],
    allowBypass: () => false,
    ponds: async () => [pond],
  } as unknown as NonNullable<RemoteBridgeDependencies["native"]>;
  const at = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
  const native1 = (id: string, over: Partial<FleetSession>) =>
    session({
      key: `squeak-native:${id}`,
      sourceId: id,
      hostSessionId: null,
      origin: "squeak",
      projectId: "proj-green",
      ...over,
    });
  const threads = [
    // 15 older threads in the Hong Kong stream, one in Main, one archived, one in another pond.
    ...Array.from({ length: 15 }, (_, i) =>
      native1(`hk${i}`, {
        cwd: "/repos/greenroom/.ws/hk",
        branch: "hong-kong",
        title: `HK ${i}`,
        lastActivityAt: at(3 + i),
      }),
    ),
    native1("main1", { cwd: "/repos/greenroom", branch: "main", title: "Main thread", lastActivityAt: at(40) }),
    native1("gone", {
      cwd: "/repos/greenroom/.ws/hk",
      branch: "hong-kong",
      title: "Archived",
      archivedAt: at(1),
      lastActivityAt: at(1),
    }),
    native1("other", { projectId: "proj-other", cwd: "/repos/other", title: "Elsewhere", lastActivityAt: at(2) }),
  ];
  const presence = (f: ReturnType<typeof fixture>, extra: Record<string, unknown>) =>
    f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, ...extra }) });
  const read = async (f: ReturnType<typeof fixture>) => {
    const doc = await f.store.get(`${f.channel}/live/${pondThreadsDoc("proj-green")}`);
    return doc ? (open(f.payload.k, doc.box as string) as PondThreadsDoc) : null;
  };
  const make = async () => {
    const f = fixture({ native, streaming: true });
    f.emit(threads, threads);
    await f.pair();
    return f;
  };

  it("publishes every non-archived thread, Main first, streams then threads newest first, only while open", async () => {
    const f = await make();
    await presence(f, { caps: ["ponds2", "pondthreads"] });
    await f.bridge.tick();
    expect(await read(f)).toBeNull();

    await presence(f, { caps: ["ponds2", "pondthreads"], pond: "proj-green" });
    await f.bridge.tick();
    await f.bridge.tick();
    const doc = await read(f);
    expect(doc?.total).toBe(16);
    expect(doc?.streams.map((s) => [s.name, s.main ?? false, s.threads.length])).toEqual([
      ["Main", true, 1],
      ["Hong Kong", false, 15],
    ]);
    const hk = doc!.streams[1]!.threads;
    expect(hk[0]!.title).toBe("HK 0");
    expect(hk.map((t) => t.at)).toEqual([...hk.map((t) => t.at)].sort().reverse());
    expect(JSON.stringify(doc)).not.toContain("Archived");
    expect(Object.keys(hk[0]!).sort()).toEqual(["at", "key", "state", "title"]);

    // The phone leaves the pond: the document goes.
    await presence(f, { caps: ["ponds2", "pondthreads"] });
    await f.bridge.tick();
    expect(await read(f)).toBeNull();
    f.bridge.stop();
  });
});

describe("RemoteBridge pond threads from the host's own list", () => {
  const pond = {
    id: "proj-green",
    name: "greenroom",
    shared: false,
    members: [],
    projectId: "proj-green",
    folder: "/repos/greenroom",
    streams: [] as Array<{ id: string; name: string; branch?: string }>,
  };
  // 120 chats the snapshot knows (the newest 100 of a bigger set) and 30 older ones only the host lists.
  const hostRows = Array.from({ length: 30 }, (_, i) => ({
    key: `squeak-native:old${i}`,
    title: `Old ${i}`,
    state: "finished",
    at: new Date(NOW - (200 + i) * 86_400_000).toISOString(),
    cwd: "/repos/greenroom",
  }));
  const native = {
    projects: () => [],
    models: () => [],
    allowBypass: () => false,
    ponds: async () => [pond],
    projectThreads: async () => hostRows,
  } as unknown as NonNullable<RemoteBridgeDependencies["native"]>;
  const snap = Array.from({ length: 100 }, (_, i) =>
    session({
      key: `squeak-native:new${i}`,
      sourceId: `new${i}`,
      hostSessionId: null,
      origin: "squeak",
      projectId: "proj-green",
      cwd: "/repos/greenroom",
      title: `New ${i}`,
      lastActivityAt: new Date(NOW - i * 3_600_000).toISOString(),
    }),
  );

  it("lists threads older than the snapshot's newest 100, and opens one", async () => {
    const f = fixture({ native, streaming: true });
    f.emit(snap, snap);
    await f.pair();
    await f.store.set(`${f.channel}/state/presence`, {
      box: seal(f.payload.k, { at: NOW, caps: ["ponds2", "pondthreads"], pond: "proj-green" }),
    });
    await f.bridge.tick();
    await f.bridge.tick();
    const doc = await f.store.get(`${f.channel}/live/${pondThreadsDoc("proj-green")}`);
    const body = open(f.payload.k, doc!.box as string) as PondThreadsDoc;
    expect(body.total).toBe(130);
    const keys = body.streams.flatMap((s) => s.threads.map((t) => t.key));
    expect(keys).toContain("squeak-native:old29");
    expect(keys).toContain("squeak-native:new0");
    expect(keys).toHaveLength(130);
    f.bridge.stop();
  });
});

describe("flock thread rows", () => {
  const ev = (seq: number, body: Record<string, unknown>) => ({ seq, at: seq, ...body });

  it("reduces the pond's events to rows, in any order and with repeats", () => {
    const events = [
      ev(3, { type: "tool", id: "t1", label: "Read a.ts", state: "running" }),
      ev(1, { type: "user", by: "m1", byName: "Aarav", text: "hello" }),
      ev(2, { type: "agent", text: "hi" }),
      ev(4, { type: "tool", id: "t1", label: "Read a.ts", state: "done" }),
      ev(5, { type: "question", requestId: "r1", text: "Which one?", options: [] }),
      ev(6, { type: "resolved", requestId: "r1" }),
      ev(7, { type: "state", state: "waiting" }),
      ev(8, { type: "timeline", ev: { seq: 1 } }),
    ];
    const once = reduceFlockEvents({ entries: [], state: null, lastSeq: 0 }, events);
    const twice = reduceFlockEvents(once, events);
    expect(twice).toEqual(once);
    expect(once.entries.map((e) => [e.role, e.text, e.done ?? false])).toEqual([
      ["user", "hello", false],
      ["agent", "hi", false],
      ["tool", "Read a.ts", true],
      ["question", "Which one?", true],
    ]);
    expect(once.entries[0]!.by).toBe("Aarav");
    expect(once.state).toBe("waiting");
    expect(once.lastSeq).toBe(8);
  });
});

describe("RemoteBridge open flock thread", () => {
  const pond = { id: "pond-x", name: "shared", shared: true, members: [], kind: "joined", pondId: "pond-x" };
  const thread = {
    id: "th1",
    title: "Aarav's thread",
    state: "working",
    at: new Date(NOW).toISOString(),
    by: "Aarav",
    mode: "shared" as const,
  };
  const make = (access: { canMessage: boolean; reason?: string }, sent: string[] = []) => {
    const native = {
      projects: () => [],
      models: () => [],
      allowBypass: () => false,
      ponds: async () => [pond],
      flockThread: async (_p: string, t: string) => (t === "th1" ? { thread, access } : null),
      flockEvents: async () => ({
        events: [
          { seq: 1, at: 1, type: "user", by: "m", byName: "Aarav", text: "go" },
          { seq: 2, at: 2, type: "agent", text: "working on it" },
        ],
        lastSeq: 2,
      }),
      flockMessage: async (_p: string, _t: string, text: string) => {
        sent.push(text);
        return { ok: true, line: "Waiting for Aarav's Mac to pick it up." };
      },
    } as unknown as NonNullable<RemoteBridgeDependencies["native"]>;
    return fixture({ native, streaming: true });
  };
  const presence = (f: ReturnType<typeof fixture>, extra: Record<string, unknown>) =>
    f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, ...extra }) });
  const read = async (f: ReturnType<typeof fixture>) => {
    const doc = await f.store.get(`${f.channel}/live/${flockThreadDoc("th1")}`);
    return doc ? (open(f.payload.k, doc.box as string) as FlockThreadDoc) : null;
  };
  const caps = ["ponds2", "pondthreads", "flockthread"];

  it("serves the thread's rows and the access, only while open", async () => {
    const f = make({ canMessage: true });
    await f.pair();
    await presence(f, { caps, pond: "pond-x" });
    await f.bridge.tick();
    await f.bridge.tick();
    expect(await read(f)).toBeNull();
    await presence(f, { caps, pond: "pond-x", flock: "th1" });
    await f.bridge.tick();
    await f.bridge.tick();
    const doc = await read(f);
    expect(doc?.entries.map((e) => [e.role, e.text])).toEqual([
      ["user", "go"],
      ["agent", "working on it"],
    ]);
    expect(doc?.access).toEqual({ canMessage: true });
    await presence(f, { caps, pond: "pond-x" });
    await f.bridge.tick();
    expect(await read(f)).toBeNull();
    f.bridge.stop();
  });

  const message = async (f: ReturnType<typeof fixture>, over: Record<string, unknown> = {}) => {
    await f.bridge.tick();
    await f.store.set(
      `${f.channel}/commands/m1`,
      f.pondCommand({
        op: "message",
        pondId: "pond-x",
        threadId: "th1",
        text: "please continue",
        hidden: undefined,
        ...over,
      }),
    );
    await f.bridge.tick();
    return f.result("m1") as { status: string; reason?: string };
  };

  it("sends a message through the pond when this person may", async () => {
    const sent: string[] = [];
    const f = make({ canMessage: true }, sent);
    await f.pair();
    await presence(f, { caps, pond: "pond-x" });
    const result = await message(f);
    expect(result.status).toBe("sent");
    expect(sent).toEqual(["please continue"]);
    f.bridge.stop();
  });

  it("refuses with the reason when the owner or the starter switched messaging off", async () => {
    const sent: string[] = [];
    const f = make({ canMessage: false, reason: "The owner has turned off messaging for you in this pond." }, sent);
    await f.pair();
    await presence(f, { caps, pond: "pond-x" });
    const result = await message(f);
    expect(result).toMatchObject({
      status: "refused",
      reason: "The owner has turned off messaging for you in this pond.",
    });
    expect(sent).toEqual([]);
    f.bridge.stop();
  });
});

describe("RemoteBridge open pond Room", () => {
  const pond = {
    id: "proj-room",
    name: "room",
    shared: false,
    members: [],
    kind: "project",
    projectId: "proj-room",
    access: "owner",
  };
  const page = {
    posts: [
      {
        seq: 1,
        id: "p1",
        author: { kind: "person", id: "owner", name: "Sam" },
        kind: "message",
        level: "room",
        text: "fix the icon",
        at: 1000,
      },
    ],
    latestSeq: 1,
    threads: [],
    turns: [],
    tasks: [],
  };
  const make = (calls: string[] = [], refuse?: string) => {
    const native = {
      projects: () => [],
      models: () => [],
      allowBypass: () => false,
      ponds: async () => [pond],
      roomPage: async () => ({ page, member: false }),
      roomPost: async (_p: unknown, text: string) => {
        calls.push(`post:${text}`);
        return {};
      },
      roomMakeTask: async (_p: unknown, messageId: string) => {
        if (refuse) throw new Error(refuse);
        calls.push(`task:${messageId}`);
      },
      roomDropTask: async (_p: unknown, taskId: string) => {
        calls.push(`drop:${taskId}`);
      },
    } as unknown as NonNullable<RemoteBridgeDependencies["native"]>;
    return fixture({ native, streaming: true });
  };
  const presence = (f: ReturnType<typeof fixture>, extra: Record<string, unknown>) =>
    f.store.set(`${f.channel}/state/presence`, { box: seal(f.payload.k, { at: NOW, ...extra }) });
  const read = async (f: ReturnType<typeof fixture>) => {
    const doc = await f.store.get(`${f.channel}/live/${pondRoomDoc("proj-room")}`);
    return doc ? (open(f.payload.k, doc.box as string) as PondRoomDoc) : null;
  };
  const caps = ["ponds2", "pondthreads", "pondroom"];
  let n = 0;
  const act = async (f: ReturnType<typeof fixture>, over: Record<string, unknown>) => {
    const id = `r${++n}`;
    await f.bridge.tick();
    await f.store.set(
      `${f.channel}/commands/${id}`,
      f.pondCommand({ pondId: "proj-room", hidden: undefined, ...over }),
    );
    await f.bridge.tick();
    return f.result(id) as { status: string; reason?: string };
  };

  it("serves the Room's rows only while the phone has it open and names pondroom", async () => {
    const f = make();
    await f.pair();
    await presence(f, { caps, pond: "proj-room" });
    await f.bridge.tick();
    await f.bridge.tick();
    expect(await read(f)).toBeNull();
    await presence(f, { caps, pond: "proj-room", room: "proj-room" });
    await f.bridge.tick();
    await f.bridge.tick();
    const doc = await read(f);
    expect(doc?.items.map((i) => i.t)).toEqual(["message"]);
    expect(doc).toMatchObject({ canPost: true, canTask: true });
    await presence(f, { caps, pond: "proj-room" });
    await f.bridge.tick();
    expect(await read(f)).toBeNull();
    await presence(f, { caps: ["ponds2", "pondthreads"], pond: "proj-room", room: "proj-room" });
    await f.bridge.tick();
    await f.bridge.tick();
    expect(await read(f)).toBeNull();
    f.bridge.stop();
  });

  it("posts, makes a Task and drops one through the host", async () => {
    const calls: string[] = [];
    const f = make(calls);
    await f.pair();
    await presence(f, { caps, pond: "proj-room" });
    expect((await act(f, { op: "room-post", text: " ship it " })).status).toBe("sent");
    expect((await act(f, { op: "room-task", messageId: "p1" })).status).toBe("sent");
    expect((await act(f, { op: "room-drop", taskId: "task:abc" })).status).toBe("sent");
    expect(calls).toEqual(["post:ship it", "task:p1", "drop:task:abc"]);
    f.bridge.stop();
  });

  it("refuses an empty or long message, extra keys, an unknown pond and the host's own refusal", async () => {
    const calls: string[] = [];
    const f = make(calls, "nope");
    await f.pair();
    await presence(f, { caps, pond: "proj-room" });
    expect((await act(f, { op: "room-post", text: "   " })).status).toBe("refused");
    expect((await act(f, { op: "room-post", text: "x".repeat(501) })).status).toBe("refused");
    expect((await act(f, { op: "room-post", text: "hi", messageId: "p1" })).status).toBe("refused");
    expect((await act(f, { op: "room-task", messageId: "p1", text: "hi" })).status).toBe("refused");
    expect((await act(f, { op: "room-post", text: "hi", pondId: "other" })).status).toBe("refused");
    expect((await act(f, { op: "hide", pondId: "proj-room", hidden: true, messageId: "p1" })).status).toBe("refused");
    expect((await act(f, { op: "room-task", messageId: "p1" })).status).toBe("refused");
    expect(calls).toEqual([]);
    f.bridge.stop();
  });
});
