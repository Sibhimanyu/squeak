import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { MirrorStore } from "./mirror-store.js";

describe("MirrorStore threads", () => {
  const make = () => new MirrorStore(new Database(":memory:"));

  it("keeps a thread's root and finds it by root and by the thread's chat", () => {
    const s = make();
    s.setThread("cliq", "p", "root1", "1_1");
    expect(s.threadByRoot("cliq", "p", "root1")).toEqual({
      rootPostId: "root1",
      externalRootId: "1_1",
      threadChatId: null,
    });
    expect(s.threadByChat("cliq", "p", "CT-T-9")).toBeNull();
    s.setThread("cliq", "p", "root1", "1_1", "CT-T-9");
    expect(s.threadByChat("cliq", "p", "CT-T-9")?.rootPostId).toBe("root1");
  });

  it("never forgets a known thread chat when a later call does not have it", () => {
    const s = make();
    s.setThread("cliq", "p", "root1", "1_1", "CT-T-9");
    s.setThread("cliq", "p", "root1", "1_1");
    expect(s.threadByRoot("cliq", "p", "root1")?.threadChatId).toBe("CT-T-9");
  });

  it("keeps threads apart by pond and platform", () => {
    const s = make();
    s.setThread("cliq", "p", "root1", "1_1", "CT-T-9");
    expect(s.threadByChat("cliq", "other", "CT-T-9")).toBeNull();
    expect(s.threadByChat("slack", "p", "CT-T-9")).toBeNull();
  });

  it("lists a pond's newest sent posts first, without the ones that have no id", () => {
    const s = make();
    s.setMessage("cliq", "p", "a", "1_1");
    s.setMessage("cliq", "p", "b", "");
    s.setMessage("cliq", "p", "c", "1_3");
    s.setMessage("cliq", "q", "z", "9_9");
    expect(s.recentMessages("cliq", "p", 10)).toEqual([
      { postId: "c", externalId: "1_3" },
      { postId: "a", externalId: "1_1" },
    ]);
  });
});
