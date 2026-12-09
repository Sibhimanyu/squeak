import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { ChannelDoc, CloudStore } from "../cloud/store.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaService, type AccountPort } from "./service.js";

// A person's name has one source: their Squeak account (name, else email). Nothing on the Mac or in a pond can change how a person is shown.
const LOCATION = { provider: "firebase" as const, databaseUrl: "https://squeak-test-default-rtdb.firebaseio.com" };

function memoryStore(): CloudStore {
  const docs = new Map<string, ChannelDoc>();
  return {
    get: async (p) => docs.get(p) ?? null,
    set: async (p, doc) => void docs.set(p, doc),
    list: async (c) =>
      [...docs].filter(([k]) => k.startsWith(`${c}/`)).map(([k, doc]) => ({ id: k.slice(c.length + 1), doc })),
    delete: async (p) => void docs.delete(p),
    watch: () => () => undefined,
  };
}

function account(state: { name: string | null; email: string | null }): AccountPort {
  return {
    name: () => state.name,
    email: () => state.email,
    names: async () => ({ names: {} }),
  };
}

function make(acct: AccountPort | null, displayName = "mac-login-name", dir?: string) {
  return new FlotillaService({
    store: memoryStore(),
    supportDir: dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "name-source-")),
    displayName,
    nest: "mac",
    location: LOCATION,
    ...(acct ? { account: acct } : {}),
  });
}

describe("a person's name is their account's", () => {
  it("shows the account name, never the Mac's own label", async () => {
    const s = make(account({ name: "Sibhi M", email: "sibhi@example.com" }), "Computer User");
    expect(s.me.name).toBe("Sibhi M");
    const pond = await s.createPond({ name: "P", projectId: "proj-P" });
    const me = (await s.view(pond.id)).members.find((m) => m.you)!;
    expect(me.name).toBe("Sibhi M");
    expect(me.email).toBe("sibhi@example.com");
  });

  it("shows the part of the email before the @ when the account has no name, owner included (never the address)", async () => {
    const s = make(account({ name: null, email: "sibhi@example.com" }));
    expect(s.me.name).toBe("Sibhi");
    const pond = await s.createPond({ name: "P", projectId: "proj-P" });
    const v = await s.view(pond.id);
    expect(v.members.find((m) => m.you)!.name).toBe("Sibhi");
    expect(v.me.name).toBe("Sibhi");
  });

  describe("a member", () => {
    it("is shown by their account's name, with its email", async () => {
      const store = memoryStore();
      const mk = (label: string, owner: boolean) =>
        new FlotillaService({
          store,
          supportDir: fs.mkdtempSync(path.join(os.tmpdir(), "name-source-")),
          account: named(label, `${label.toLowerCase()}@example.test`),
          nest: `${label}-mac`,
          ...(owner ? { location: LOCATION } : {}),
          storeFor: () => store,
        });
      const owner = mk("Owner", true);
      const pond = await owner.createPond({ name: "P", projectId: "proj-P" });
      await admitMember(owner, mk("Bea", false), pond.id, "member");
      const bea = (await owner.view(pond.id)).members.find((m) => !m.you)!;
      expect(bea).toMatchObject({ name: "Bea", email: "bea@example.test" });
    });
  });
});
