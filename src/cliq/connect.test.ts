import { describe, expect, it, vi } from "vitest";

import type { CliqAnyButton } from "./client.js";
import { CliqConnect, connectCommand, LINK_ANSWER, type ConnectDeps } from "./connect.js";
import type { TicketStatus } from "./cliq-links.js";

const NONCE = "N".repeat(32);
const SAM = { cliqUserId: "9001", orgId: "60001", name: "Sam" };

function setup(over: { statuses?: TicketStatus[]; now?: () => number } = {}) {
  const sent: Array<{ to: string; text: string; buttons?: CliqAnyButton[] }> = [];
  const statuses = [...(over.statuses ?? [])];
  let clock = 1_000_000_000_000;
  const links = {
    ticket: vi.fn(async () => ({ nonce: NONCE, url: `https://relay.example/cliq/connect?t=${NONCE}` })),
    status: vi.fn(async (): Promise<TicketStatus> => statuses.shift() ?? { state: "waiting" }),
    confirm: vi.fn(async (_n: string, _u: string, answer: "yes" | "no") => ({ ok: true, linked: answer === "yes" })),
    unlinkFromCliq: vi.fn(async () => true),
  };
  const deps: ConnectDeps = {
    links,
    dm: async (to, text, buttons) => void sent.push({ to, text, ...(buttons ? { buttons } : {}) }),
    buttonFunction: { name: "squeakbutton", owner: "owner@example.com" },
    now: over.now ?? (() => clock),
    sleep: async () => {
      clock += 4000;
    },
  };
  return { connect: new CliqConnect(deps), links, sent, advance: (ms: number) => (clock += ms) };
}

describe("connectCommand", () => {
  it("reads connect and unlink in the forms people type, and nothing else", () => {
    for (const t of ["connect", "Connect", "/squeak connect", "squeak connect", " /connect "])
      expect(connectCommand(t)).toBe("connect");
    for (const t of ["unlink", "/squeak unlink-me", "unlink-me", "unlink me"]) expect(connectCommand(t)).toBe("unlink");
    for (const t of ["", "connect me to the room", "radar", "disconnect", "/squeak"])
      expect(connectCommand(t)).toBeNull();
  });
});

describe("Connect card", () => {
  it("DMs one private card whose button opens the single-use link, never a code", async () => {
    const t = setup();
    await t.connect.offer(SAM);
    expect(t.links.ticket).toHaveBeenCalledWith(SAM);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.to).toBe("9001");
    expect(t.sent[0]!.buttons).toEqual([
      { label: "Connect Squeak", url: `https://relay.example/cliq/connect?t=${NONCE}` },
    ]);
    expect(t.sent[0]!.text).not.toMatch(/\b\d{6}\b/);
  });

  it("says nothing and throws nothing when Squeak's cloud refuses", async () => {
    const t = setup();
    t.links.ticket.mockRejectedValueOnce(new Error("refused"));
    await expect(t.connect.offer(SAM)).resolves.toBeUndefined();
    expect(t.sent).toEqual([]);
  });

  it("offers Connect once a day to someone who spoke without a link, and again the next day", async () => {
    const t = setup();
    await t.connect.nudge(SAM);
    await t.connect.nudge(SAM);
    expect(t.sent).toHaveLength(1);
    // Another person is nudged on their own account.
    await t.connect.nudge({ ...SAM, cliqUserId: "9002" });
    expect(t.sent).toHaveLength(2);
    t.advance(25 * 60 * 60 * 1000);
    await t.connect.nudge(SAM);
    expect(t.sent).toHaveLength(3);
  });
});

describe("the Cliq-side Yes", () => {
  it("asks 'Did you just connect Squeak as <email>?' in the DM once the person pressed Link", async () => {
    const t = setup({
      statuses: [{ state: "waiting" }, { state: "pending", email: "sam@example.com", cliqUserId: "9001" }],
    });
    await t.connect.offer(SAM);
    await vi.waitFor(() => expect(t.sent).toHaveLength(2));
    expect(t.sent[1]!.to).toBe("9001");
    expect(t.sent[1]!.text).toBe("Did you just connect Squeak as sam@example.com?");
    const keys = (t.sent[1]!.buttons ?? []).map((b) => ("key" in b ? b.key : ""));
    expect(keys).toEqual([`link:yes:${NONCE}`, `link:no:${NONCE}`]);
    expect(keys.every((k) => LINK_ANSWER.test(k))).toBe(true);
  });

  it("links only on a Yes from the same Cliq user", async () => {
    const t = setup({ statuses: [{ state: "pending", email: "sam@example.com", cliqUserId: "9001" }] });
    await t.connect.offer(SAM);
    await vi.waitFor(() => expect(t.sent).toHaveLength(2));
    // Another Cliq user tapping the card is not heard.
    await t.connect.answer(`link:yes:${NONCE}`, "7777");
    expect(t.links.confirm).not.toHaveBeenCalled();
    await t.connect.answer(`link:yes:${NONCE}`, "9001");
    expect(t.links.confirm).toHaveBeenCalledWith(NONCE, "9001", "yes");
    expect(t.sent.at(-1)!.text).toBe("Connected as sam@example.com. You can post in the Room from Cliq now.");
    // A second tap finds nothing open.
    await t.connect.answer(`link:yes:${NONCE}`, "9001");
    expect(t.links.confirm).toHaveBeenCalledTimes(1);
  });

  it("a No cancels and says nothing was linked", async () => {
    const t = setup({ statuses: [{ state: "pending", email: "sam@example.com", cliqUserId: "9001" }] });
    await t.connect.offer(SAM);
    await vi.waitFor(() => expect(t.sent).toHaveLength(2));
    await t.connect.answer(`link:no:${NONCE}`, "9001");
    expect(t.links.confirm).toHaveBeenCalledWith(NONCE, "9001", "no");
    expect(t.sent.at(-1)!.text).toBe("Cancelled. Nothing was linked.");
  });

  it("ignores an answer for a card this Mac never made, and a malformed key", async () => {
    const t = setup();
    await t.connect.answer(`link:yes:${NONCE}`, "9001");
    await t.connect.answer("link:yes:short", "9001");
    expect(t.links.confirm).not.toHaveBeenCalled();
  });

  it("tells the person when the relay says the link ran out", async () => {
    const t = setup({ statuses: [{ state: "pending", email: "sam@example.com", cliqUserId: "9001" }] });
    t.links.confirm.mockRejectedValueOnce(new Error("expired"));
    await t.connect.offer(SAM);
    await vi.waitFor(() => expect(t.sent).toHaveLength(2));
    await t.connect.answer(`link:yes:${NONCE}`, "9001");
    expect(t.sent.at(-1)!.text).toBe("That link expired. Type connect to try again.");
  });
});

describe("unlink", () => {
  it("removes the typing person's own link and says so in their DM", async () => {
    const t = setup();
    await t.connect.unlink(SAM);
    expect(t.links.unlinkFromCliq).toHaveBeenCalledWith({ orgId: "60001", cliqUserId: "9001" });
    expect(t.sent[0]).toMatchObject({ to: "9001", text: "Disconnected. Type connect to link again." });
    t.links.unlinkFromCliq.mockResolvedValueOnce(false);
    await t.connect.unlink(SAM);
    expect(t.sent[1]!.text).toBe("Squeak had no link for you.");
  });
});
