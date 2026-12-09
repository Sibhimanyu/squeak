import { describe, expect, it, vi } from "vitest";

import { canonicalMessageId, CliqRelayInbox, cliqWireId, signCliqBox } from "./inbox.js";

const SECRET = "a".repeat(64);
const RELAY = "r".repeat(43);

function signed(box: object, secret = SECRET) {
  const text = JSON.stringify(box);
  return { box: text, sig: signCliqBox(secret, text), at: 1 };
}

function setup(docs: Array<{ id: string; doc: { box: string; sig?: string; at?: number } }>) {
  const seen = new Set<string>();
  const store = {
    list: vi.fn<(collection: string) => Promise<typeof docs>>(async () => docs.splice(0)),
    delete: vi.fn<(path: string) => Promise<void>>(async () => undefined),
  };
  const inbox = new CliqRelayInbox({
    store,
    relayId: RELAY,
    secret: SECRET,
    seen: { hasSeenCliqSignature: (sig) => seen.has(sig), markCliqSignatureSeen: (sig) => seen.add(sig) },
  });
  return { inbox, store, seen };
}

describe("cliqWireId", () => {
  it("is the inverse of canonicalMessageId: Cliq's space form, percent-encoded only in a URL", () => {
    for (const raw of ["1796693689711%2061526902127", "1796693689711 61526902127", "1796693689711_61526902127"]) {
      const stored = canonicalMessageId(raw)!;
      expect(stored).toBe("1796693689711_61526902127");
      expect(cliqWireId(stored)).toBe("1796693689711 61526902127");
      expect(encodeURIComponent(cliqWireId(stored))).toBe("1796693689711%2061526902127");
      expect(canonicalMessageId(cliqWireId(stored))).toBe(stored);
    }
  });
});

describe("canonicalMessageId", () => {
  it("reads Cliq's three spellings of one id as the same card", () => {
    expect(canonicalMessageId("1790492118179%2033850494115")).toBe("1790492118179_33850494115");
    expect(canonicalMessageId("1790492118179 33850494115")).toBe("1790492118179_33850494115");
    expect(canonicalMessageId("1790492118179_33850494115")).toBe("1790492118179_33850494115");
    expect(canonicalMessageId("")).toBeNull();
    expect(canonicalMessageId(null)).toBeNull();
  });
});

