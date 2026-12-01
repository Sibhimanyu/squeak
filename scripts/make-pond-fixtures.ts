/**
 * Regenerate the Mac client's fixtures of every pond route's real answer
 * (macos/Tests/SqueakMacCoreTests/Fixtures/ponds/*.json): two Macs (an owner and a member) and a browser member over an
 * in-memory Realtime Database, each Mac behind a real NativeServer with the Flotilla routes mounted. The Swift tests
 * decode exactly these files through PondsClient. Run after changing a route's shape:
 *
 *   npx tsx scripts/make-pond-fixtures.ts           write the fixtures
 *   npx tsx scripts/make-pond-fixtures.ts --check   regenerate in memory; exit 1 if a checked-in file differs
 *
 * The run is deterministic, and only here (no production file has a randomness hook): for the length of a run this
 * script swaps `node:crypto`'s randomBytes, randomUUID and generateKeyPairSync, and `Date`, for a seeded source and a clock
 * it moves itself, then restores them. The same code writes the same bytes (scripts/make-pond-fixtures.test.ts runs the
 * check).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { admitMember } from "../src/flotilla/admit-member.test-fixture.js";
import { FlotillaBridge } from "../src/flotilla/bridge.js";
import { hostPortFor } from "../src/flotilla/index.js";
import { FlotillaRoutes } from "../src/flotilla/mount.js";
import { FlotillaService, type AccountPort } from "../src/flotilla/service.js";
import { SessionHost } from "../src/native/host.js";
import { NativeServer } from "../src/native/server.js";
import { NativeStore } from "../src/native/store.js";
import type { Runner, RunnerHooks } from "../src/native/types.js";
import { WorkspaceManager } from "../src/native/workspaces.js";
import { FakeRtdb } from "../src/remote/fake-rtdb.js";
import { RtdbRest } from "../src/remote/rtdb-rest.js";

// A name is the signed-in account's (docs/ponds.md, "Names"), so each person here is signed in as themselves.
const named = (name: string): AccountPort => ({
  name: () => name,
  email: () => `${name.toLowerCase()}@example.com`,
  names: async () => ({}),
});

export const PONDS_DIR = path.resolve("macos/Tests/SqueakMacCoreTests/Fixtures/ponds");

/** SHA-256 in counter mode over a seed: the same bytes in the same order, every run. */
function seededBytes(seed: string): (n: number) => Buffer {
  let counter = 0;
  return (n) => {
    const out: Buffer[] = [];
    for (let have = 0; have < n; have += 32) {
      out.push(crypto.createHash("sha256").update(`${seed}:${counter++}`).digest());
    }
    return Buffer.concat(out).subarray(0, n);
  };
}

/** A real P-256 key pair whose scalar comes from the seeded stream. */
function seededKeyPair(bytes: (n: number) => Buffer): { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject } {
  const ecdh = crypto.createECDH("prime256v1");
  for (;;) {
    try {
      ecdh.setPrivateKey(bytes(32));
      break;
    } catch {
      // A scalar outside 1..n-1 (about 2^-32): draw again.
    }
  }
  const pub = ecdh.getPublicKey();
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: pub.subarray(1, 33).toString("base64url"),
    y: pub.subarray(33, 65).toString("base64url"),
  };
  return {
    publicKey: crypto.createPublicKey({ key: jwk, format: "jwk" }),
    privateKey: crypto.createPrivateKey({
      key: { ...jwk, d: ecdh.getPrivateKey().toString("base64url") },
      format: "jwk",
    }),
  };
}

/**
 * Every fixture this script owns, as `name.json` to its bytes. The wall clock, `randomBytes`, `randomUUID` and EC key
 * generation are pinned for the length of the run (the Flotilla and native code read them directly), and always restored.
 */
