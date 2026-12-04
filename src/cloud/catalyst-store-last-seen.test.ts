import { describe, expect, it, vi } from "vitest";

import { seenField } from "../flotilla/thread-hub.js";
import type { MemberDoc } from "../flotilla/types.js";
import { NativeStore } from "../native/store.js";
import { CatalystStore } from "./catalyst-store.js";

function store(fetch: (url: string, init?: RequestInit) => Promise<Response>, live = true) {
  return new CatalystStore({
    baseUrl: "https://relay.test",
    macKey: "mac-key-mac-key-12345",
    ...(live ? { live: { url: "https://live.test/", deviceId: "d".repeat(32), fetch } } : {}),
    fetch,
  });
}

const answer =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("CatalystStore.memberLastSeen (squeak-live GET /presence)", () => {
  it("is now for a member online, the lapse time for one offline, and nothing for one never seen", async () => {
    const fetch = vi.fn(
      answer({
        members: [
          { userId: "u1", online: true, lastSeen: null },
          { userId: "u2", online: false, lastSeen: 1_700_000_000_000 },
          { userId: "u3", online: false, lastSeen: null },
        ],
      }),
    );
    const s = store(fetch);
    const before = Date.now();
    const rows = (await s.memberLastSeen("pond-1"))!;
    expect(rows.map((r) => r.accountId)).toEqual(["u1", "u2"]);
    expect(rows[0]!.at).toBeGreaterThanOrEqual(before);
    expect(rows[1]).toEqual({ accountId: "u2", at: 1_700_000_000_000 });
    const [url, init] = fetch.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://live.test/presence?pond=pond-1");
    expect((init.headers as Record<string, string>)["x-squeak-mac-key"]).toBe("mac-key-mac-key-12345");
  });

  it("holds the answer for a short while, so a Dashboard reading it often asks once", async () => {
    const fetch = vi.fn(answer({ members: [] }));
    const s = store(fetch);
    await s.memberLastSeen("p");
    await s.memberLastSeen("p");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("is null without squeak-live, on a refusal and on a network failure: never a guess", async () => {
    expect(await store(vi.fn(answer({})), false).memberLastSeen("p")).toBeNull();
    expect(await store(answer({ error: "signin" }, 401)).memberLastSeen("p")).toBeNull();
    expect(
      await store(async () => {
        throw new Error("offline");
      }).memberLastSeen("p"),
    ).toBeNull();
  });
});

describe("seenField", () => {
  const member = (id: string, accountId?: string) => ({ id, accountId }) as unknown as MemberDoc;

  it("is now for this Mac's own member", () => {
    expect(seenField(member("me"), "me", 99, undefined, null, null)).toEqual({ lastSeenAt: 99 });
  });

  it("takes the newest of the live beat, the relay's last-seen for the account, and the last post", () => {
    const rows = [{ accountId: "acct", at: 500 }];
    expect(seenField(member("m", "acct"), "me", 99, 300, rows, 400)).toEqual({ lastSeenAt: 500 });
    expect(seenField(member("m", "acct"), "me", 99, 300, rows, 900)).toEqual({ lastSeenAt: 900 });
    expect(seenField(member("m", "acct"), "me", 99, 700, rows, 400)).toEqual({ lastSeenAt: 700 });
    // A member with no account id matches no relay row.
    expect(seenField(member("m"), "me", 99, undefined, rows, null)).toEqual({});
  });

  it("is absent when nothing says", () => {
    expect(seenField(member("m"), "me", 99, undefined, null, null)).toEqual({});
  });
});

describe("NativeStore.lastPostAtBy", () => {
  it("is the author's newest undeleted post in that pond, and null for someone who never posted", () => {
    const s = new NativeStore(":memory:");
    const a = s.createProject({ name: "a", rootPath: "/tmp/a", defaultBranch: "main", kind: "folder" });
    const b = s.createProject({ name: "b", rootPath: "/tmp/b", defaultBranch: "main", kind: "folder" });
    const post = (projectId: string, authorId: string, at: number) =>
      s.addRoomPost({
        projectId,
        authorKind: "person",
        authorId,
        authorName: authorId,
        sessionId: null,
        kind: "message",
        level: "room",
        text: "hi",
        toSessionId: null,
        at,
      });
    post(a.id, "m1", 100);
    const newest = post(a.id, "m1", 300);
    post(a.id, "m2", 400);
    post(b.id, "m1", 900);
    expect(s.lastPostAtBy(a.id, "m1")).toBe(300);
    s.deleteRoomPost(newest.id);
    expect(s.lastPostAtBy(a.id, "m1")).toBe(100);
    expect(s.lastPostAtBy(a.id, "nobody")).toBeNull();
  });
});
