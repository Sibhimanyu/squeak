import { describe, expect, it, vi } from "vitest";

import { buildCliqLinks, cachedAccountOf, handleLinkRecord, mirrorHooks } from "./cliq-host.js";
import { CliqLinks, dcOfCliqHost } from "./cliq-links.js";
import { CliqConnect, NEEDS_NEW_HANDLERS } from "./connect.js";
import type { CliqInboxRecord } from "./inbox.js";
import { LinkedAccounts } from "./linked-accounts.js";

const OWNER = "9001";
const ACCOUNT = "https://account.example/server/squeak_relay";
const CLOUD = {
  provider: "catalyst" as const,
  relayUrl: "https://relay.example",
  relayKey: "k".repeat(43),
  hosted: true as const,
};

function links(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  over: Partial<ConstructorParameters<typeof CliqLinks>[0]> = {},
) {
  return new CliqLinks({
    cloud: () => CLOUD,
    dc: "in",
    channel: "C".repeat(43),
    accountUrl: () => ACCOUNT,
    fetch: fetchImpl,
    ...over,
  });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("CliqLinks (the Mac's calls to the relay)", () => {
  it("asks for a ticket with the Mac's key, names the data centre from its own host, and opens the page on the account origin", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const l = links(async (url, init) => (calls.push({ url, init: init! }), json({ nonce: "N".repeat(32) })));
    const t = await l.ticket({ cliqUserId: "9002", orgId: "60001", name: "Sam" });
    expect(t.url).toBe(`${ACCOUNT}/cliq/connect?t=${"N".repeat(32)}`);
    expect(calls[0]!.url).toBe("https://relay.example/account/cliq/ticket");
    expect((calls[0]!.init.headers as Record<string, string>)["x-squeak-mac-key"]).toBe(CLOUD.relayKey);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      channel: "C".repeat(43),
      dc: "in",
      cliqUserId: "9002",
      orgId: "60001",
      name: "Sam",
    });
  });

  it("says one plain sentence when signed out, and never carries the key or body in an error", async () => {
    await expect(
      links(async () => json({}), { accountUrl: () => null }).ticket({ cliqUserId: "1", orgId: "2", name: "" }),
    ).rejects.toThrow("Sign in to Squeak on this Mac first.");
    const refused = links(async () => json({ error: "channel" }, 403));
    const error = await refused.ticket({ cliqUserId: "1", orgId: "2", name: "" }).catch((e: Error) => e);
    expect((error as Error).message).toBe("Squeak's cloud refused (403).");
    expect(String((error as Error).message)).not.toContain(CLOUD.relayKey);
  });

  it("looks users up in one call and returns the account per '<org>:<user>'", async () => {
    const l = links(async () => json({ links: { "60001:9002": "u-sam" } }));
    expect(await l.lookup([{ orgId: "60001", userId: "9002" }])).toEqual({ "60001:9002": "u-sam" });
  });

  it("reads the data centre from the Cliq host", () => {
    expect(dcOfCliqHost("cliq.zoho.in")).toBe("in");
    expect(dcOfCliqHost("cliq.zoho.com")).toBe("com");
    expect(dcOfCliqHost("cliq.zoho.com.au")).toBe("com.au");
    expect(dcOfCliqHost("cliq.zohocloud.ca")).toBe("ca");
    expect(dcOfCliqHost("cliq.zoho.com.evil.io")).toBeNull();
  });

  it("is built only for a two-way Cliq with a known host", () => {
    const base = { cloud: () => CLOUD, accountUrl: () => ACCOUNT };
    const twoWay = {
      relayId: "R".repeat(43),
      relaySecret: "s",
      ownerId: OWNER,
      ownerEmail: "o@example.com",
      projectId: "p",
    };
    expect(buildCliqLinks({ ...base, config: { cliqWebhookUrl: null, cliqTwoWay: null } })).toBeNull();
    expect(
      buildCliqLinks({
        ...base,
        config: { cliqWebhookUrl: "https://cliq.zoho.in/api/v2/bots/b/message?zapikey=k", cliqTwoWay: null },
      }),
    ).toBeNull();
    const built = buildCliqLinks({
      ...base,
      config: { cliqWebhookUrl: "https://cliq.zoho.in/api/v2/bots/b/message?zapikey=k", cliqTwoWay: twoWay as never },
    });
    expect(built?.dc).toBe("in");
  });
});

