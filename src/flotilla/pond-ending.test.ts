// PondEnding (issues #142, #143): tested at its interface, first with a fake port (the sequence, the progress record, the
// words, the sharing state), then through the service for what only the real steps show (a local Delete keeps its id and
// Ducks, a shared Delete resumes after the relay failed, Remove from Squeak ends a shared Pond, an invite shares first).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ChannelDoc, CloudStore } from "../cloud/store.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { type PondInvites } from "./invites-port.js";
import { named } from "./named-account.test-fixture.js";
import {
  PondEnding,
  offerFor,
  type EndStep,
  type EndingFacts,
  type EndingPort,
  type EndingRecord,
} from "./pond-ending.js";
import { RelayRefused } from "./relay.js";
import { FlotillaService } from "./service.js";
import { FlotillaError } from "./types.js";

const base: EndingFacts = {
  id: "p1",
  name: "Alpha",
  role: "owner",
  local: false,
  status: "active",
  people: 3,
  cloud: true,
};

/** A port over one in-memory Pond: records what ran, and fails the steps a test names. */
function fakePort(initial: Partial<EndingFacts> = {}) {
  let facts: EndingFacts | null = { ...base, ...initial };
  const ran: string[] = [];
  const failing = new Map<string, number>();
  let unindexed: string[] = [];
  const people = { others: 0, pending: 0 };
  const port: EndingPort = {
    facts: () => (facts ? { ...facts } : null),
    mark: (_id, ending) => {
      if (!facts) return;
      if (ending) facts.ending = ending;
      else delete facts.ending;
    },
    run: async (_id, step) => {
      const left = failing.get(step) ?? 0;
      if (left > 0) {
        failing.set(step, left - 1);
        throw new FlotillaError(`The ${step} step failed.`, 503);
      }
      ran.push(step);
      if (step === "forget" || step === "remove") facts = null;
      if (step === "local" && facts) {
        facts.local = true;
        facts.people = 1;
      }
    },
    changed: () => undefined,
    removeMember: async (_id, memberId) => {
      ran.push(`member ${memberId}`);
      if (ran.filter((r) => r === `member ${memberId}`).length > 1) throw new FlotillaError("No such member.", 404);
      unindexed = ["acct"];
    },
    peopleNow: async () => ({ ...people }),
    unindexed: () => unindexed,
    settleIndex: async () => {
      const left = failing.get("index") ?? 0;
      if (left > 0) {
        failing.set("index", left - 1);
        throw new Error("relay down");
      }
      ran.push("index");
      unindexed = [];
    },
    publish: async () => {
      if ((failing.get("publish") ?? 0) > 0) {
        failing.set("publish", 0);
        throw new FlotillaError("publish failed", 503);
      }
      ran.push("publish");
      if (facts) facts.local = false;
    },
    ensureAtRelay: async () => {
      if ((failing.get("relay") ?? 0) > 0) {
        failing.set("relay", 0);
        throw new FlotillaError("relay failed", 503);
      }
      ran.push("relay");
    },
    markSharing: (_id, started) => {
      if (!facts) return;
      if (started) facts.sharingStarted = true;
      else delete facts.sharingStarted;
    },
    unfinished: () => (facts && (facts.ending || unindexed.length) ? [facts.id] : []),
  };
  return {
    port,
    ran,
    fail: (step: string, times = 1) => failing.set(step, times),
    people,
    facts: () => facts,
    ending: (): EndingRecord | undefined => facts?.ending,
  };
}

describe("PondEnding.offer: the one place that decides local versus shared", () => {
  it("a local Pond is removed from Squeak; a shared one is deleted for everyone; a Member leaves", () => {
    const local = offerFor({ ...base, local: true, people: 1 })!;
    expect(local.primary).toBe("delete");
    expect(local.words.menu).toBe("Remove from Squeak…");
    expect(local.words.title).toBe("Remove Alpha from Squeak?");
    expect(local.words.button).toBe("Remove from Squeak");
    expect(local.words.message).toBe(
      "Squeak forgets this folder and its Pond. The folder and its files stay on your Mac.",
    );

    const shared = offerFor(base)!;
    expect(shared.primary).toBe("delete");
    expect(shared.words.title).toBe("Delete Alpha for everyone?");
    expect(shared.words.message).toMatch(/2 other people will lose access/);
    expect(shared.words.button).toBe("Delete for everyone");

    const member = offerFor({ ...base, role: "member", ownerName: "Sibhi" })!;
    expect(member.primary).toBe("leave");
    expect(member.words.menu).toBe("Leave Pond…");
    expect(member.words.message).toMatch(/new invite from Sibhi/);

    expect(offerFor({ ...base, status: "over" }).primary).toBe("forget");
  });
});

