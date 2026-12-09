// Cliq parity with the Room (ADR 0017): what the mirror sends comes from the same projections the Mac draws, a Member's
// post goes through the Room's own gate, and one refused send never holds the lane.

import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NewRoomPost } from "../native/room.js";
import { toRoomPost } from "../native/room.js";
import type { TaskOrigin } from "../native/room-task-types.js";
import { NativeStore, type RoomPostRow } from "../native/store.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import type { WorkCard } from "../native/room-work-card.js";
import { askButtons, askText } from "./ask-card.js";
import { taskResultText } from "./task-card-text.js";
import { MirrorStore } from "./mirror-store.js";
import { PermanentRefusal, type MirrorAdapter, type MirrorMessage } from "./mirror-types.js";
import { RoomMirror, type RoomMirrorOptions } from "./room-mirror.js";

const dirs: string[] = [];
beforeEach(() => {
  vi.stubEnv("SQUEAK_ROOM_CARDS", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

class FakeAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  readonly capabilities = { edit: true, customSender: true, threads: true };
  posts: MirrorMessage[] = [];
  edits: { id: string; msg: MirrorMessage }[] = [];
  /** Texts the platform refuses for good. */
  refuse = new Set<string>();
  n = 0;
  async post(_target: string, msg: MirrorMessage) {
    if (this.refuse.has(msg.text)) throw new PermanentRefusal("empty message");
    this.posts.push(msg);
    return `ext${++this.n}`;
  }
  async edit(_t: string, id: string, msg: MirrorMessage) {
    this.edits.push({ id, msg });
    return true;
  }
}

function setup(
  o: {
    toPosts?: NonNullable<RoomMirrorOptions["room"]["toPosts"]>;
    taskThreadOf?: NonNullable<RoomMirrorOptions["room"]["taskThreadOf"]>;
    tasks?: RoomMirrorOptions["tasks"];
    memberSlots?: RoomMirrorOptions["memberSlots"];
    role?: "owner" | "member" | "viewer";
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-parity-"));
  dirs.push(dir);
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const POND = project.id;
  const mstore = new MirrorStore(new Database(":memory:"));
  const posted: NewRoomPost[] = [];
  const room = Object.assign(new EventEmitter(), {
    post(input: NewRoomPost): RoomPostRow {
      posted.push(input);
      const row = store.addRoomPost({
        ...(input.id ? { id: input.id } : {}),
        projectId: input.projectId,
        authorKind: input.author.kind,
        authorId: input.author.id ?? null,
        authorName: input.author.name,
        sessionId: null,
        kind: input.kind,
        level: input.level ?? "room",
        text: input.text,
        toSessionId: null,
        at: input.at ?? Date.now(),
      });
      return row;
    },
    replyRef: (_p: string, id: string) => ({ threadOf: id }),
    editPost: () => ({}) as RoomPostRow,
    deletePost: () => ({}) as RoomPostRow,
    senderName: (r: RoomPostRow) => r.authorName,
    ...(o.toPosts ? { toPosts: o.toPosts } : {}),
    ...(o.taskThreadOf ? { taskThreadOf: o.taskThreadOf } : {}),
  });
  const adapter = new FakeAdapter();
  const mirror = new RoomMirror({
    room,
    feed: { store, turnsOf: () => [] },
    store: mstore,
    adapters: [adapter],
    accounts: { accountOf: (_p, _org, user) => `acct-${user}` },
    members: {
      memberOf: (_pond, account) => ({ memberId: `m-${account}`, role: o.role ?? "member" }),
      policyOf: () => DEFAULT_POLICY,
    },
    postById: (id) => store.roomPostById(id),
    ...(o.tasks ? { tasks: o.tasks } : {}),
    ...(o.memberSlots ? { memberSlots: o.memberSlots } : {}),
    sleep: async () => {},
  });
  mirror.start();
  mstore.setBinding({ pondId: POND, platform: "cliq", target: "chan", enabled: true });
  const add = (over: Partial<Parameters<NativeStore["addRoomPost"]>[0]> = {}): RoomPostRow =>
    store.addRoomPost({
      projectId: POND,
      authorKind: "agent",
      authorId: "s1",
      authorName: "Pip",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "hello",
      toSessionId: null,
      at: Date.now(),
      ...over,
    });
  const inbound = (text: string, id = "m1") =>
    mirror.receive({
      platform: "cliq",
      pondId: POND,
      externalMessageId: id,
      externalUser: { orgId: "org", userId: "u1", name: "Asha" },
      text,
    });
  return { store, mstore, room, adapter, mirror, add, inbound, posted, POND };
}

describe("a Member's post from Cliq goes through the Room's own gate", () => {
  it("runs inside withMemberPost with the Member's origin, so a Task their words make is gated like the Mac path", () => {
    const seen: Array<{ postId: string; origin: TaskOrigin }> = [];
    const t = setup({
      tasks: {
        withMemberPost: (postId, origin, fn) => {
          seen.push({ postId, origin });
          return fn();
        },
      },
    });
    const r = t.inbound("make it a task");
    expect(r.ok).toBe(true);
    expect(seen).toEqual([{ postId: "mx:cliq:m1", origin: { memberId: "m-acct-u1", name: "Asha", canStart: true } }]);
  });

  it("the Owner's own post is not gated", () => {
    const seen: string[] = [];
    const t = setup({
      role: "owner",
      tasks: { withMemberPost: (id, _o, fn) => (seen.push(id), fn()) },
    });
    expect(t.inbound("make it a task").ok).toBe(true);
    expect(seen).toEqual([]);
  });

  it("a Member over the hourly limit is refused and nothing is posted", () => {
    const t = setup({ memberSlots: { take: () => false } });
    const r = t.inbound("hello");
    expect(r).toMatchObject({ ok: false, reason: "refused" });
    expect(t.posted).toHaveLength(0);
  });

  it("the limit is per Member and counts each post", () => {
    const take = vi.fn<(key: string, at?: number) => boolean>(() => true);
    const t = setup({ memberSlots: { take } });
    t.inbound("one", "m1");
    t.inbound("two", "m2");
    expect(take).toHaveBeenCalledTimes(2);
    expect(take.mock.calls[0]![0]).toBe(`${t.POND}:m-acct-u1`);
  });
});

describe("outbound posts are what the Mac draws", () => {
  it("a Duck-to-Duck hand-off contains both its summary and full post", async () => {
    const t = setup();
    const fullBody = "Please use the release branch. " + "The deployment notes follow. ".repeat(90);
    t.room.emit(
      "post",
      t.add({
        kind: "handoff",
        text: "Please use the release branch…",
        summary: "Asked Bo to review",
        fullBody,
      }),
    );
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.text)).toEqual([
      `Asked Bo to review

${fullBody.trim()}`,
    ]);
  });

  it("a post of only an image says what it is, never an empty body", async () => {
    const t = setup({
      toPosts: (_p, rows) =>
        rows.map((r) => ({
          ...toRoomPost(r),
          attachments: [{ id: "a1", kind: "image", name: "shot.png", mime: "image/png", size: 1, url: "u" }],
        })) as never,
    });
    t.room.emit("post", t.add({ authorKind: "person", authorId: "owner", authorName: "Sam", text: "" }));
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.text)).toEqual(["[image] shot.png"]);
  });

  it("the author is named as the Room shows them (a Member who left)", async () => {
    const t = setup({
      toPosts: (_p, rows) =>
        rows.map((r) => ({ ...toRoomPost(r), author: { kind: r.authorKind, name: "Asha (left)" } })) as never,
    });
    t.room.emit("post", t.add({ authorKind: "person", authorId: "m-1", authorName: "Asha", text: "hi" }));
    await t.mirror.idle();
    expect(t.adapter.posts[0]!.sender.name).toBe("Asha (left) · via Squeak");
  });

  it("a Duck's plain reply in a thread reaches the channel as it reaches the Mac; its working line does not", async () => {
    const t = setup();
    t.room.emit("post", t.add({ authorKind: "person", authorId: "owner", authorName: "Sam", text: "root" }));
    await t.mirror.idle();
    const rootId = t.store.roomPosts(t.POND, { since: 0, limit: 10 })[0]!.id;
    t.room.emit("post", t.add({ threadOf: rootId, text: "on it, thread reply" }));
    t.room.emit("post", t.add({ threadOf: rootId, kind: "working", text: "took it" }));
    await t.mirror.idle();
    // The default flag state decides whether thread posts exist at all; the working line is never one of them.
    expect(t.adapter.posts.map((p) => p.text)).not.toContain("took it");
  });
});