describe("cachedAccountOf", () => {
  it("asks the relay once a minute per person", async () => {
    let t = 0;
    const lookup = vi.fn(async () => ({ "60001:9002": "u-sam" }));
    const of = cachedAccountOf({ lookup }, () => t);
    const sam = { cliqUserId: "9002", orgId: "60001", name: "Sam" };
    expect(await of(sam)).toBe("u-sam");
    expect(await of(sam)).toBe("u-sam");
    expect(lookup).toHaveBeenCalledTimes(1);
    t += 61_000;
    await of(sam);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(await cachedAccountOf({ lookup: async () => ({}) })({ ...sam, cliqUserId: "1" })).toBeNull();
  });
});

describe("mirrorHooks with linked people", () => {
  const room = (over: Partial<NonNullable<CliqInboxRecord["room"]>> = {}, userId = "9002"): CliqInboxRecord => ({
    id: "d",
    kind: "room",
    arg: "",
    msgid: null,
    body: "hi",
    userId,
    sentAt: 5,
    room: { chatId: "CT_1", channelId: "P1", orgId: "60001", name: "Sam", messageId: "1_2", replyToId: null, ...over },
  });

  it("forwards the account a linked person resolved to, never for the owner", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const accountOf = vi.fn(async () => "u-sam");
    const hooks = mirrorHooks(async (b) => (sent.push(b), { ok: true }), undefined, {
      ownerId: OWNER,
      accountOf,
      nudge: async () => undefined,
    });
    await hooks.onRoom(room());
    expect(sent[0]).toMatchObject({ userId: "9002", accountId: "u-sam" });
    await hooks.onRoom(room({}, OWNER));
    expect(sent[1]).not.toHaveProperty("accountId");
    expect(accountOf).toHaveBeenCalledTimes(1);
  });

  it("forwards a reply form's text as a card reply with the linked account, and says whether the host took it", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let answer: Record<string, unknown> = { ok: true, status: "acted" };
    const hooks = mirrorHooks(async (b) => (sent.push(b), answer), undefined, {
      ownerId: OWNER,
      accountOf: async () => "u-sam",
      nudge: async () => undefined,
    });
    const form: CliqInboxRecord = {
      id: "rec-8",
      kind: "reply",
      arg: "",
      msgid: "5_5",
      body: "use dev",
      userId: "9002",
      orgId: "60001",
      name: "Sam",
      sentAt: 9,
    };
    expect(await hooks.onRoomReply(form)).toBe(true);
    expect(sent[0]).toEqual({
      kind: "card-reply",
      recordId: "rec-8",
      messageId: "5_5",
      text: "use dev",
      orgId: "60001",
      userId: "9002",
      name: "Sam",
      sentAt: 9,
      accountId: "u-sam",
    });
    answer = { ok: false, reason: "not-a-card" };
    expect(await hooks.onRoomReply(form)).toBe(false);
  });

  it("forwards a Room-card tap with the record id, the card and the linked account (never for the owner)", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const accountOf = vi.fn(async () => "u-sam");
    const hooks = mirrorHooks(async (b) => (sent.push(b), { ok: true }), undefined, {
      ownerId: OWNER,
      accountOf,
      nudge: async () => undefined,
    });
    const tap = (userId: string): CliqInboxRecord => ({
      id: "rec-7",
      kind: "button",
      arg: "rc:s:g:t1:2",
      msgid: "5_5",
      body: "",
      userId,
      orgId: "60001",
      name: "Sam",
      sentAt: 9,
    });
    await hooks.onRoomCard(tap("9002"));
    await hooks.onRoomCard(tap(OWNER));
    expect(sent[0]).toEqual({
      kind: "tap",
      recordId: "rec-7",
      key: "rc:s:g:t1:2",
      messageId: "5_5",
      orgId: "60001",
      userId: "9002",
      name: "Sam",
      sentAt: 9,
      accountId: "u-sam",
    });
    expect(sent[1]).not.toHaveProperty("accountId");
    expect(accountOf).toHaveBeenCalledTimes(1);
  });

  it("offers Connect when the host said not linked, and only then", async () => {
    const nudge = vi.fn(async () => undefined);
    const answers = [{ ok: false, reason: "not-linked" }, { ok: true }, { ok: false, reason: "not-member" }];
    const hooks = mirrorHooks(async () => answers.shift(), undefined, {
      ownerId: OWNER,
      accountOf: async () => null,
      nudge,
    });
    await hooks.onRoom(room());
    await hooks.onRoom(room());
    await hooks.onRoom(room());
    expect(nudge).toHaveBeenCalledTimes(1);
    expect(nudge).toHaveBeenCalledWith({ cliqUserId: "9002", orgId: "60001", name: "Sam" });
  });

  it("treats a failed relay lookup as not linked, and still forwards the message", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const hooks = mirrorHooks(async (b) => (sent.push(b), { ok: false, reason: "not-linked" }), undefined, {
      ownerId: OWNER,
      accountOf: async () => {
        throw new Error("down");
      },
      nudge: async () => undefined,
    });
    await hooks.onRoom(room());
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("accountId");
  });
});

