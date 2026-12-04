import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";
import { cachedStmt } from "./stmt-cache.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const open = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-log-"));
  dirs.push(dir);
  const store = new NativeStore(path.join(dir, "native.db"));
  return { store, db: rawDbForTests(store) };
};

const started = (turnId: string) => ({
  type: "turn.started" as const,
  turnId,
  promptMessageId: "m",
  text: "t",
  at: "2026-01-01T00:00:00Z",
});
const ended = (turnId: string) => ({
  type: "turn.ended" as const,
  turnId,
  outcome: "done" as const,
  at: "2026-01-01T00:00:01Z",
});

const OPEN_SQL = `SELECT s.session_id AS sid, s.turn_id AS tid FROM timeline_events s WHERE s.type='turn.started'
  AND NOT EXISTS (SELECT 1 FROM timeline_events e WHERE e.session_id=s.session_id AND e.turn_id=s.turn_id AND e.type='turn.ended')`;

describe("TimelineLog performance", () => {
  it("openTurns returns exactly the turns with no turn.ended, and uses the partial indexes", () => {
    const { db } = open();
    const log = new TimelineLog(db);
    for (const s of ["a", "b", "c"]) {
      for (let i = 0; i < 20; i++) {
        log.append(s, started(`${s}${i}`));
        if (i % 3 !== 0) log.append(s, ended(`${s}${i}`));
      }
    }
    // A turn id reused in another chat is open there even if ended elsewhere.
    log.append("d", started("a1"));
    const expected = db.prepare(OPEN_SQL).all() as Array<{ sid: string; tid: string }>;
    const got = log.openTurns();
    expect(got.length).toBe(3 * 7 + 1);
    expect(got).toEqual(expected.map((r) => ({ sessionId: r.sid, turnId: r.tid })));
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${OPEN_SQL}`).all() as Array<{ detail: string }>)
      .map((r) => r.detail)
      .join("\n");
    expect(plan).toContain("timeline_started");
    expect(plan).toContain("timeline_ended");
  });

  it("append keeps gap-free seqs and the memoised and peeked seq agree", () => {
    const { db } = open();
    const log = new TimelineLog(db);
    for (let i = 1; i <= 50; i++) expect(log.append("s", started(`t${i}`)).seq).toBe(i);
    expect(log.lastSeq("s")).toBe(50);
    expect(log.peekSeq("s")).toBe(50);
  });

  it("cachedStmt returns the same statement per connection and sql", () => {
    const a = open().db;
    const b = open().db;
    expect(cachedStmt(a, "SELECT 1")).toBe(cachedStmt(a, "SELECT 1"));
    expect(cachedStmt(a, "SELECT 1")).not.toBe(cachedStmt(b, "SELECT 1"));
  });

  it("the store runs WAL with synchronous=NORMAL", () => {
    const { db } = open();
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.pragma("synchronous", { simple: true })).toBe(1);
  });

  it("cardFacts counts every step and reports the newest running one in a turn of more than 5000 step rows", () => {
    const { db } = open();
    const log = new TimelineLog(db);
    log.append("s", started("t1"));
    const at = "2026-01-01T00:00:02Z";
    const step = (n: number, type: "step.added" | "step.updated", status: string, label: string) =>
      ({ type, turnId: "t1", at, stepId: `st${n}`, kind: "tool", label, status }) as never;
    const N = 3000;
    for (let n = 0; n < N; n++) {
      log.append("s", step(n, "step.added", "running", `Run cmd ${n}`));
      log.append("s", step(n, "step.updated", n === N - 1 ? "running" : "done", `Run cmd ${n}`));
    }
    const f = log.cardFacts("s", { turnId: "t1", sinceIso: "2026-01-01T00:00:00Z" });
    expect(f.stepCount).toBe(N);
    expect(f.running).toBe(`Run cmd ${N - 1}`);
  });
});
