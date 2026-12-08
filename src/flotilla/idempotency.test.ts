import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { Room } from "../native/room.js";
import { RoomTasks } from "../native/room-tasks.js";
import { NativeStore } from "../native/store.js";
import type { SessionRow } from "../native/types.js";
import { randomId, sealAt, signedText, signText } from "./crypto.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { IDEMPOTENCY_KEEP_MS, IdempotencyLedger, memoryKeys } from "./idempotency.js";
import { named } from "./named-account.test-fixture.js";
import { RoomSync } from "./room-sync.js";
import { FlotillaService } from "./service.js";
import type { Role } from "./types.js";

let rtdb: FakeRtdb;
let url: string;
const dirs: string[] = [];
beforeAll(async () => {
  rtdb = new FakeRtdb();
  url = await rtdb.start();
});
afterAll(async () => {
  await rtdb.stop();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

interface Mac {
  dir: string;
  service: FlotillaService;
}
function mac(name: string): Mac {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-idem-"));
  dirs.push(dir);
  const service = new FlotillaService({ store: new RtdbRest(url), supportDir: dir, account: named(name), nest: name });
  return { dir, service };
}

/** A signed document written as `who` would write it (a command in `tcmds`, an ask in `rposts`). */
async function rawDoc(who: Mac, pondId: string, kind: string, id: string, value: unknown) {
  const identity = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "identity.json"), "utf8")).identity;
  const pond = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId];
  const docPath = `channels/${pondId}/${kind}/${id}`;
  const box = `${pond.current}.${sealAt(pond.keys[String(pond.current)], docPath, value)}`;
  await new RtdbRest(url).set(docPath, {
    box,
    sig: signText(identity.privateKey, signedText(docPath, box)),
    device: who.service.me.id,
    at: Date.now(),
  });
}

const startCommand = (who: Mac, pondId: string, key: string | undefined, text = "build it") => {
  const id = randomId(12);
  const now = Date.now();
  return rawDoc(who, pondId, "tcmds", id, {
    id,
    kind: "start",
    threadId: "",
    issuedAt: now,
    expiresAt: now + 60_000,
    nonce: randomId(12),
    text,
    agent: "claude",
    model: "m",
    requestId: randomId(8),
    ...(key ? { key } : {}),
  });
};

/** A pond whose Members may start Ducks, with the Owner's Mac running every command it is given (`runCommands`). */
async function world(members: string[] = ["Aarav"]) {
  const A = mac("Sibhi");
  const pond = await A.service.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
  const others: Mac[] = [];
  for (const name of members) {
    const m = mac(name);
    await admitMember(A.service, m.service, pond.id, "member");
    others.push(m);
  }
  await A.service.setPolicy(pond.id, { startDucks: "members" });
  for (const m of others) await m.service.refresh(pond.id);
  const starts: string[] = [];
  const state = { fail: 0, gate: null as Promise<void> | null };
  A.service.setOwnerStarter(async (_pond, request) => {
    if (state.gate) await state.gate;
    if (state.fail > 0) {
      state.fail -= 1;
      throw new Error("could not start");
    }
    starts.push(request.memberId);
    return `duck-${starts.length}`;
  });
  return { A, others, pondId: pond.id, starts, state };
}

const asMember = (m: Mac, role: Role = "member") => ({ id: m.service.me.id, name: "x", role });

