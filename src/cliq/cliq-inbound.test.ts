import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MirrorStore } from "../mirror/mirror-store.js";
import { CliqChannel } from "./channel.js";
import { logger } from "../utils/logger.js";
import { CliqInboundJournal, DEAD_LETTER_KEEP, JOURNAL_WINDOW_MS, type JournalInbox } from "./cliq-inbound.js";
import { mirrorHooks } from "./cliq-host.js";
import { CLIQ_PLATFORM } from "./cliq-mirror.js";
import type { CliqInboxRecord } from "./inbox.js";
import { CliqPondViews } from "./pond-view.js";

const OWNER = "9001";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-inbound-"));
  dirs.push(d);
  return d;
}

const room = (id: string, over: Partial<CliqInboxRecord> = {}): CliqInboxRecord => ({
  id,
  kind: "room",
  arg: "",
  msgid: null,
  body: "hi",
  userId: OWNER,
  sentAt: 1_000,
  room: { chatId: "CT_1", channelId: "P1", orgId: "o", name: "Sib", messageId: `1_${id}`, replyToId: null },
  ...over,
});

/** A relay with records in it; `delete` removes them, as the real inbox does. */
function relay(records: CliqInboxRecord[], onDelete?: (id: string) => void) {
  const live = [...records];
  const inbox: JournalInbox = {
    list: async () => [...live],
    delete: async (id) => {
      onDelete?.(id);
      const i = live.findIndex((r) => r.id === id);
      if (i >= 0) live.splice(i, 1);
    },
  };
  return { inbox, live };
}

describe("CliqInboundJournal: process, then delete", () => {
  it("journals a record before it is deleted from the relay, and clears it once handled", async () => {
    const db = new Database(":memory:");
    const journal = new CliqInboundJournal(db);
    const kept: number[] = [];
    const { inbox } = relay([room("a")], () => {
      kept.push(journal.pending());
    });
    await journal.drain(inbox, async () => undefined);
    // At the moment the relay record was deleted, it was already in the journal.
    expect(kept).toEqual([1]);
    expect(journal.pending()).toBe(0);
  });

  it("keeps a record whose handler throws (host error or 404), retries it with backoff, and imports it on a later pass", async () => {
    let t = 1_000_000;
    const journal = new CliqInboundJournal(new Database(":memory:"), { now: () => t });
    const { inbox, live } = relay([room("a")]);
    let host: "down" | "up" = "down";
    const handled: string[] = [];
    const handle = async (r: CliqInboxRecord) => {
      if (host === "down") throw Object.assign(new Error("not found"), { status: 404 });
      handled.push(r.id);
    };
    await journal.drain(inbox, handle);
    // Gone from the relay, kept here.
    expect(live).toHaveLength(0);
    expect(journal.pending()).toBe(1);
    expect(journal.nextDueAt()).toBeGreaterThan(t);
    host = "up";
    // Not due yet: nothing is tried before the backoff.
    await journal.drain(inbox, handle);
    expect(handled).toEqual([]);
    t += 6_000;
    await journal.drain(inbox, handle);
    expect(handled).toEqual(["a"]);
    expect(journal.pending()).toBe(0);
    expect(journal.deadLetters().count).toBe(0);
  });

  it("survives a restart: a new journal on the same database replays what was left", async () => {
    const dir = tmp();
    const file = path.join(dir, "squeak.db");
    let t = 5_000_000;
    const first = new CliqInboundJournal(new Database(file), { now: () => t });
    await first.drain(relay([room("a"), room("b")]).inbox, async () => {
      throw new Error("host down");
    });
    expect(first.pending()).toBe(2);
    t += 10 * 60_000;
    const second = new CliqInboundJournal(new Database(file), { now: () => t });
    const handled: string[] = [];
    await second.run(async (r) => void handled.push(r.id));
    expect(handled.sort()).toEqual(["a", "b"]);
    expect(second.pending()).toBe(0);
  });

  it("does not handle a record whose relay delete failed, so a retry of the delete never runs it twice", async () => {
    const journal = new CliqInboundJournal(new Database(":memory:"));
    let failDelete = true;
    const live = [room("a")];
    const inbox: JournalInbox = {
      list: async () => [...live],
      delete: async () => {
        if (failDelete) throw new Error("relay down");
        live.length = 0;
      },
    };
    const handled: string[] = [];
    const handle = async (r: CliqInboxRecord) => void handled.push(r.id);
    await journal.drain(inbox, handle);
    expect(handled).toEqual([]);
    failDelete = false;
    await journal.drain(inbox, handle);
    await journal.drain(inbox, handle);
    expect(handled).toEqual(["a"]);
  });

  it("gives up after seven days: a dead letter, not a loss without a trace", async () => {
    let t = 0;
    const journal = new CliqInboundJournal(new Database(":memory:"), { now: () => t });
    await journal.drain(relay([room("a")]).inbox, async () => {
      throw new Error("host down");
    });
    t = JOURNAL_WINDOW_MS + 1;
    const handle = vi.fn(async () => undefined);
    await journal.run(handle);
    expect(handle).not.toHaveBeenCalled();
    expect(journal.pending()).toBe(0);
    expect(journal.deadLetters().reasons).toEqual([{ reason: "not handled within 7 days", count: 1 }]);
  });

  it("holds later records of the same chat behind a failing one, so order is kept", async () => {
    const journal = new CliqInboundJournal(new Database(":memory:"));
    const handled: string[] = [];
    await journal.drain(relay([room("a", { sentAt: 1 }), room("b", { sentAt: 2 })]).inbox, async (r) => {
      if (r.id === "a") throw new Error("down");
      handled.push(r.id);
    });
    expect(handled).toEqual([]);
    expect(journal.pending()).toBe(2);
  });
});

