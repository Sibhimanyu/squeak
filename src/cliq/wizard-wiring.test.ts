import { describe, expect, it, vi } from "vitest";

import { CliqChannel } from "./channel.js";
import { CliqRelayInbox, signCliqBox, type CliqInboxRecord } from "./inbox.js";

const SECRET = "a".repeat(64);

function monitor() {
  return { onPush: vi.fn(() => () => undefined), onQuotaAlert: vi.fn(() => () => undefined), refresh: vi.fn() };
}

function channel(records: CliqInboxRecord[], onSeen: (r: CliqInboxRecord) => boolean, withInbound: boolean) {
  const inbox = { list: vi.fn(async () => records.splice(0)), delete: vi.fn(async () => undefined) };
  const posts: string[] = [];
  const replier = { lastTurnText: vi.fn(() => null), send: vi.fn() };
  const ch = new CliqChannel({
    webhook: { post: vi.fn(async (text: string) => (posts.push(text), null)) },
    monitor: monitor() as never,
    store: { setMute: vi.fn(), clearMute: vi.fn() },
    cards: {
      setCliqCard: vi.fn(),
      getCliqCard: vi.fn(() => null),
      setCliqPending: vi.fn(),
      takeCliqPending: vi.fn(() => null),
    },
    inbound: withInbound
      ? {
          inbox,
          replier: replier as never,
          ownerId: "owner",
          ownerEmail: "owner@example.com",
          hookStatus: () => "",
          ask: null,
          sessions: () => [],
        }
      : null,
    setup: withInbound ? { onSeen } : { onSeen, inbox },
  });
  return { ch, inbox, posts };
}

const rec = (extra: Partial<CliqInboxRecord>): CliqInboxRecord => ({
  id: "1",
  kind: "message",
  arg: "",
  msgid: null,
  body: "hi",
  userId: "someone",
  sentAt: Date.now(),
  ...extra,
});

describe("the setup wizard's ear on the channel", () => {
  it("hears and claims records before any owner exists, and acts on none of them", async () => {
    const seen: string[] = [];
    const t = channel([rec({}), rec({ id: "2", kind: "reply" })], (r) => (seen.push(r.id), true), false);
    await t.ch.pollOnce();
    expect(seen).toEqual(["1", "2"]);
    expect(t.inbox.delete).toHaveBeenCalledTimes(2);
    expect(t.posts).toEqual([]);
  });

  it("with an owner, records setup does not consume still reach the normal paths", async () => {
    const t = channel([rec({ userId: "stranger" })], () => false, true);
    await t.ch.pollOnce();
    expect(t.posts).toEqual([]); // a stranger is ignored as before
  });

  it("a record setup consumes never reaches the owner's card paths", async () => {
    const t = channel([rec({ userId: "owner", body: "radar" })], () => true, true);
    await t.ch.pollOnce();
    expect(t.posts).toEqual([]);
  });
});

describe("the inbox reads who spoke and which piece wrote it", () => {
  it("keeps src, email and surname when the handler sent them, and none when it did not", async () => {
    const make = (box: object) => {
      const text = JSON.stringify(box);
      return { box: text, sig: signCliqBox(SECRET, text), at: 1 };
    };
    const docs = [
      {
        id: "a",
        doc: make({
          kind: "message",
          src: "message",
          body: "hi",
          userid: "7",
          name: "Sibhi",
          lastname: "V",
          email: "ada@example.com",
          orgid: "9",
          sentat: 1,
        }),
      },
      { id: "b", doc: make({ kind: "message", body: "hi", userid: "7", sentat: 2 }) },
    ];
    const inbox = new CliqRelayInbox({
      store: { list: async () => docs.splice(0), delete: async () => undefined },
      relayId: "r".repeat(43),
      secret: SECRET,
      seen: { hasSeenCliqSignature: () => false, markCliqSignatureSeen: () => undefined },
    });
    const [a, b] = await inbox.list();
    expect(a).toMatchObject({ src: "message", email: "ada@example.com", lastName: "V", orgId: "9" });
    expect(b).not.toHaveProperty("src");
    expect(b).not.toHaveProperty("email");
  });
});