describe("a repeated start with the same key starts one Duck (21.6b)", () => {
  it("two start commands with different nonces and the same key reach receiveStart; the starter runs once", async () => {
    const w = await world();
    const [B] = w.others as [Mac];
    await startCommand(B, w.pondId, "key-one-0001");
    await startCommand(B, w.pondId, "key-one-0001");
    const seen: Array<string | undefined> = [];
    const outcomes = await w.A.service.processCommands(w.pondId, async (v) => {
      seen.push(await w.A.service.receiveStart(w.pondId, asMember(B), v.cmd));
    });
    expect(outcomes.map((o) => o.ok)).toEqual([true, true]);
    expect(w.starts).toEqual([B.service.me.id]);
    // The second one was handed the first Duck.
    expect(seen).toEqual(["duck-1", "duck-1"]);
  });

  it("a start without a key behaves as before: each one starts", async () => {
    const w = await world();
    const [B] = w.others as [Mac];
    await startCommand(B, w.pondId, undefined);
    await startCommand(B, w.pondId, undefined);
    await w.A.service.processCommands(w.pondId, async (v) => {
      await w.A.service.receiveStart(w.pondId, asMember(B), v.cmd);
    });
    expect(w.starts).toHaveLength(2);
  });

  it("a failed first start leaves the key unwritten, so the retry runs", async () => {
    const w = await world();
    const [B] = w.others as [Mac];
    w.state.fail = 1;
    const cmd = { id: "c1", kind: "start" as const, threadId: "", issuedAt: 0, expiresAt: 0, nonce: "n1" };
    const ask = { ...cmd, text: "go", agent: "claude" as const, model: "m", key: "key-retry-001" };
    await expect(w.A.service.receiveStart(w.pondId, asMember(B), ask)).rejects.toThrow("could not start");
    expect(w.starts).toEqual([]);
    await expect(w.A.service.receiveStart(w.pondId, asMember(B), { ...ask, nonce: "n2" })).resolves.toBe("duck-1");
    expect(w.starts).toHaveLength(1);
  });

  it("two starts with the same key at once start one Duck and both get it", async () => {
    const w = await world();
    const [B] = w.others as [Mac];
    let open!: () => void;
    w.state.gate = new Promise<void>((resolve) => (open = resolve));
    const ask = { id: "c1", kind: "start" as const, threadId: "", issuedAt: 0, expiresAt: 0, nonce: "n1" };
    const base = { ...ask, text: "go", agent: "claude" as const, model: "m", key: "key-race-0001" };
    const first = w.A.service.receiveStart(w.pondId, asMember(B), base);
    const second = w.A.service.receiveStart(w.pondId, asMember(B), { ...base, id: "c2", nonce: "n2" });
    await new Promise((r) => setTimeout(r, 20));
    expect(w.starts).toEqual([]);
    open();
    expect(await Promise.all([first, second])).toEqual(["duck-1", "duck-1"]);
    expect(w.starts).toHaveLength(1);
  });

  it("an in-flight start that fails lets the waiting twin run its own turn", async () => {
    const w = await world();
    const [B] = w.others as [Mac];
    let open!: () => void;
    w.state.gate = new Promise<void>((resolve) => (open = resolve));
    w.state.fail = 1;
    const base = {
      id: "c1",
      kind: "start" as const,
      threadId: "",
      issuedAt: 0,
      expiresAt: 0,
      nonce: "n1",
      text: "go",
      agent: "claude" as const,
      model: "m",
      key: "key-twin-0001",
    };
    const first = w.A.service.receiveStart(w.pondId, asMember(B), base).catch((e: Error) => e.message);
    const second = w.A.service.receiveStart(w.pondId, asMember(B), { ...base, id: "c2", nonce: "n2" });
    open();
    expect(await first).toBe("could not start");
    expect(await second).toBe("duck-1");
  });

  it("the same key from two senders starts two Ducks", async () => {
    const w = await world(["Aarav", "Vera"]);
    const [B, C] = w.others as [Mac, Mac];
    const base = {
      id: "c1",
      kind: "start" as const,
      threadId: "",
      issuedAt: 0,
      expiresAt: 0,
      nonce: "n1",
      text: "go",
      agent: "claude" as const,
      model: "m",
      key: "key-shared-01",
    };
    await w.A.service.receiveStart(w.pondId, asMember(B), base);
    await w.A.service.receiveStart(w.pondId, asMember(C), { ...base, nonce: "n2" });
    expect(w.starts.sort()).toEqual([B.service.me.id, C.service.me.id].sort());
  });

  it("a queued ask (applyMemberAct) with the same key starts one Duck", async () => {
    const w = await world();
    const [B] = w.others as [Mac];
    const act = { key: "key-act-00001", start: { requestId: "r1", text: "go", agent: "claude" as const, model: "m" } };
    await w.A.service.applyMemberAct(w.pondId, asMember(B), act);
    await w.A.service.applyMemberAct(w.pondId, asMember(B), { ...act, start: { ...act.start, requestId: "r2" } });
    expect(w.starts).toHaveLength(1);
  });
});