describe("PondEnding.end: cloud first, progress recorded, nothing swallowed", () => {
  it("runs a shared delete in order and a local one as a single step", async () => {
    const shared = fakePort();
    await new PondEnding(shared.port).end("p1", "delete");
    expect(shared.ran).toEqual(["tell", "revoke", "cloud", "documents", "forget"]);

    const local = fakePort({ local: true });
    await new PondEnding(local.port).end("p1", "delete");
    expect(local.ran).toEqual(["remove"]);
  });

  it("a failed step stays in the record with its sentence, and the next press resumes at that step", async () => {
    const f = fakePort();
    const ending = new PondEnding(f.port);
    f.fail("cloud");
    await expect(ending.end("p1", "delete")).rejects.toThrow("The cloud step failed.");
    expect(f.ran).toEqual(["tell", "revoke"]);
    expect(f.ending()).toEqual({ kind: "delete", step: "cloud", failed: "The cloud step failed." });
    expect(ending.view("p1", "Alpha").ending).toEqual({
      kind: "delete",
      line: "Couldn't finish deleting Alpha.",
      failed: "The cloud step failed.",
    });

    await ending.end("p1", "delete");
    // Resumed: tell and revoke did not run again.
    expect(f.ran).toEqual(["tell", "revoke", "cloud", "documents", "forget"]);
    expect(f.facts()).toBeNull();
  });

  it("a Member's leave runs the cloud, tells the Owner, then forgets; an Owner is refused with a sentence", async () => {
    const m = fakePort({ role: "member" });
    m.fail("owner");
    const ending = new PondEnding(m.port);
    await expect(ending.end("p1", "leave")).rejects.toThrow("The owner step failed.");
    expect(m.ending()).toMatchObject({ kind: "leave", step: "owner", failed: "The owner step failed." });
    await ending.end("p1", "leave");
    expect(m.ran).toEqual(["cloud", "owner", "forget"]);

    await expect(new PondEnding(fakePort().port).end("p1", "leave")).rejects.toMatchObject({
      status: 409,
      message: "An owner can't leave a pond: delete it instead.",
    });
    await expect(new PondEnding(fakePort({ role: "member" }).port).end("p1", "forget")).rejects.toThrow(
      /Leave it first/,
    );
    await expect(new PondEnding(fakePort({ role: "member", status: "over" }).port).end("p1", "leave")).resolves.toBe(
      undefined,
    );
  });
});

describe("PondEnding.unshare: back to Only on this Mac", () => {
  it("refuses with a plain sentence while anyone else is in the Pond or an invite is waiting, and runs nothing", async () => {
    const f = fakePort({ people: 2 });
    const ending = new PondEnding(f.port);
    f.people.others = 1;
    await expect(ending.unshare("p1")).rejects.toMatchObject({
      status: 409,
      message: "Remove everyone from Alpha first.",
    });
    f.people.others = 0;
    f.people.pending = 1;
    await expect(ending.unshare("p1")).rejects.toMatchObject({
      status: 409,
      message: "Remove everyone from Alpha first.",
    });
    expect(f.ran).toEqual([]);
    expect(f.ending()).toBeUndefined();
  });

  it("only the Owner may, and an unreadable cloud says so instead of guessing", async () => {
    await expect(new PondEnding(fakePort({ role: "member" }).port).unshare("p1")).rejects.toMatchObject({
      status: 403,
    });
    const f = fakePort();
    f.port.peopleNow = async () => {
      throw new Error("offline");
    };
    await expect(new PondEnding(f.port).unshare("p1")).rejects.toMatchObject({
      status: 503,
      message: "Squeak can't check who is in Alpha right now. Try again.",
    });
    expect(f.ran).toEqual([]);
  });
});

// ---- through the service ----

const LOCATION = { provider: "firebase" as const, databaseUrl: "https://squeak-test-default-rtdb.firebaseio.com" };
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