describe("CliqInboundJournal: no silent drops", () => {
  it("keeps an ignored record's reason as a dead letter and words the Diagnostics summary", async () => {
    const journal = new CliqInboundJournal(new Database(":memory:"));
    await journal.drain(relay([room("a"), room("b"), room("c")]).inbox, async (r) =>
      r.id === "c" ? undefined : { ignored: r.id === "a" ? "too old" : "this channel is not mirrored" },
    );
    expect(journal.pending()).toBe(0);
    const summary = journal.deadLetters();
    expect(summary.count).toBe(2);
    expect(summary.label).toBe("2 Cliq messages not shown · this channel is not mirrored, too old");
    journal.drop("unknown", "bad signature");
    expect(journal.deadLetters().label).toContain("3 Cliq messages not shown");
    expect(journal.deadLetters().reasons.map((r) => r.reason)).toContain("bad signature");
  });

  it("logs one line per drop with the kind and reason only, never the text or an id", async () => {
    const lines: string[] = [];

    const spy = vi.spyOn(logger, "info").mockImplementation((...a: unknown[]) => void lines.push(JSON.stringify(a)));
    const journal = new CliqInboundJournal(new Database(":memory:"));
    await journal.drain(relay([room("secret-id", { body: "private words" })]).inbox, async () => ({
      ignored: "too old",
    }));
    spy.mockRestore();
    const out = lines.join("\n");
    expect(out).toContain("too old");
    expect(out).toContain("room");
    expect(out).not.toContain("private words");
    expect(out).not.toContain("secret-id");
  });

  it("does not count Squeak's own post coming back as a lost message", async () => {
    const journal = new CliqInboundJournal(new Database(":memory:"));
    await journal.drain(relay([room("a")]).inbox, async () => ({ ignored: "our own post" }));
    expect(journal.deadLetters().count).toBe(0);
  });

  it("keeps the newest 200 dead letters", () => {
    const journal = new CliqInboundJournal(new Database(":memory:"));
    for (let i = 0; i < DEAD_LETTER_KEEP + 25; i++) journal.drop("room", i < 25 ? "old reason" : "new reason");
    const summary = journal.deadLetters();
    expect(summary.count).toBe(DEAD_LETTER_KEEP);
    expect(summary.reasons).toEqual([{ reason: "new reason", count: DEAD_LETTER_KEEP }]);
  });
});

