import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { BridgeError, type BridgeOp, type BridgeResult } from "../cliq/cliq-bridge.js";
import { CliqMirrorAdapter, cliqTarget } from "../cliq/cliq-mirror-adapter.js";
import { canonicalMessageId } from "../cliq/inbox.js";
import { Room } from "../native/room.js";
import type { WorkCard } from "../native/room-work-card.js";
import { NativeStore } from "../native/store.js";
import type { Change } from "../native/work-state/index.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import { MirrorStore } from "./mirror-store.js";
import { reconcileOutbound } from "./outbound-reconcile.js";
import { RoomMirror } from "./room-mirror.js";

interface CliqPost {
  text: string;
  sender: string;
  thread: string | undefined;
  quote: string | null;
  at: number;
}

function rig() {
  vi.stubEnv("SQUEAK_ROOM_POST_THREADS", "on");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-delivery-"));
  const native = new NativeStore(":memory:");
  const pond = native.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store: native, attachmentsDir: dir, deliver: async () => {} });
  const store = new MirrorStore(native.sharedDb());
  store.setBinding({ pondId: pond.id, platform: "cliq", target: cliqTarget("pond", "CT_1"), enabled: true });
  const channel = new Map<string, CliqPost>();
  let gate: Promise<void> | undefined;
  let offlineText: string | undefined;
  let refuseQuote = false;
  let loseNextAnswer = false;
  let n = 0;
  const watchers = new Set<(c: Change) => void>();
  let work: WorkCard | null = null;
  const adapter = new CliqMirrorAdapter({
    bridge: {
      async run(op: BridgeOp, fields: Record<string, string> = {}): Promise<BridgeResult> {
        if (op === "send") {
          await gate;
          if (refuseQuote && fields.replyTo) throw new BridgeError("Cliq refused the quoted post");
          if (offlineText && fields.text?.includes(offlineText)) throw new BridgeError("Service unavailable");
          const at = Date.now();
          const id = `${at}_${++n}`;
          channel.set(id, {
            text: fields.text!,
            sender: fields.name ?? (fields.asUser ? "Owner" : "Squeak"),
            thread: canonicalMessageId(fields.thread) ?? undefined,
            quote: canonicalMessageId(fields.replyTo),
            at,
          });
          if (loseNextAnswer) {
            loseNextAnswer = false;
            throw new BridgeError("Cliq did not answer in time", { answerLost: true });
          }
          return { ok: true, rest: true, messageId: id };
        }
        const id = canonicalMessageId(fields.messageId);
        if (op === "edit" && id) {
          const current = channel.get(id);
          if (!current) throw new BridgeError("Cliq refused the edit: message_not_found");
          channel.set(id, { ...current, text: fields.text! });
          return { ok: true };
        }
        if (op === "delete" && id) {
          channel.delete(id);
          return { ok: true };
        }
        if (op === "history") {
          return {
            ok: true,
            history: [...channel].map(([id, item]) => ({
              id,
              time: String(item.at),
              text: item.text.slice(0, 500),
              senderId: "",
              senderName: item.sender,
              senderType: "",
              chatType: "",
              parentMessageId: item.thread ?? "",
            })),
          };
        }
        return { ok: true };
      },
      async batch() {
        throw new Error("not used here");
      },
    },
  });
  const mirror = new RoomMirror({
    room,
    store,
    adapters: [adapter],
    feed: { store: native, turnsOf: (id) => room.turnsOf(id) },
    postById: (id) => native.roomPostById(id),
    accounts: { accountOf: () => null },
    members: { memberOf: () => null, policyOf: () => DEFAULT_POLICY },
    taskCards: {
      watch: (fn) => {
        watchers.add(fn);
        return () => watchers.delete(fn);
      },
      card: () => work,
    },
    sleep: async () => {},
  });
  const stop = mirror.start();
  const put = (text: string) => room.personPost(pond.id, text);
  // Existing Room rows can exceed the current composer limit. Exercise their projection and the same post/update events.
  const putLong = (text: string) => {
    const row = native.addRoomPost({
      projectId: pond.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Owner",
      sessionId: null,
      kind: "message",
      level: "room",
      text,
      toSessionId: null,
      at: Date.now(),
    });
    room.emit("post", row);
    return row;
  };
  return {
    pond,
    room,
    native,
    channel,
    store,
    mirror,
    put,
    putLong,
    blockSend: (pending: Promise<void>) => {
      gate = pending;
    },
    disableQuotes: () => {
      refuseQuote = true;
    },
    loseNextAnswer: () => {
      loseNextAnswer = true;
    },
    failPart: (text: string) => {
      offlineText = text;
    },
    updateWork: (card: WorkCard) => {
      work = card;
      for (const watcher of watchers) watcher({ kind: "task", pond: pond.id, id: card.id, version: card.version });
    },
    reconcile: () =>
      reconcileOutbound({
        platform: "cliq",
        store,
        mirror,
        postsInPond: (id) => native.roomPosts(id, { limit: 100 }),
      }),
    close: () => {
      stop();
      native.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const owner = { kind: "person", id: "owner" } as const;
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
function setup() {
  const t = rig();
  cleanups.push(t.close);
  return t;
}

describe("outbound delivery in Cliq", () => {
  it("sends an @Duck post once when the real Room's automatic reaction lands during the send", async () => {
    const t = setup();
    const session = t.native.createSession({
      cwd: t.pond.rootPath,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Pip",
    });
    const duck = t.native.createDuck({ projectId: t.pond.id, name: "Pip" });
    t.native.attachSessionToDuck(duck.id, session.id);
    let release!: () => void;
    t.blockSend(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const text = "@Pip could you look at this?";
    const post = t.put(text);
    expect(t.native.postReactions([post.id]).get(post.id)).toMatchObject({ "👀": [duck.id] });
    release();
    await t.mirror.idle();
    expect([...t.channel.values()].map((item) => item.text)).toEqual([text]);
  });

  it("a post whose answer was lost is not posted again: the delivery check finds it in the history and adopts its id", async () => {
    const t = setup();
    t.loseNextAnswer();
    const post = t.put("it landed but nobody told us");
    await t.mirror.idle();
    expect(t.channel.size).toBe(1);
    expect(t.store.externalIdOf("cliq", t.pond.id, post.id)).toBeNull();
    t.reconcile();
    await t.mirror.idle();
    expect(t.channel.size).toBe(1);
    expect(t.store.externalIdOf("cliq", t.pond.id, post.id)).toBe([...t.channel.keys()][0]);
  });

  it("reconciles a mapped stale post, a lost edit and a missing post without duplicating their peers", async () => {
    const t = setup();
    const stale = t.put("authoritative text");
    const changed = t.put("before the Room edit");
    const missing = t.put("put this back");
    await t.mirror.idle();
    const idOf = (postId: string) => t.store.externalIdOf("cliq", t.pond.id, postId)!;
    const staleId = idOf(stale.id);
    const changedId = idOf(changed.id);
    const missingId = idOf(missing.id);
    t.channel.get(staleId)!.text = "altered in Cliq";
    t.native.editRoomPost(changed.id, "after the Room edit", Date.now());
    t.channel.delete(missingId);

    t.reconcile();
    await t.mirror.idle();
    t.reconcile();
    await t.mirror.idle();
    expect(t.channel.get(staleId)?.text).toBe("authoritative text");
    expect(t.channel.get(changedId)?.text).toBe("after the Room edit");
    expect(idOf(missing.id)).not.toBe(missingId);
    expect(t.channel.get(idOf(missing.id))?.text).toBe("put this back");
    expect(t.channel.size).toBe(3);
  });

  it("edits and deletes each part of one long Room post", async () => {
    const t = setup();
    const post = t.putLong("A".repeat(9000));
    await t.mirror.idle();
    const ids = [...t.channel.keys()];
    expect(ids).toHaveLength(3);
    t.native.editRoomPost(post.id, "B".repeat(9000), Date.now());
    t.room.emit("post-updated", t.native.roomPostById(post.id));
    await t.mirror.idle();
    expect([...t.channel.keys()]).toEqual(ids);
    expect([...t.channel.values()].map((p) => p.text).join("")).toBe("B".repeat(9000));
    t.room.deletePost(post.id, owner);
    await t.mirror.idle();
    expect(t.channel.size).toBe(0);
  });

  it("dead-letters an exhausted continuation and leaves the first part and the next post visible", async () => {
    const t = setup();
    t.failPart("tail");
    const head = "A".repeat(4000);
    const post = t.putLong(head + "tail");
    t.put("a later message");
    await t.mirror.idle();
    expect([...t.channel.values()].map((p) => p.text)).toEqual([head, "a later message"]);
    expect(t.store.deadLetters("cliq", t.pond.id)).toEqual([
      expect.objectContaining({
        postId: post.id,
        reason: expect.stringMatching(/Continuation 2.*Service unavailable/),
      }),
    ]);
  });

  it("sends the quoted post's Cliq id with the reply", async () => {
    const t = setup();
    const root = t.put("Original words");
    t.room.personPost(t.pond.id, "Reply to those words", "room", undefined, undefined, undefined, root.id);
    await t.mirror.idle();
    const rootId = t.store.externalIdOf("cliq", t.pond.id, root.id);
    expect([...t.channel.values()].find((p) => p.text === "Reply to those words")).toMatchObject({
      thread: rootId,
      quote: rootId,
    });

    t.disableQuotes();
    t.room.personPost(t.pond.id, "Thread fallback", "room", undefined, undefined, undefined, root.id);
    await t.mirror.idle();
    expect([...t.channel.values()].find((p) => p.text === "Thread fallback")).toMatchObject({
      thread: rootId,
      quote: null,
    });
  });

  it("updates one Squeak progress card no more than once per 30 seconds and sends a distinct Blocked line", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const t = setup();
    const work: WorkCard = {
      id: "task:footers",
      postId: "source",
      title: "Fix the footers",
      askedBy: { kind: "person", id: "owner", name: "Owner" },
      duck: { duckId: "pip", name: "Pip", sessionId: "s1" },
      status: "working",
      stepCount: 1,
      currentStep: "Reading the layout",
      files: [{ path: "footer.tsx", edited: false }],
      ducklings: [{ name: "Bo", state: "running" }],
      startedAt: Date.now(),
      decisions: [],
      version: 1,
      settled: false,
    };
    t.updateWork(work);
    await t.mirror.idle();
    const card = [...t.channel].find(([, p]) => p.sender === "Squeak")!;
    expect(card[1].text).toEqual(expect.stringMatching(/Reading the layout[\s\S]*Bo \(running\)[\s\S]*footer.tsx/));
    t.updateWork({ ...work, version: 2, currentStep: "Running tests" });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(t.channel.get(card[0])?.text).toContain("Reading the layout");
    t.updateWork({
      ...work,
      version: 3,
      status: "failed",
      currentStep: "Waiting on CI",
      ducklings: [{ name: "Bo", state: "done" }],
      need: { kind: "failures", count: 3, reason: "CI is offline" },
    });
    await t.mirror.idle();
    expect([...t.channel.values()].map((p) => p.text)).toContain("Blocked: CI is offline");
    await vi.advanceTimersByTimeAsync(1);
    await t.mirror.idle();
    expect([...t.channel].filter(([, p]) => p.sender === "Squeak").map(([id]) => id)).toEqual([card[0]]);
    expect(t.channel.get(card[0])?.text).toEqual(expect.stringMatching(/Waiting on CI[\s\S]*Bo \(done\)/));
  });
});