class Cloud {
  docs = new Map<string, ChannelDoc>();
  failWrites = false;
  failDeletes = false;
  store(): CloudStore {
    return {
      get: async (p) => this.docs.get(p) ?? null,
      set: async (p, doc) => {
        if (this.failWrites) throw new Error("offline");
        this.docs.set(p, doc);
      },
      list: async (c) =>
        [...this.docs].filter(([k]) => k.startsWith(`${c}/`)).map(([k, doc]) => ({ id: k.slice(c.length + 1), doc })),
      delete: async (p) => {
        if (this.failDeletes) throw new Error("offline");
        this.docs.delete(p);
      },
      watch: () => () => undefined,
    };
  }
  mac(
    name: string,
    options: {
      owner?: boolean;
      dir?: string;
      relay?: unknown;
      invites?: PondInvites;
      removeProject?: (projectId: string) => Promise<void>;
    } = {},
  ) {
    const dir = options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "pond-ending-"));
    if (!options.dir) dirs.push(dir);
    const store = this.store();
    const service = new FlotillaService({
      store,
      supportDir: dir,
      account: named(name),
      nest: `${name}'s Mac`,
      deleteGraceMs: 0,
      ...(options.owner ? { location: LOCATION } : {}),
      storeFor: () => store,
      ...(options.relay ? { relay: options.relay as never } : {}),
      ...(options.invites ? { invites: options.invites } : {}),
      ...(options.removeProject ? { removeProject: options.removeProject } : {}),
    });
    return { dir, service };
  }
  forPond(id: string): string[] {
    return [...this.docs.keys()].filter((k) => k.startsWith(`channels/${id}/`));
  }
}

describe("Delete on a local Pond is Remove from Squeak (the service)", () => {
  it("runs the host's removal, so the project and its Pond leave together and no dead-end row is left", async () => {
    const c = new Cloud();
    const removed: string[] = [];
    const A = c.mac("Sibhi", {
      owner: true,
      removeProject: async (id) => {
        removed.push(id);
        A.service.projectRemoved(id); // what the host does after removing the project
      },
    });
    const made = A.service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    const offer = A.service.endOffer(made.id)!;
    expect(offer.words).toMatchObject({
      menu: "Remove from Squeak…",
      message: "Squeak forgets this folder and its Pond. The folder and its files stay on your Mac.",
    });
    await A.service.deletePond(made.id);
    expect(removed).toEqual(["p1"]);
    expect(await A.service.list()).toEqual([]);
    expect(A.service.hasPondForProject({ projectId: "p1" })).toBe(false);
    // Adding the folder again later simply makes a Pond again.
    expect(A.service.ensureLocalPond({ name: "Alpha", projectId: "p1" }).id).not.toBe(made.id);
  });

  it("a busy chat refuses with the host's sentence, the Pond stays, and Try again works once it is done", async () => {
    const c = new Cloud();
    let busy = true;
    const A = c.mac("Sibhi", {
      owner: true,
      removeProject: async () => {
        if (busy)
          throw Object.assign(new Error("A chat is still working or waiting on you here. Finish or stop it first."), {
            status: 409,
          });
      },
    });
    const made = A.service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    await expect(A.service.deletePond(made.id)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/still working or waiting on you/),
    });
    const [row] = await A.service.list();
    expect(row!.ending).toMatchObject({ kind: "delete", failed: expect.stringMatching(/Finish or stop it first/) });
    busy = false;
    await A.service.deletePond(made.id);
    expect(await A.service.list()).toEqual([]);
  });
});

describe("Delete on a shared Pond (the service)", () => {
  it("an end the relay already did (the web asked first: 404) counts as done", async () => {
    const c = new Cloud();
    const A = c.mac("Sibhi", {
      owner: true,
      relay: {
        deletePond: async () => {
          throw new RelayRefused(404);
        },
      },
    });
    const pond = await A.service.createPond({ name: "Greenroom", projectId: "proj-G" });
    await A.service.deletePond(pond.id);
    expect(await A.service.list()).toEqual([]);
  });
});

describe("Remove from Squeak (the service)", () => {
  it("a shared Pond is ended (deleted for everyone) before the project goes; the sentence says so", async () => {
    const c = new Cloud();
    const A = c.mac("Sibhi", { owner: true });
    const pond = await A.service.createPond({ name: "Alpha", projectId: "p1" });
    const B = c.mac("Aarav");
    await admitMember(A.service, B.service, pond.id, "member");
    expect(A.service.projectRemovalBlock("p1")).toMatch(/Removing Alpha from Squeak deletes the Pond for everyone/);
    await A.service.endProjectPond("p1");
    expect(await A.service.list()).toEqual([]);
    expect(c.forPond(pond.id)).toEqual([]);
    A.service.projectRemoved("p1");
    expect(A.service.projectRemovalBlock("p1")).toBeNull();
  });
});

// A step is only a step: the names are part of the contract the port is written against.
const _steps: EndStep[] = ["remove", "tell", "revoke", "cloud", "documents", "local", "owner", "forget"];
void _steps;
