// `clean-thread-hi-1`: the rows an unmarked thread reply made, and every `fb:` post, leave the feed and the unread count;
// nothing is removed.

import { describe, expect, it } from "vitest";

import { NativeStore } from "./store.js";

function setup() {
  const s = new NativeStore(":memory:");
  const project = s.createProject({ name: "p", rootPath: "/tmp/p-clean", defaultBranch: "main" });
  const post = (id: string, o: Record<string, unknown> = {}) =>
    s.addRoomPost({
      id,
      projectId: project.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Owner",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "Hi",
      toSessionId: null,
      at: 1_000,
      ...o,
    });
  return { s, project, post };
}

describe("clean-thread-hi-1", () => {
  it("hides fb: posts and the echo of a thread reply with its Task; keeps every row; runs once", () => {
    const { s, project, post } = setup();
    post("root", { text: "a plan", authorKind: "agent", authorId: "x", authorName: "Duck" });
    post("reply", { threadOf: "root", at: 2_000 });
    post("ot:chat:t1", { text: "Hi", at: 2_500 });
    post("under-echo", { threadOf: "ot:chat:t1", at: 2_600 });
    post("ot:chat:t9", { text: "Real outside work", at: 9_000_000 });
    post("fb:task:1", { authorKind: "agent", authorId: "x", authorName: "Duck", text: "Done." });
    post("fb:trace:keep", { authorKind: "agent", authorId: "x", authorName: "Duck", text: "trace" });
    for (const [id, messageId] of [
      ["task:echo", "ot:chat:t1"],
      ["task:real", "ot:chat:t9"],
    ] as const) {
      s.saveRoomTask({
        id,
        projectId: project.id,
        messageId,
        data: JSON.stringify({ id, messageId, state: "done", text: "t" }),
        updatedAt: 1,
      });
    }
    expect(s.hideThreadHiRows()).toBe(4);
    const hidden = s.absorbedPostIds(["ot:chat:t1", "ot:chat:t9", "fb:task:1", "fb:trace:keep", "reply", "under-echo"]);
    expect([...hidden].sort()).toEqual(["fb:task:1", "ot:chat:t1", "under-echo"]);
    const data = (id: string) => JSON.parse(s.roomTaskRow(id)!.data) as { hidden?: true };
    expect(data("task:echo").hidden).toBe(true);
    expect(data("task:real").hidden).toBeUndefined();
    expect(s.roomPostById("under-echo")).not.toBeNull();
    expect(s.roomPostById("ot:chat:t1")).not.toBeNull();
    expect(s.roomPostById("fb:task:1")).not.toBeNull();
    expect(s.hideThreadHiRows()).toBe(0);
  });
});
