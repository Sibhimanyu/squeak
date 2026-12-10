import { describe, expect, it } from "vitest";

import { readCommand, readThread } from "./types.js";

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
});

describe("a thread document's duckName and open (08.4b)", () => {
  it("reads a thread written before they existed as before", () => {
    const t = readThread(base)!;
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
  it("drops an invalid key but still reads the command", () => {
    for (const key of ["k".repeat(200), "short", "has space in it", 42, null]) {
      const cmd = readCommand({ ...valid, key });
      expect(cmd?.id).toBe("c1");
      expect(cmd).not.toHaveProperty("key");
    }
  });
});
