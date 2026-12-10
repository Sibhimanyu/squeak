// The Owner's Mac and the relay's invite record (#126): invites go out through the relay, People is drawn from the record,
// a join and a decline each say one line in the Room (a withdrawal and an expiry say nothing), and every refusal keeps the
// relay's plain sentence.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ChannelDoc, CloudStore } from "../cloud/store.js";
import { InviteRefused, type InviteRecord, type InviteState, type PondInvites } from "./invites-port.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaService } from "./service.js";
import type { Ripple } from "./types.js";

const LOCATION = { provider: "firebase" as const, databaseUrl: "https://squeak-test-default-rtdb.firebaseio.com" };
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** The relay's invite record, in memory: what `PondInvites` answers, and what a test flips to play the invitee. */
function fakeRelay() {
  const records = new Map<string, InviteRecord>();
  const calls: string[] = [];
  let n = 0;
  const known = new Set<string>();
  const port: PondInvites = {
    async ensurePond(pondId, name) {
      calls.push(`share ${name}`);
      known.add(pondId);
      return "shared";
    },
    async create(pondId, input) {
      calls.push(`create ${input.emails.join(",")} ${input.role}`);
      // The relay refuses a Pond it was not told about.
      if (!known.has(pondId)) throw new InviteRefused("This Pond isn't shared yet.", 404);
      return input.emails.map((email) => {
        if (email === "in@example.com")
          return {
            email,
            ok: false as const,
            status: "already-member" as const,
            message: `${email} is already in this Pond.`,
          };
        const invite: InviteRecord = {
          id: `i${++n}`,
          email,
          role: input.role,
          state: "pending",
          invitedBy: "me",
          createdAt: 1000,
          expiresAt: 9000,
          settledAt: 0,
        };
        records.set(invite.id, invite);
        return { email, ok: true as const, status: "invited" as const, invite };
      });
    },
    async list() {
      calls.push("list");
      return [...records.values()];
    },
    async resend(_pondId, id) {
      calls.push(`resend ${id}`);
      const invite = records.get(id);
      if (!invite || invite.state !== "pending") throw new InviteRefused("That invitation is no longer waiting.", 409);
      return { invite, mailed: true };
    },
    async withdraw(_pondId, id) {
      calls.push(`withdraw ${id}`);
      return set(id, "withdrawn");
    },
    async again(_pondId, id, role) {
      calls.push(`again ${id} ${role ?? ""}`);
      const old = records.get(id)!;
      records.delete(id);
      const invite: InviteRecord = { ...old, id: `i${++n}`, state: "pending", settledAt: 0, role: role ?? old.role };
      records.set(invite.id, invite);
      return { invite, mailed: true };
    },
  };
  const set = (id: string, state: InviteState, extra: Partial<InviteRecord> = {}): InviteRecord => {
    const next = { ...records.get(id)!, state, settledAt: 5000, ...extra };
    records.set(id, next);
    return next;
  };
  return { port, records, calls, set };
}

function make(options: { cloud?: boolean; relay?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "people-invites-"));
  dirs.push(dir);
  const docs = new Map<string, ChannelDoc>();
  const store: CloudStore = {
    get: async (p) => docs.get(p) ?? null,
    set: async (p, doc) => void docs.set(p, doc),
    list: async (c) =>
      [...docs].filter(([k]) => k.startsWith(`${c}/`)).map(([k, doc]) => ({ id: k.slice(c.length + 1), doc })),
    delete: async (p) => void docs.delete(p),
    watch: () => () => undefined,
  };
  const relay = fakeRelay();
  const service = new FlotillaService({
    store,
    supportDir: dir,
    account: named("Sibhi"),
    nest: "mac",
    location: LOCATION,
    ...(options.relay === false ? {} : { invites: relay.port }),
  });
  const lines: Array<Ripple & { pondId: string }> = [];
  service.on("line", (pondId: string, ripple: Ripple) => lines.push({ ...ripple, pondId }));
  return { service, relay, lines, docs, dir };
}

describe("inviting by email through the relay", () => {
  it("publishes a local Pond first, sends the addresses with the role and the Pond's name, and returns each address's answer", async () => {
    const { service, relay, docs } = make();
    const pond = service.ensureLocalPond({ name: "greenroom", projectId: "p1" });
    const r = await service.invites.inviteEmails(pond.id, ["asha@example.com", "in@example.com"], "viewer");
    expect([...docs.keys()].some((k) => k.endsWith("/pond/meta"))).toBe(true);
    // Shared first, then invited: the invite no longer carries the Pond's name (the relay refuses a Pond it was not told about).
    expect(relay.calls).toEqual(["share greenroom", "create asha@example.com,in@example.com viewer"]);
    expect(r.results[0]).toMatchObject({ ok: true, status: "invited", invite: { state: "pending", role: "viewer" } });
    expect(r.results[1]).toEqual({
      email: "in@example.com",
      ok: false,
      status: "already-member",
      message: "in@example.com is already in this Pond.",
    });
  });
});

describe("Room lines for a join and a decline", () => {
  const lineTexts = (lines: Ripple[]) => lines.map((l) => `${l.onBehalf?.name ?? "?"} ${l.text} (${l.kind})`);

  it("says a join and a decline once each, never a withdrawal, an expiry or a pending invite", async () => {
    const { service, relay, lines } = make();
    const pond = service.ensureLocalPond({ name: "greenroom", projectId: "p1" });
    await service.invites.inviteEmails(
      pond.id,
      ["asha@example.com", "bea@example.com", "cy@example.com", "di@example.com", "ed@example.com"],
      "member",
    );
    await service.invites.people(pond.id);
    expect(lines.filter((l) => l.kind === "joined" || l.kind === "invite")).toEqual([]);
    relay.set("i1", "joined", { name: "Asha", userId: "u-asha" });
    relay.set("i2", "declined", { name: "Bea" });
    relay.set("i3", "withdrawn");
    relay.set("i4", "expired");
    await service.invites.people(pond.id);
    await service.invites.people(pond.id); // reading again says nothing more
    expect(lineTexts(lines.filter((l) => l.kind === "joined" || l.kind === "invite"))).toEqual([
      "Asha joined (joined)",
      "Bea declined the invitation (invite)",
    ]);
  });
});