describe("the channel hands records to the journal", () => {
  function channelWith(
    handle: (r: CliqInboxRecord) => Promise<void | { ignored: string }>,
    journal: CliqInboundJournal,
  ) {
    const records = [room("a")];
    const inbox = {
      list: vi.fn(async () => [...records]),
      delete: vi.fn(async (id: string) => {
        const i = records.findIndex((r) => r.id === id);
        if (i >= 0) records.splice(i, 1);
      }),
    };
    const channel = new CliqChannel({
      webhook: { post: vi.fn(async () => null) },
      monitor: {
        onPush: () => () => undefined,
        onQuotaAlert: () => () => undefined,
        refresh: vi.fn(),
      } as never,
      store: { setMute: vi.fn(), clearMute: vi.fn() },
      cards: {
        setCliqCard: vi.fn(),
        getCliqCard: vi.fn(() => null),
        setCliqPending: vi.fn(),
        takeCliqPending: vi.fn(() => null),
      },
      journal,
      inbound: {
        inbox,
        replier: {} as never,
        ownerId: OWNER,
        ownerEmail: "o@example.com",
        onRoom: handle,
        hookStatus: () => "",
        sessions: () => [],
      },
    });
    return { channel, inbox };
  }

  it("a room record the host could not take is retried on a later pass, and a restart keeps it", async () => {
    const db = new Database(":memory:");
    let t = 1_000_000;
    let up = false;
    const heard: string[] = [];
    const handle = async (r: CliqInboxRecord) => {
      if (!up) throw Object.assign(new Error("not found"), { status: 404 });
      heard.push(r.id);
    };
    const a = channelWith(handle, new CliqInboundJournal(db, { now: () => t }));
    await a.channel.pollOnce();
    expect(heard).toEqual([]);
    expect(a.inbox.delete).toHaveBeenCalledWith("a");
    // The daemon restarts: a new channel and journal on the same database.
    up = true;
    t += 10 * 60_000;
    const b = channelWith(handle, new CliqInboundJournal(db, { now: () => t }));
    await b.channel.pollOnce();
    expect(heard).toEqual(["a"]);
  });

  it("a record the host ignores leaves a dead letter with its reason", async () => {
    const journal = new CliqInboundJournal(new Database(":memory:"));
    const { channel } = channelWith(async () => ({ ignored: "Only members of this Pond can post here." }), journal);
    await channel.pollOnce();
    expect(journal.deadLetters().label).toBe("1 Cliq message not shown · Only members of this Pond can post here.");
  });

  it("lets the handler contract hear every record before anything else handles it", async () => {
    const observe = vi.fn();
    const records: CliqInboxRecord[] = [
      {
        ...room("x", { kind: "result", src: "incoming", v: "abababababab" }),
        room: undefined,
      } as unknown as CliqInboxRecord,
    ];
    const channel = new CliqChannel({
      contract: { observe },
      webhook: { post: vi.fn(async () => null) },
      monitor: { onPush: () => () => undefined, onQuotaAlert: () => () => undefined, refresh: vi.fn() } as never,
      store: { setMute: vi.fn(), clearMute: vi.fn() },
      cards: {
        setCliqCard: vi.fn(),
        getCliqCard: vi.fn(() => null),
        setCliqPending: vi.fn(),
        takeCliqPending: vi.fn(() => null),
      },
      inbound: {
        inbox: { list: async () => records.splice(0), delete: async () => undefined },
        replier: {} as never,
        ownerId: OWNER,
        ownerEmail: "o@example.com",
        onResult: () => undefined,
        hookStatus: () => "",
        sessions: () => [],
      },
    });
    await channel.pollOnce();
    expect(observe).toHaveBeenCalledOnce();
    expect(observe.mock.calls[0]![0]).toMatchObject({ kind: "result", src: "incoming", v: "abababababab" });
  });
});

describe("the host's forward keeps what it could not deliver", () => {
  it("an answer of nothing or a thrown 404 is a failure for the journal, never taken for done", async () => {
    const hooks = mirrorHooks(async () => null);
    await expect(hooks.onRoom(room("a"))).rejects.toThrow();
    const none = mirrorHooks(async () => {
      throw Object.assign(new Error("nf"), { status: 404 });
    });
    await expect(none.onRoomCard(room("a", { kind: "button", arg: "rc:x" }))).rejects.toMatchObject({ status: 404 });
    // A push-card reply with no mirror on the host is still answered by the push-card path.
    await expect(none.onRoomReply(room("a", { kind: "reply" }))).resolves.toBe(false);
  });
});

