// Room v3 "while you were away": the daemon words and orders the list; the Owner's and a Member's readers feed the same rule.
import { describe, expect, it } from "vitest";

import { buildAway, memberAway, messagesLine, ownerAway, readSince, type AwayCardFact } from "./room-away.js";
import type { RoomTaskItem } from "./room-task-types.js";
import type { RoomView } from "./room-view.js";
import { NativeStore } from "./store.js";
import type { RoomDoc, RoomTaskDoc } from "../shared/room-documents.js";

const card = (over: Partial<AwayCardFact> & { id: string }): AwayCardFact => ({
  title: `Job ${over.id}`,
  status: "done",
  duckName: "Pip",
  postId: `p-${over.id}`,
  changedAt: 1000,
  ...over,
});

describe("buildAway", () => {
  it("is empty when nothing needs the person and nothing happened after the marker", () => {
    expect(
      buildAway({
        since: 5000,
        cards: [card({ id: "a", changedAt: 4000 })],
        posts: [{ id: "x", authorName: "Asha", at: 4000 }],
      }),
    ).toEqual({
      since: 5000,
      items: [],
    });
  });

  it("orders needs-you first, then landed and failed newest first, then one messages line", () => {
    const away = buildAway({
      since: 1000,
      cards: [
        card({ id: "landed-old", changedAt: 2000, outcome: "PR #214 merged", title: "Fix the footer cutoff" }),
        card({
          id: "failed",
          status: "failed",
          changedAt: 3000,
          outcome: "Failed: Publishing the appcast",
          title: "Release 0.2.55",
        }),
        card({
          id: "ask",
          status: "asking",
          changedAt: 1500,
          ask: { kind: "approval", text: "Run a command" },
          title: "notarising 0.2.55",
        }),
        card({
          id: "ask2",
          status: "asking",
          changedAt: 1600,
          ask: { kind: "question", text: "Wait for #214?" },
          title: "Merge order",
        }),
        card({ id: "quiet", status: "working", changedAt: 9000 }),
      ],
      posts: [
        { id: "m1", authorName: "Asha", at: 2500 },
        { id: "m2", authorName: "Dev", at: 2600 },
        { id: "m3", authorName: "Asha", at: 2700 },
        { id: "old", authorName: "Zed", at: 500 },
      ],
    });
    expect(away.items.map((i) => [i.kind, i.id])).toEqual([
      ["needs-you", "need:ask2"],
      ["needs-you", "need:ask"],
      ["failed", "failed:failed"],
      ["landed", "landed:landed-old"],
      ["messages", "messages"],
    ]);
    expect(away.items.map((i) => i.text)).toEqual([
      "Pip has a question · Merge order",
      "Pip needs your OK to run a command · notarising 0.2.55",
      "Release 0.2.55 · Failed: Publishing the appcast",
      "Fix the footer cutoff · PR #214 merged",
      "Asha and Dev posted 3 messages",
    ]);
    expect(away.items[0]).toMatchObject({ cardId: "ask2", postId: "p-ask2" });
    expect(away.items.at(-1)).toMatchObject({ postId: "m1" });
  });

  it("a needs-you item stays whenever it was asked (it needs the person now)", () => {
    const away = buildAway({
      since: 9000,
      cards: [card({ id: "a", status: "asking", changedAt: 1, ask: { kind: "approval", text: "Edit Footer.swift" } })],
      posts: [],
    });
    expect(away.items).toHaveLength(1);
  });

  it("words the messages line without a topic", () => {
    const post = (authorName: string) => ({ id: authorName, authorName, at: 1 });
    expect(messagesLine([post("Asha")])).toBe("Asha posted 1 message");
    expect(messagesLine([post("Asha"), post("Dev"), post("Pip")])).toBe("Asha, Dev and 1 other posted 3 messages");
    expect(messagesLine([post("Asha"), post("Dev"), post("Pip"), post("Bean")])).toBe(
      "Asha, Dev and 2 others posted 4 messages",
    );
  });
});

/**
 * The Room as `ownerAway` reads it, for the tests of its wording: the stored posts and the Tasks given. That the real
 * `RoomView` serves the right Tasks and posts is tested in `room-view.test.ts`.
 */
const viewOf = (store: NativeStore, tasks: RoomTaskItem[] = []): Pick<RoomView, "read"> => ({
  read: (projectId, opts) => ({
    rows: store.roomPosts(projectId, { since: opts?.since ?? 0, limit: opts?.limit ?? 1_000_000 }),
    tasks,
    latestSeq: store.latestRoomSeq(projectId),
    window: { from: 0, to: Infinity },
    hasOlder: false,
  }),
});