describe("signCliqBox", () => {
  it('matches Deluge\'s zoho.encryption.hmacsha256(key, data, "hex")', () => {
    // RFC 4231 test case 2.
    expect(signCliqBox("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });
});

describe("CliqRelayInbox", () => {
  it("reads signed records oldest first, from this relay's collection", async () => {
    const t = setup([
      { id: "2", doc: signed({ kind: "button", arg: "pick:A", msgid: "1_2", userid: "7", sentat: 200 }) },
      { id: "1", doc: signed({ kind: "message", body: "radar", userid: 7, sentat: 100 }) },
    ]);
    const records = await t.inbox.list();

    expect(t.store.list).toHaveBeenCalledWith(`cliq/${RELAY}/inbox`);
    expect(records.map((r) => [r.id, r.kind, r.msgid, r.userId, r.sentAt, r.body])).toEqual([
      ["1", "message", null, "7", 100, "radar"],
      ["2", "button", "1_2", "7", 200, ""],
    ]);
  });

  it("returns a backlog in Cliq's send order, a message before its own edit at the same time", async () => {
    const room = { kind: "room", userid: "7", chatid: "CT_1", messageid: "5_1" };
    const t = setup([
      { id: "c", doc: signed({ ...room, body: "third", messageid: "5_3", sentat: 300 }) },
      { id: "b-edit", doc: signed({ ...room, body: "second v2", action: "edited", sentat: 200 }) },
      { id: "a", doc: signed({ ...room, body: "first", sentat: 100 }) },
      { id: "b", doc: signed({ ...room, body: "second", messageid: "5_2", sentat: 200 }) },
    ]);
    const records = await t.inbox.list();
    expect(records.map((r) => r.id)).toEqual(["a", "b", "b-edit", "c"]);
  });

  it("reads an op-seen probe as a harmless record that carries only the operation's name", async () => {
    const t = setup([{ id: "1", doc: signed({ kind: "op-seen", operation: "message_reacted", sentat: 100 }) }]);
    const [probe] = await t.inbox.list();
    expect(probe).toMatchObject({ kind: "op-seen", operation: "message_reacted", body: "", userId: "" });
    expect(probe!.room).toBeUndefined();
  });

  it("reads a thread message's chat type, parent channel and title", async () => {
    const t = setup([
      {
        id: "1",
        doc: signed({
          kind: "room",
          body: "in thread",
          userid: "7",
          chatid: "CT_1-T-9",
          chattype: "thread",
          parentchatid: "CT_1",
          title: "kick off",
          messageid: "5_6",
          sentat: 100,
        }),
      },
      {
        id: "2",
        doc: signed({ kind: "room", body: "plain", userid: "7", chatid: "CT_1", messageid: "5_7", sentat: 101 }),
      },
    ]);
    const [thread, plain] = await t.inbox.list();
    expect(thread!.room).toMatchObject({
      chatId: "CT_1-T-9",
      chatType: "thread",
      parentChatId: "CT_1",
      title: "kick off",
    });
    expect(plain!.room).toMatchObject({ chatId: "CT_1", chatType: "", parentChatId: "", title: "" });
  });

  it("reads an edited or deleted message's action, and none for a new one", async () => {
    const t = setup([
      {
        id: "1",
        doc: signed({
          kind: "room",
          action: "edited",
          body: "b",
          userid: "7",
          chatid: "CT_1",
          messageid: "5_6",
          sentat: 1,
        }),
      },
      {
        id: "2",
        doc: signed({ kind: "room", action: "deleted", userid: "7", chatid: "CT_1", messageid: "5_6", sentat: 2 }),
      },
      {
        id: "3",
        doc: signed({
          kind: "room",
          action: "sent",
          body: "c",
          userid: "7",
          chatid: "CT_1",
          messageid: "5_7",
          sentat: 3,
        }),
      },
    ]);
    const [edited, deleted, sent] = await t.inbox.list();
    expect(edited!.room!.action).toBe("edited");
    expect(deleted!.room!.action).toBe("deleted");
    expect(sent!.room!.action).toBeUndefined();
  });

  it("deletes unread anything unsigned, signed with another secret, or altered", async () => {
    const good = signed({ kind: "message", body: "go", userid: "7", sentat: 1 });
    const t = setup([
      { id: "none", doc: { box: good.box } },
      { id: "other", doc: signed({ kind: "message", body: "go", userid: "7", sentat: 1 }, "b".repeat(64)) },
      { id: "altered", doc: { ...good, box: good.box.replace("go", "rm") } },
      { id: "junk", doc: { box: good.box, sig: "not hex" } },
    ]);
    expect(await t.inbox.list()).toEqual([]);
    expect(t.store.delete.mock.calls.map(([p]) => p)).toEqual([
      `cliq/${RELAY}/inbox/none`,
      `cliq/${RELAY}/inbox/other`,
      `cliq/${RELAY}/inbox/altered`,
      `cliq/${RELAY}/inbox/junk`,
    ]);
  });

  it("refuses a copy of a record it has already acted on", async () => {
    const doc = signed({ kind: "button", arg: "pick:A", msgid: "1", userid: "7", sentat: 1 });
    const t = setup([{ id: "a", doc }]);
    await t.inbox.list();
    await t.inbox.delete("a");
    expect(t.seen.size).toBe(1);

    t.store.list.mockResolvedValueOnce([{ id: "copy", doc }]);
    expect(await t.inbox.list()).toEqual([]);
  });
});

describe("CliqRelayInbox on the Realtime Database", () => {
  function streamed() {
    const seen = new Set<string>();
    type Docs = Array<{ id: string; doc: { box: string; sig?: string; at?: number } }>;
    const live: Docs = [];
    const watchers: Array<() => void> = [];
    const store = {
      list: vi.fn<(collection: string) => Promise<Docs>>(async () => live.splice(0)),
      delete: vi.fn<(path: string) => Promise<void>>(async () => undefined),
      watch: vi.fn((_path: string, onChange: () => void) => {
        watchers.push(onChange);
        return () => undefined;
      }),
    };
    const inbox = new CliqRelayInbox({
      store,
      relayId: RELAY,
      secret: SECRET,
      seen: { hasSeenCliqSignature: (sig) => seen.has(sig), markCliqSignatureSeen: (sig) => seen.add(sig) },
    });
    return { inbox, store, live, watchers };
  }

  it("reads a record from the database and deletes it there", async () => {
    const t = streamed();
    t.live.push({ id: "-Nnew", doc: signed({ kind: "message", body: "new", userid: "7", sentat: 300 }) });
    const records = await t.inbox.list();
    expect(records.map((r) => r.body)).toEqual(["new"]);
    await t.inbox.delete(records[0]!.id);
    expect(t.store.delete).toHaveBeenCalledWith(`cliq/${RELAY}/inbox/-Nnew`);
  });

  it("drops a forged record, in that store", async () => {
    const t = streamed();
    t.live.push({ id: "forged", doc: signed({ kind: "message", body: "x" }, "b".repeat(64)) });
    expect(await t.inbox.list()).toEqual([]);
    expect(t.store.delete).toHaveBeenCalledWith(`cliq/${RELAY}/inbox/forged`);
  });

  it("watches only the relay's own inbox, and only when the store can stream", () => {
    const t = streamed();
    const onChange = vi.fn();
    expect(t.inbox.watch(onChange)).toBeTypeOf("function");
    expect(t.store.watch).toHaveBeenCalledWith(`cliq/${RELAY}/inbox`, onChange, expect.any(Object));
    expect(setup([]).inbox.watch(() => undefined)).toBeNull();
  });
});

describe("CliqRelayInbox over the Catalyst relay's cliq kind", () => {
  function onCatalyst(docs: Array<{ id: string; doc: { box: string; sig?: string; at?: number } }>) {
    const seen = new Set<string>();
    const watchers: Array<() => void> = [];
    const store = {
      list: vi.fn<(collection: string) => Promise<typeof docs>>(async () => docs.splice(0)),
      delete: vi.fn<(path: string) => Promise<void>>(async () => undefined),
      watch: vi.fn((_path: string, onChange: () => void) => {
        watchers.push(onChange);
        return () => undefined;
      }),
    };
    const inbox = new CliqRelayInbox({
      store,
      catalyst: true,
      relayId: RELAY,
      secret: SECRET,
      seen: { hasSeenCliqSignature: (sig) => seen.has(sig), markCliqSignatureSeen: (sig) => seen.add(sig) },
    });
    return { inbox, store, watchers };
  }

  it("lists channels/<relay>/cliq, verifies the box, drops a bad signature, deletes what is processed", async () => {
    const t = onCatalyst([
      { id: "good", doc: signed({ kind: "button", arg: "A", msgid: "1_2", userid: "7", sentat: 5 }) },
      { id: "bad", doc: { ...signed({ kind: "message", body: "x", userid: "7" }), sig: "0".repeat(64) } },
    ]);
    const records = await t.inbox.list();
    expect(t.store.list).toHaveBeenCalledWith(`channels/${RELAY}/cliq`);
    expect(records.map((r) => [r.id, r.kind, r.arg])).toEqual([["good", "button", "A"]]);
    expect(t.store.delete).toHaveBeenCalledWith(`channels/${RELAY}/cliq/bad`);
    await t.inbox.delete("good");
    expect(t.store.delete).toHaveBeenCalledWith(`channels/${RELAY}/cliq/good`);
  });

  it("watches the kind through the store", () => {
    const t = onCatalyst([]);
    const onChange = vi.fn();
    expect(t.inbox.watch(onChange)).not.toBeNull();
    expect(t.store.watch.mock.calls[0]![0]).toBe(`channels/${RELAY}/cliq`);
    t.watchers[0]!();
    expect(onChange).toHaveBeenCalled();
  });

  it("keeps the Firebase path while the cloud is Firebase", async () => {
    const t = setup([]);
    await t.inbox.list();
    expect(t.store.list).toHaveBeenCalledWith(`cliq/${RELAY}/inbox`);
  });
});

describe("CliqRelayInbox on a Catalyst Mac still reading the Firebase inbox", () => {
  function both(
    cat: Array<{ id: string; doc: { box: string; sig?: string; at?: number } }>,
    fb: Array<{ id: string; doc: { box: string; sig?: string; at?: number } }>,
  ) {
    const seen = new Set<string>();
    const mk = (docs: typeof cat) => ({
      list: vi.fn(async () => docs.slice()),
      delete: vi.fn<(path: string) => Promise<void>>(async () => undefined),
    });
    const catalyst = mk(cat);
    const firebase = mk(fb);
    const inbox = new CliqRelayInbox({
      store: catalyst,
      catalyst: true,
      firebase: { store: firebase },
      relayId: RELAY,
      secret: SECRET,
      seen: { hasSeenCliqSignature: (sig) => seen.has(sig), markCliqSignatureSeen: (sig) => seen.add(sig) },
    });
    return { inbox, catalyst, firebase };
  }

  it("handles a tap posted to the Firebase inbox and deletes it there", async () => {
    const t = both(
      [],
      [{ id: "fb1", doc: signed({ kind: "button", arg: "A", msgid: "1_2", userid: "7", sentat: 5 }) }],
    );
    const records = await t.inbox.list();
    expect(t.firebase.list).toHaveBeenCalledWith(`cliq/${RELAY}/inbox`);
    expect(records).toHaveLength(1);
    await t.inbox.delete(records[0]!.id);
    expect(t.firebase.delete).toHaveBeenCalledWith(`cliq/${RELAY}/inbox/fb1`);
    expect(t.catalyst.delete).not.toHaveBeenCalled();
  });

  it("handles a record seen on both inboxes once", async () => {
    const doc = signed({ kind: "button", arg: "A", msgid: "1_2", userid: "7", sentat: 5 });
    const t = both([{ id: "c1", doc }], [{ id: "f1", doc }]);
    const first = await t.inbox.list();
    expect(first).toHaveLength(1);
    await t.inbox.delete(first[0]!.id);
    expect(await t.inbox.list()).toHaveLength(0);
  });

  it("still rejects a bad signature on the Firebase inbox", async () => {
    const t = both([], [{ id: "x", doc: { ...signed({ kind: "message", body: "x" }), sig: "0".repeat(64) } }]);
    expect(await t.inbox.list()).toHaveLength(0);
    expect(t.firebase.delete).toHaveBeenCalledWith(`cliq/${RELAY}/inbox/x`);
  });

  it("still reads Firebase when the Catalyst list fails", async () => {
    const t = both(
      [],
      [{ id: "fb1", doc: signed({ kind: "button", arg: "A", msgid: "1_2", userid: "7", sentat: 5 }) }],
    );
    t.catalyst.list.mockRejectedValue(new Error("catalyst list failed: 400"));
    const records = await t.inbox.list();
    expect(records.map((r) => r.arg)).toEqual(["A"]);
  });

  it("surfaces the Catalyst error when Firebase fails too", async () => {
    const t = both([], []);
    t.catalyst.list.mockRejectedValue(new Error("catalyst list failed: 400"));
    t.firebase.list.mockRejectedValue(new Error("down"));
    await expect(t.inbox.list()).rejects.toThrow("catalyst list failed: 400");
  });

  it("works with the Catalyst inbox alone", async () => {
    const t = both([{ id: "c", doc: signed({ kind: "button", arg: "B", userid: "7", sentat: 5 }) }], []);
    expect((await t.inbox.list()).map((r) => r.arg)).toEqual(["B"]);
  });
});

describe("a message the handler cut", () => {
  const signedRoom = (extra: Record<string, unknown>) => ({
    kind: "room",
    userid: "7",
    chatid: "CT_1",
    messageid: "5_1",
    body: "the first 4000",
    sentat: 100,
    ...extra,
  });

  it("the inbox reads truncated:true on a room record, and a record without it carries none", async () => {
    const t = setup([
      { id: "1", doc: signed(signedRoom({ truncated: true })) },
      { id: "2", doc: signed(signedRoom({ messageid: "5_2", sentat: 101 })) },
    ]);
    const [cut, whole] = await t.inbox.list();
    expect(cut!.room?.truncated).toBe(true);
    expect(whole!.room?.truncated).toBeUndefined();
  });
});