describe("the Pond popout's Diagnostics row", () => {
  it("shows how many Cliq messages were not shown and why, computed by the daemon", () => {
    const dir = tmp();
    const envPath = path.join(dir, ".env");
    fs.writeFileSync(
      envPath,
      `SQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=K\nSQUEAK_CLIQ_RELAY_SECRET=${"s".repeat(64)}\nSQUEAK_CLIQ_OWNER_ID=9001\n`,
    );
    const store = new MirrorStore(new Database(path.join(dir, "native.db")) as never);
    store.setBinding({ pondId: "p", platform: CLIQ_PLATFORM, target: "squeakp|CT_1", enabled: true });
    const journal = new CliqInboundJournal(new Database(":memory:"));
    const views = new CliqPondViews({
      envPath,
      supportDir: dir,
      mirrorSetup: {} as never,
      deadLetters: () => journal.deadLetters(),
    });
    expect(views.view("p").status.find((s) => s.id === "not-shown")).toBeUndefined();
    journal.drop("room", "too old");
    journal.drop("room", "too old");
    journal.drop("unknown", "bad signature");
    const row = views.view("p").status.find((s) => s.id === "not-shown");
    expect(row).toMatchObject({
      ok: false,
      repair: false,
      label: "3 Cliq messages not shown · too old, bad signature",
    });
  });
});

describe("the relay inbox reports what it deletes unread", () => {
  it("a record with a bad signature becomes a dead letter with the reason 'bad signature'", async () => {
    const { CliqRelayInbox } = await import("./inbox.js");
    const journal = new CliqInboundJournal(new Database(":memory:"));
    const removed: string[] = [];
    const inbox = new CliqRelayInbox({
      store: {
        list: async () => [{ id: "d1", doc: { box: '{"kind":"room"}', sig: "0".repeat(64), at: 1 } as never }],
        delete: async (p: string) => void removed.push(p),
      },
      relayId: "r".repeat(43),
      secret: "s".repeat(64),
      seen: { hasSeenCliqSignature: () => false, markCliqSignatureSeen: () => undefined },
      onDrop: (reason) => journal.drop("unknown", reason),
    });
    expect(await inbox.list()).toEqual([]);
    expect(removed).toHaveLength(1);
    expect(journal.deadLetters().label).toBe("1 Cliq message not shown · bad signature");
  });
});

describe("an op-seen probe", () => {
  it("is handled quietly: no warning, no dead letter, nothing reaches the Room mirror", async () => {
    const journal = new CliqInboundJournal(new Database(":memory:"));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const onRoom = vi.fn(async () => undefined);
    const records: CliqInboxRecord[] = [
      {
        id: "p1",
        kind: "op-seen",
        arg: "",
        msgid: null,
        body: "",
        userId: "",
        sentAt: 100,
        operation: "message_reacted",
      },
    ];
    const channel = new CliqChannel({
      webhook: { post: vi.fn(async () => null) },
      monitor: { onPush: () => () => undefined, onQuotaAlert: () => () => undefined, refresh: vi.fn() } as never,
      store: { setMute: vi.fn(), clearMute: vi.fn() },
      cards: {
        setCliqCard: vi.fn(),
        getCliqCard: vi.fn(() => null),
        setCliqPending: vi.fn(),
        takeCliqPending: vi.fn(() => null),
      },
      journal,
      inbound: {
        inbox: { list: async () => records.splice(0), delete: async () => undefined },
        replier: {} as never,
        ownerId: OWNER,
        ownerEmail: "o@example.com",
        onRoom,
        hookStatus: () => "",
        sessions: () => [],
      },
    });
    await channel.pollOnce();
    expect(journal.deadLetters().label).toBeNull();
    expect(journal.pending()).toBe(0);
    expect(onRoom).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