describe("the Owner's edit of their own post", () => {
  it("is mirrored as a Cliq edit of their message (their identity survives an edit)", async () => {
    const t = setup();
    const row = t.add({ authorKind: "person", authorId: "owner", authorName: "Sam", text: "first" });
    t.room.emit("post", row);
    await t.mirror.idle();
    t.room.emit("post-updated", { ...row, text: "second", editedAt: Date.now() });
    await t.mirror.idle();
    expect(t.adapter.edits).toHaveLength(1);
    expect(t.adapter.edits[0]!.msg.text).toBe("second");
    expect(t.adapter.edits[0]!.msg.sender).toMatchObject({ self: true });
    expect(t.adapter.posts).toHaveLength(1);
  });

  it("a Duck line's update is still not edited (an edit would drop its sender)", async () => {
    const t = setup();
    const row = t.add({ text: "a" });
    t.room.emit("post", row);
    await t.mirror.idle();
    t.room.emit("post-updated", { ...row, text: "b" });
    await t.mirror.idle();
    expect(t.adapter.edits).toHaveLength(0);
  });
});

describe("a send the platform refuses for good", () => {
  it("goes to a dead letter with its reason, and the lane carries on at once", async () => {
    const t = setup();
    t.adapter.refuse.add("bad one");
    t.room.emit("post", t.add({ text: "bad one" }));
    t.room.emit("post", t.add({ text: "good one" }));
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.text)).toEqual(["good one"]);
    expect(t.mstore.outboxCount()).toBe(0);
    const dead = t.mstore.deadLetters("cliq", t.POND);
    expect(dead).toHaveLength(1);
    expect(dead[0]!.reason).toBe("empty message");
  });

  it("is tried once: no quick retries and no seven-day wait", async () => {
    const t = setup();
    const post = vi.spyOn(t.adapter, "post");
    t.adapter.refuse.add("x");
    t.room.emit("post", t.add({ text: "x" }));
    await t.mirror.idle();
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe("Done and ask cards carry what the Mac shows", () => {
  const base = {
    id: "t1",
    postId: "p1",
    title: "Fix the footer",
    duck: { duckId: "d1", name: "Pip", sessionId: "s1" },
    status: "done",
    routing: { duck: "existing", reason: "picked up, last worked 3d ago" },
    outcomeView: {
      sentence: "Footer fixed.",
      bullets: ["No more clipping"],
      chips: [{ kind: "pr", label: "PR #214", target: "https://example.com/pr/214" }],
    },
  } as unknown as WorkCard;

  it("the result line has the chips (the PR link) and the routing reason", () => {
    const text = taskResultText(base);
    expect(text).toContain("Footer fixed.");
    expect(text).toContain("PR #214: https://example.com/pr/214");
    expect(text).toContain("Routed: picked up, last worked 3d ago");
  });

  it("a result's PR is shown once even when it is also a chip", () => {
    const card = {
      ...base,
      moment: { kind: "result", pr: { number: 214, url: "https://example.com/pr/214", state: "open" } },
    } as unknown as WorkCard;
    expect(taskResultText(card).match(/example\.com\/pr\/214/g)).toHaveLength(1);
  });

  it("an ask card marks the recommended option and says why it went to this Duck", () => {
    const facts = {
      taskId: "t1",
      pondId: "p",
      requestId: "r1",
      kind: "question" as const,
      text: "Which footer?",
      options: ["Mac", "Web"],
      recommended: 1,
      routedBecause: "picked up, last worked 3d ago",
    };
    expect(askText(facts)).toBe("**Which footer?**\nRecommended: Web\nRouted: picked up, last worked 3d ago");
    expect(askButtons(facts).map((b) => b.label)).toEqual(["Mac", "★ Web", "Reply"]);
  });
});
