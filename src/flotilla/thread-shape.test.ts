import { describe, expect, it } from "vitest";

import { readCommand, readMemberAct, readThread } from "./types.js";

const base = {
  id: "t1",
  title: "Fix login",
  starter: "m1",
  starterName: "Sibhi",
  nest: "mac",
  agent: "claude",
  model: "m",
  state: "idle",
  private: false,
  mode: "shared",
  updatedAt: 1,
};

describe("a thread document's workspace, branch and participants", () => {
  it("decodes a thread written before they existed", () => {
    const t = readThread(base)!;
    expect(t).not.toBeNull();
    expect(t.workspace).toBeUndefined();
    expect(t.branch).toBeUndefined();
    expect(t.participants).toBeUndefined();
  });

  it("reads them when present, newest first, dropping malformed entries", () => {
    const t = readThread({
      ...base,
      workspace: "ushuaia",
      branch: "feat/x",
      participants: [
        { memberId: "m1", name: "Sibhi", lastAt: "2026-11-01T10:00:00.000Z" },
        { memberId: "m2", name: "Aarav", lastAt: "2026-11-02T10:00:00.000Z" },
        { memberId: 5, name: "bad", lastAt: "x" },
      ],
    })!;
    expect(t).toMatchObject({ workspace: "ushuaia", branch: "feat/x" });
    expect(t.participants!.map((p) => p.name)).toEqual(["Aarav", "Sibhi"]);
  });

  it("ignores wrongly typed values rather than refusing the thread", () => {
    const t = readThread({ ...base, workspace: 3, branch: {}, participants: "no" })!;
    expect(t.workspace).toBeUndefined();
    expect(t.participants).toBeUndefined();
  });
});

describe("a thread document's duckName and open (08.4b)", () => {
  it("reads a thread written before they existed as before", () => {
    const t = readThread(base)!;
    expect(t.duckName).toBeUndefined();
    expect(t.open).toBeUndefined();
  });

  it("reads them when present, and ignores wrongly typed values", () => {
    expect(readThread({ ...base, duckName: "Kiwi", open: false })).toMatchObject({ duckName: "Kiwi", open: false });
    const t = readThread({ ...base, duckName: 3, open: "no" })!;
    expect(t.duckName).toBeUndefined();
    expect(t.open).toBeUndefined();
  });
});

describe("an optional idempotency key on a command and on a Member's ask (21.6a)", () => {
  const valid = {
    id: "c1",
    kind: "message",
    threadId: "t1",
    issuedAt: 1,
    expiresAt: 2,
    nonce: "n-12345678",
    text: "hi",
  };

  it("keeps a valid key", () => {
    expect(readCommand({ ...valid, key: "k-12345678" })?.key).toBe("k-12345678");
  });
  it("drops an invalid key but still reads the command", () => {
    for (const key of ["k".repeat(200), "short", "has space in it", 42, null]) {
      const cmd = readCommand({ ...valid, key });
      expect(cmd?.id).toBe("c1");
      expect(cmd).not.toHaveProperty("key");
    }
  });
  it("reads a command with no key", () => {
    expect(readCommand(valid)).not.toHaveProperty("key");
  });
  it("carries the key on every kind of ask and drops a bad one", () => {
    const key = "act-key-0001";
    expect(readMemberAct({ leave: true, key })).toEqual({ leave: true, key });
    expect(readMemberAct({ removeDevice: "d1", key })).toEqual({ removeDevice: "d1", key });
    const start = { requestId: "r1", text: "go", agent: "claude", model: "m" };
    expect(readMemberAct({ start, key })).toMatchObject({ key, start: { requestId: "r1" } });
    expect(readMemberAct({ leave: true, key: "x" })).toEqual({ leave: true });
    expect(readMemberAct({ start })).not.toHaveProperty("key");
  });
});
