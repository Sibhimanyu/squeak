// Room v3 "while you were away": the daemon words and orders the list; the Owner's and a Member's readers feed the same rule.
import { describe, expect, it } from "vitest";

import { buildAway, memberAway, type AwayCardFact } from "./room-away.js";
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