describe("the Owner's away", () => {
  function pond() {
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "app", rootPath: "/tmp/app", defaultBranch: "main", kind: "folder" });
    const post = (text: string, at: number, authorId = "dev", kind: "person" | "agent" = "person") =>
      store.addRoomPost({
        projectId: project.id,
        id: `post-${at}`,
        authorKind: kind,
        authorId,
        authorName: authorId === "owner" ? "Sam" : "Dev",
        kind: "message",
        level: "room",
        text,
        sessionId: null,
        toSessionId: null,
        at,
      });
    return { store, project, post };
  }

  it("has nothing to say with no marker, and the posts after the marker's own time after one", () => {
    const { store, project, post } = pond();
    const first = post("one", 1000);
    post("two", 2000);
    post("mine", 2500, "owner");
    post("three", 3000);
    expect(ownerAway({ store, view: viewOf(store) }, project.id).items).toEqual([]);
    store.advanceRoomMarker(project.id, "read", first.seq);
    expect(readSince(store, project.id)).toBe(1000);
    const away = ownerAway({ store, view: viewOf(store) }, project.id);
    expect(away).toMatchObject({
      since: 1000,
      items: [{ kind: "messages", text: "Dev posted 2 messages", postId: "post-2000" }],
    });
  });

  it("reads the work cards of the Tasks", () => {
    const { store, project } = pond();
    const item = {
      id: "t1",
      updatedAt: 5000,
      card: {
        id: "t1",
        title: "Fix it",
        status: "done",
        postId: "p1",
        outcome: "PR #9 merged",
        duck: { duckId: "d", name: "Pip", sessionId: "s1" },
      },
    } as unknown as RoomTaskItem;
    const away = ownerAway({ store, view: viewOf(store, [item]) }, project.id, 1000);
    expect(away.items).toEqual([
      { id: "landed:t1", kind: "landed", text: "Fix it · PR #9 merged", cardId: "t1", sessionId: "s1", postId: "p1" },
    ]);
  });
});

describe("a Member's away", () => {
  const task = (over: Partial<RoomTaskDoc>): RoomTaskDoc =>
    ({
      v: 1,
      id: "t",
      messageId: "p",
      title: "Fix it",
      text: "Fix it",
      state: "working",
      createdAt: 1,
      updatedAt: 3000,
      ...over,
    }) as RoomTaskDoc;
  const post = (id: string, name: string, authorId: string, at: number): RoomDoc =>
    ({
      v: 1,
      seq: at,
      id,
      author: { kind: "person", id: authorId, name },
      kind: "message",
      level: "room",
      text: "hi",
      at,
    }) as RoomDoc;

  it("lists landed, stopped and needs-you Tasks and the others' messages, never their own", () => {
    const away = memberAway(
      {
        tasks: [
          task({ id: "done", state: "done", title: "Shipped it", updatedAt: 4000 }),
          task({ id: "stop", state: "blocked", title: "Stuck", updatedAt: 3500 }),
          task({
            id: "need",
            state: "working",
            title: "Needy",
            needsYou: { reason: "Pip failed 3 times on this Task", at: 1 },
          }),
          task({ id: "old", state: "done", updatedAt: 100 }),
        ],
        posts: [post("a", "Asha", "asha", 2000), post("me", "Me", "me-device", 2100), post("b", "Dev", "dev", 2200)],
      },
      1000,
      "me-device",
    );
    expect(away.items.map((i) => i.text)).toEqual([
      "Needy needs you · Pip failed 3 times on this Task",
      "Shipped it · Done",
      "Stuck · Stopped before it finished",
      "Asha and Dev posted 2 messages",
    ]);
    expect(buildAway({ since: 1, cards: [], posts: [] }).items).toEqual([]);
    expect(memberAway({ tasks: [], posts: [] }, 1, "me").items).toEqual([]);
  });
});

describe("a Member's away with work cards", () => {
  const doc = (id: string, card: Record<string, unknown>): RoomTaskDoc =>
    ({
      v: 1,
      id,
      messageId: `m-${id}`,
      title: `Job ${id}`,
      text: "t",
      state: "working",
      createdAt: 1,
      updatedAt: 3000,
      card: {
        id,
        postId: `post-${id}`,
        title: `Job ${id}`,
        askedBy: { kind: "person", id: "a", name: "Asha" },
        duck: { duckId: "d1", name: "Pip", sessionId: "" },
        status: "working",
        stepCount: 2,
        files: [],
        startedAt: 1,
        decisions: [],
        version: 3,
        settled: false,
        ...card,
      },
    }) as RoomTaskDoc;

  it("names the real Duck, carries an open question's request and action, and words landed and failed outcomes", () => {
    const away = memberAway(
      {
        tasks: [
          doc("q", {
            status: "asking",
            moment: { kind: "question", requestId: "req-1", text: "Which port?", options: ["3000"], freeText: false },
          }),
          doc("ok", {
            status: "asking",
            moment: { kind: "approval", requestId: "req-2", text: "Run swift test", command: "swift test" },
          }),
          doc("done", { status: "done", outcome: "PR #9 merged", settled: true }),
          doc("bad", { status: "failed", outcome: "Failed: Publishing the appcast" }),
        ],
        posts: [],
      },
      1000,
      "me",
    );
    const by = Object.fromEntries(away.items.map((i) => [i.id, i]));
    expect(by["need:q"]).toMatchObject({
      text: "Pip has a question · Job q",
      requestId: "req-1",
      action: "answer",
      cardId: "q",
      postId: "post-q",
    });
    expect(by["need:q"]).not.toHaveProperty("sessionId");
    expect(by["need:ok"]).toMatchObject({
      text: "Pip needs your OK to run swift test · Job ok",
      requestId: "req-2",
      action: "allow",
    });
    expect(by["landed:done"]?.text).toBe("Job done · PR #9 merged");
    expect(by["failed:bad"]?.text).toBe("Job bad · Failed: Publishing the appcast");
    expect(by["landed:done"]).not.toHaveProperty("requestId");
  });

  it("keeps the old fallback for a Task with no card", () => {
    const old = {
      v: 1,
      id: "x",
      messageId: "p",
      title: "Old",
      text: "t",
      state: "done",
      createdAt: 1,
      updatedAt: 3000,
    } as RoomTaskDoc;
    expect(memberAway({ tasks: [old], posts: [] }, 1000, "me").items.map((i) => i.text)).toEqual(["Old · Done"]);
  });
});