export async function buildPondFixtures(): Promise<Map<string, string>> {
  const RealDate = Date;
  const c = crypto as unknown as Record<string, unknown>;
  const real = { randomBytes: c.randomBytes, randomUUID: c.randomUUID, generateKeyPairSync: c.generateKeyPairSync };
  const realBytes = crypto.randomBytes;
  const realKeys = crypto.generateKeyPairSync;
  const bytes = seededBytes("squeak pond fixtures v1");
  // Time stands still at the script's clock; `build` moves it between steps.
  class FixedDate extends RealDate {
    constructor(...args: unknown[]) {
      super(...((args.length === 0 ? [fixedNow] : args) as [number]));
    }
    static override now(): number {
      return fixedNow;
    }
  }
  globalThis.Date = FixedDate as DateConstructor;
  // Synchronous draws are seeded; the callback form (not used by this code) keeps the real source.
  c.randomBytes = (n: number, cb?: unknown) =>
    cb ? (realBytes as unknown as (n: number, cb: unknown) => unknown)(n, cb) : bytes(n);
  c.randomUUID = () => {
    const b = bytes(16);
    b[6] = (b[6]! & 0x0f) | 0x40;
    b[8] = (b[8]! & 0x3f) | 0x80;
    const h = b.toString("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  c.generateKeyPairSync = (type: string, options: unknown) =>
    type === "ec" ? seededKeyPair(bytes) : (realKeys as unknown as (t: string, o: unknown) => unknown)(type, options);
  syncBuiltinESMExports();
  try {
    return await build();
  } finally {
    globalThis.Date = RealDate;
    Object.assign(c, real);
    syncBuiltinESMExports();
  }
}

/** The pinned clock (ms); `build` advances it. */
let fixedNow = 0;

async function build(): Promise<Map<string, string>> {
  // A fixed clock the script moves itself, one second per step (a hold lasts two minutes), so no timestamp is the wall clock's.
  fixedNow = Date.UTC(2026, 0, 1, 12, 0, 0);
  const now = () => fixedNow;
  const step = () => {
    fixedNow += 1_000;
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pond-fixtures-"));

  const rtdb = new FakeRtdb();
  const dbUrl = await rtdb.start();

  async function mac(name: string, nest: string) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir, { recursive: true });
    const store = new NativeStore(":memory:");
    const host = new SessionHost({
      store,
      runnerFactory: (_s, h: RunnerHooks): Runner => ({
        canSteer: false,
        send: async () => h.onStatus("working"),
        steer: async () => false,
        interrupt: async () => {},
        setPermissionMode: async () => {},
        close: async () => {},
      }),
    });
    const service = new FlotillaService({
      store: new RtdbRest(dbUrl),
      supportDir: dir,
      account: named(name),
      nest,
      now,
    });
    const bridge = new FlotillaBridge(service, hostPortFor({ host, store, tools: {} as never }), {
      flushMs: 60_000,
      now,
    });
    bridge.start();
    const routes = new FlotillaRoutes({
      service,
      bridge,
      remoteOf: async () => "git@github.com:acme/orchard.git",
      startOwn: async () => {
        throw new Error("unused");
      },
      heartbeatMs: 50,
    });
    const tokenPath = path.join(dir, "token");
    const server = new NativeServer({
      host,
      store,
      workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
      tokenPath,
      port: 0,
      routines: false,
      flotilla: routes,
    });
    const port = await server.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), "x-squeak-token": token },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    };
    return {
      service,
      bridge,
      host,
      store,
      call,
      stop: async () => {
        bridge.stop();
        service.stop();
        await server.stop();
        await host.stop();
      },
    };
  }

  const files = new Map<string, string>();
  function save(name: string, r: { status: number; json: unknown }, expect = 200): void {
    if (r.status !== expect) throw new Error(`${name}: wanted ${expect}, got ${r.status} ${JSON.stringify(r.json)}`);
    files.set(`${name}.json`, JSON.stringify(r.json, null, 2) + "\n");
    step();
  }

  const A = await mac("Sibhi", "Sibhi's Mac");
  const B = await mac("Aarav", "Aarav's Mac");
  // A browser member: no Nest, no server.
  const W = new FlotillaService({
    store: new RtdbRest(dbUrl),
    supportDir: path.join(tmp, "web"),
    account: named("Vera"),
    nest: null,
    now,
  });

  // 1. create, list
  const made = await A.call("POST", "/native/ponds", { name: "Orchard", projectId: "proj-1", rootPath: "/w/orchard" });
  save("create", made, 201);
  const id = made.json.pond.id as string;
  save("list-empty-flock", await A.call("GET", "/native/ponds"));
  // 2. the people: a member and a viewer in a browser (the way in is email through the relay; here they are written)
  await admitMember(A.service, B.service, id, "member");
  await admitMember(A.service, W, id, "viewer");

  // 4. a shared thread with events, a question, and a private one
  const s = A.store.createSession({
    cwd: "/w/orchard",
    agent: "claude",
    model: "opus-5",
    permissionMode: "default",
    title: "Fix irrigation",
  });
  await A.host.send(s.id, "Fix the irrigation timer");
  A.host.post(s.id, "assistant", {
    message: {
      content: [
        { type: "text", text: "Looking at the timer." },
        { type: "tool_use", id: "tu1", name: "Read", input: { file_path: "/w/orchard/timer.ts" } },
      ],
    },
  });
  A.host.post(s.id, "user", { message: { content: [{ type: "tool_result", tool_use_id: "tu1" }] } });
  const shared = await A.call("POST", `/native/ponds/${id}/share`, { sessionId: s.id });
  save("share", shared, 201);
  const tid = shared.json.thread.id as string;
  const q = A.store.createRequest(s.id, "question", {
    toolName: "AskUserQuestion",
    input: { questions: [{ question: "Which port?", options: [{ label: "3000" }, { label: "4000" }] }] },
  });
  A.host.emit("event", { type: "request", sessionId: s.id, request: q });
  await A.bridge.flush();
  save("events", await A.call("GET", `/native/ponds/${id}/threads/${tid}/events?after=0`));
  save("events-resume", await B.call("GET", `/native/ponds/${id}/threads/${tid}/events?after=3`));
  save(
    "message",
    await B.call("POST", `/native/ponds/${id}/threads/${tid}/messages`, { text: "Use port 4000", mode: "queue" }),
  );
  save(
    "message-own",
    await A.call("POST", `/native/ponds/${id}/threads/${tid}/messages`, { text: "Carry on", mode: "steer" }),
  );

  // 5. holds: B holds the question; A is refused and so is A's answer
  save("hold", await B.call("POST", `/native/ponds/${id}/threads/${tid}/hold`, { requestId: q.id }));
  save("hold-conflict", await A.call("POST", `/native/ponds/${id}/threads/${tid}/hold`, { requestId: q.id }), 409);
  save(
    "answer-conflict",
    await A.call("POST", `/native/ponds/${id}/threads/${tid}/answers`, { requestId: q.id, answer: "3000" }),
    409,
  );
  save("presence", await B.call("POST", `/native/ponds/${id}/presence`, { viewing: tid, typing: tid }));
  await A.service.setPresence(id, { viewing: tid });

  // 6. a private thread of the owner's
  const p = A.store.createSession({
    cwd: "/w/orchard",
    agent: "codex",
    model: "gpt-5",
    permissionMode: "default",
    title: "Scratch",
  });
  save("share-private", await A.call("POST", `/native/ponds/${id}/share`, { sessionId: p.id, private: true }), 201);
  await A.bridge.flush();

  // 7. every view of the pond
  save("detail-owner", await A.call("GET", `/native/ponds/${id}`));
  save("detail-member", await B.call("GET", `/native/ponds/${id}`));
  save("list", await A.call("GET", "/native/ponds"));

  // 8. a visibility change, and a removal
  save("visibility", await A.call("POST", `/native/ponds/${id}/threads/${tid}/visibility`, { private: false }));
  const members = (await A.service.view(id)).members;
  const vera = members.find((m) => m.name === "Vera")!;
  save("remove-member", await A.call("DELETE", `/native/ponds/${id}/members/${vera.id}`));

  await A.stop();
  await B.stop();
  await rtdb.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
  return files;
}

/** The names of the checked-in files that differ from a fresh run (or are missing). */
export function differing(fresh: Map<string, string>, dir = PONDS_DIR): string[] {
  const bad: string[] = [];
  for (const [file, text] of fresh) {
    const have = fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), "utf8") : null;
    if (have !== text) bad.push(file);
  }
  return bad;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fresh = await buildPondFixtures();
  if (process.argv.includes("--check")) {
    const bad = differing(fresh);
    if (bad.length > 0) {
      console.error(`pond fixtures are stale: ${bad.join(", ")}\nRun: npx tsx scripts/make-pond-fixtures.ts`);
      process.exit(1);
    }
    console.log(`${fresh.size} pond fixtures are current`);
  } else {
    fs.mkdirSync(PONDS_DIR, { recursive: true });
    for (const [file, text] of fresh) fs.writeFileSync(path.join(PONDS_DIR, file), text);
    console.log(`saved ${fresh.size} fixtures to ${PONDS_DIR}`);
  }
}