describe("a repeated command with the same key is acknowledged without running again", () => {
  it("a message command (and a send of the same key) runs once; the repeat is ok and consumes its nonce", async () => {
    const w = await world();
    const [B] = w.others as [Mac];
    // A thread of the Owner's Mac to talk to.
    const thread = {
      sessionId: "s1",
      title: "T",
      private: false,
      ...{ starter: w.A.service.me.id },
    };
    const pond = (
      w.A.service as unknown as { pondsFile: { data: { ponds: Record<string, { threads: Record<string, unknown> }> } } }
    ).pondsFile.data.ponds[w.pondId]!;
    pond.threads.t1 = thread;
    await w.A.service.setPolicy(w.pondId, { reachDucks: "direct" });
    await B.service.refresh(w.pondId);
    const send = (key: string | undefined) => {
      const id = randomId(12);
      const now = Date.now();
      return rawDoc(B, w.pondId, "tcmds", id, {
        id,
        kind: "message",
        threadId: "t1",
        issuedAt: now,
        expiresAt: now + 60_000,
        nonce: randomId(12),
        text: "hello",
        ...(key ? { key } : {}),
      });
    };
    await send("key-msg-00001");
    await send("key-msg-00001");
    let ran = 0;
    const outcomes = await w.A.service.processCommands(w.pondId, async () => void (ran += 1));
    expect(ran).toBe(1);
    expect(outcomes.map((o) => o.ok)).toEqual([true, true]);
  });
});

describe("room-sync ingest", () => {
  it("a repeated inbox document (same key, new id) is posted once; a refused one leaves the key free", async () => {
    const A = mac("Sibhi");
    const B = mac("Aarav");
    const store = new NativeStore(":memory:");
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "room-folder-"));
    dirs.push(folder);
    const project = store.createProject({ name: "site", rootPath: folder, defaultBranch: "main", kind: "folder" });
    const room = new Room({ store, ownerName: () => "Sibhi" });
    const tasks = new RoomTasks({
      store,
      room,
      settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
      send: async () => undefined,
      newThread: async () => ({}) as SessionRow,
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
      enabled: () => false,
    });
    const sync = new RoomSync({ service: A.service, room, tasks, store, debounceMs: 1 });
    sync.start();
    const pond = await A.service.createPond({ name: "Site", projectId: project.id });
    await admitMember(A.service, B.service, pond.id, "member");
    await B.service.refresh(pond.id);
    const ask = (id: string, key: string | undefined) =>
      rawDoc(B, pond.id, "rposts", id, { v: 1, id, text: "hello", at: Date.now(), ...(key ? { key } : {}) });
    await ask("000000001-a", "key-room-0001");
    await ask("000000002-b", "key-room-0001");
    await ask("000000003-c", undefined);
    await ask("000000004-d", undefined);
    await sync.drain(pond.id);
    const said = store.roomPosts(project.id, { limit: 50 }).filter((p) => p.authorName === "Aarav");
    expect(said.map((p) => p.id)).toEqual(["m-000000001-a", "m-000000003-c", "m-000000004-d"]);
    sync.stop();
  });
});

describe("the ledger", () => {
  it("purges keys older than seven days, on start and from time to time", async () => {
    const backend = memoryKeys();
    const clock = { t: 1_000_000_000_000 };
    const ledger = new IdempotencyLedger(backend, () => clock.t);
    await ledger.once("s", "key-old-0001", async () => "r");
    clock.t += IDEMPOTENCY_KEEP_MS - 1000;
    await ledger.once("s", "key-new-0001", async () => "r2");
    clock.t += 2000;
    // Not yet an hour since the last purge: nothing goes, even what is over seven days.
    await ledger.once("s", "key-soon-001", async () => "r4");
    expect(ledger.seen("s", "key-old-0001")).toBe("r");
    clock.t += 60 * 60 * 1000;
    // Over seven days for the first, not the second; the hourly purge has come due.
    await ledger.once("s", "key-other-01", async () => "r3");
    expect(ledger.seen("s", "key-old-0001")).toBeUndefined();
    expect(ledger.seen("s", "key-new-0001")).toBe("r2");
    // A fresh ledger over the same backend (a restart) purges at once.
    clock.t += IDEMPOTENCY_KEEP_MS;
    new IdempotencyLedger(backend, () => clock.t);
    expect(backend.get("s", "key-new-0001")).toBeUndefined();
  });

  it("without a key it just runs, every time", async () => {
    const ledger = new IdempotencyLedger(memoryKeys());
    let n = 0;
    await ledger.once("s", undefined, async () => String(++n));
    await ledger.once("s", undefined, async () => String(++n));
    expect(n).toBe(2);
  });
});