describe("handleLinkRecord", () => {
  function connectFake() {
    return {
      offer: vi.fn(async () => undefined),
      unlink: vi.fn(async () => undefined),
      answer: vi.fn(async () => undefined),
      say: vi.fn(async () => undefined),
    } as unknown as CliqConnect & {
      offer: ReturnType<typeof vi.fn>;
      unlink: ReturnType<typeof vi.fn>;
      answer: ReturnType<typeof vi.fn>;
      say: ReturnType<typeof vi.fn>;
    };
  }
  const message = (body: string, over: Partial<CliqInboxRecord> = {}): CliqInboxRecord => ({
    id: "m",
    kind: "message",
    arg: "",
    msgid: null,
    body,
    userId: "9002",
    orgId: "60001",
    name: "Sam",
    sentAt: 1,
    ...over,
  });

  it("starts Connect for 'connect' and unlinks for 'unlink-me', from anyone", async () => {
    const c = connectFake();
    expect(await handleLinkRecord(c, message("/squeak connect"))).toBe(true);
    expect(c.offer).toHaveBeenCalledWith({ cliqUserId: "9002", orgId: "60001", name: "Sam" });
    expect(await handleLinkRecord(c, message("/squeak unlink-me"))).toBe(true);
    expect(c.unlink).toHaveBeenCalledOnce();
  });

  it("leaves everything else to the owner's card rules, including a reply to a card that says connect", async () => {
    const c = connectFake();
    expect(await handleLinkRecord(c, message("radar"))).toBe(false);
    expect(await handleLinkRecord(c, message("connect", { msgid: "1_2" }))).toBe(false);
    expect(await handleLinkRecord(c, { ...message(""), kind: "button", arg: "pick:A" })).toBe(false);
    expect(c.offer).not.toHaveBeenCalled();
  });

  it("answers a Yes/No button, passing the tapping Cliq user", async () => {
    const c = connectFake();
    const arg = `link:yes:${"N".repeat(32)}`;
    expect(await handleLinkRecord(c, { ...message(""), kind: "button", arg })).toBe(true);
    expect(c.answer).toHaveBeenCalledWith(arg, "9002");
  });

  it("asks for the newer handlers when the record carries no organisation", async () => {
    const c = connectFake();
    const noOrg = message("connect");
    delete noOrg.orgId;
    expect(await handleLinkRecord(c, noOrg)).toBe(true);
    expect(c.say).toHaveBeenCalledWith("9002", NEEDS_NEW_HANDLERS);
    expect(c.offer).not.toHaveBeenCalled();
  });
});

describe("LinkedAccounts (what the Mac draws)", () => {
  it("is off when Cliq is not two-way, and writes the sentences itself", async () => {
    expect(await new LinkedAccounts(() => null).view()).toEqual({ enabled: false, links: [], history: [] });
    const l = links(async () =>
      json({
        links: [
          { id: "L".repeat(43), name: "Sam", orgId: "60001", dc: "in", method: "cliq-confirm", at: 1_700_000_000_000 },
        ],
        audit: [{ at: 1_700_000_100_000, event: "unlinked-from-cliq", name: "Sam", orgId: "60001", dc: "in" }],
      }),
    );
    const view = await new LinkedAccounts(() => l).view();
    expect(view.links).toEqual([
      {
        id: "L".repeat(43),
        name: "Sam",
        where: "Zoho organisation 60001, in",
        how: "Signed in to Squeak, then confirmed in Cliq",
        at: new Date(1_700_000_000_000).toISOString(),
      },
    ]);
    expect(view.history[0]!.text).toBe("Sam unlinked themselves in Cliq");
  });

  it("answers with one fixed sentence when the cloud cannot be asked, and unlinks by id only", async () => {
    const down = links(async () => json({}, 503));
    expect((await new LinkedAccounts(() => down).view()).note).toBe("Squeak's cloud could not be asked just now.");
    const calls: string[] = [];
    const ok = links(async (url, init) => (calls.push(`${init!.method} ${url}`), json({ ok: true })));
    const accounts = new LinkedAccounts(() => ok);
    expect(await accounts.unlink({ id: "L".repeat(43) })).toEqual({ ok: true });
    expect(calls).toEqual([`DELETE https://relay.example/account/cliq/links/${"L".repeat(43)}`]);
    expect((await accounts.unlink({ id: "../x" })).ok).toBe(false);
    expect((await accounts.unlink(null)).ok).toBe(false);
  });
});
