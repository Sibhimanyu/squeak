import { describe, expect, it } from "vitest";

import type { FleetMonitor } from "./fleet-monitor.js";
import { NOTICE_LIMIT, NOTICE_TTL_MS, NoticeLog } from "./notice-log.js";
import { serializeState } from "./runtime.js";
import type { FleetSession } from "./types.js";

const T0 = Date.parse("2026-12-01T10:00:00Z");
const row = (key: string, extra: Record<string, unknown> = {}) =>
  ({
    key,
    agent: "claude",
    origin: "squeak",
    title: key,
    state: "working",
    lastActivityAt: "2026-12-01T09:59:00.000Z",
    ...extra,
  }) as unknown as FleetSession;
const blocked = (key: string) => row(key, { state: "awaiting_approval", lastActivityAt: "2026-12-01T10:00:00.000Z" });

function stateNotices(log: NoticeLog, sessions: FleetSession[]) {
  const monitor = {
    notices: log,
    snapshot: { generatedAt: "x", sessions, active: sessions, attention: [], codexUsage: null },
  } as unknown as FleetMonitor;
  return (serializeState(monitor, null, null, null) as { notices: Array<Record<string, unknown>> }).notices;
}

describe("NoticeLog on /state.notices", () => {
  it("lists one notice after working -> approval, with the same id on every poll", () => {
    const log = new NoticeLog();
    log.observe([row("a")], T0 - 5000);
    log.observe([blocked("a")], T0);
    const first = log.list(T0 + 1000);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ sessionKey: "a", kind: "approval", since: "2026-12-01T10:00:00.000Z" });
    log.observe([blocked("a")], T0 + 3000);
    log.observe([blocked("a")], T0 + 6000);
    expect(log.list(T0 + 7000).map((n) => n.id)).toEqual(first.map((n) => n.id));
  });

  it("publishes them on serializeState, empty when nothing changed", () => {
    const log = new NoticeLog();
    log.observe([row("a")], Date.now() - 5000);
    expect(stateNotices(log, [row("a")])).toEqual([]);
    log.observe([blocked("a")], Date.now());
    const out = stateNotices(log, [blocked("a")]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ sessionKey: "a", kind: "approval" });
  });

  it("is silent for chats already waiting on the first poll after start", () => {
    const log = new NoticeLog();
    log.observe([blocked("a"), blocked("b")], T0);
    expect(log.list(T0)).toEqual([]);
    log.observe([blocked("a"), blocked("b")], T0 + 3000);
    expect(log.list(T0 + 3000)).toEqual([]);
  });

  it("notices a chat that appears later already waiting, and a reason change", () => {
    const log = new NoticeLog();
    log.observe([row("a")], T0);
    log.observe([row("a"), blocked("b")], T0 + 1000);
    expect(log.list(T0 + 1000).map((n) => n.sessionKey)).toEqual(["b"]);
    const asking = row("b", { state: "awaiting_answer", lastActivityAt: "2026-12-01T10:00:02.000Z" });
    log.observe([row("a"), asking], T0 + 2000);
    expect(log.list(T0 + 2000).map((n) => `${n.sessionKey}:${n.kind}`)).toEqual(["b:question", "b:approval"]);
  });

  it("ages out after the ttl and is capped", () => {
    const log = new NoticeLog();
    log.observe([], T0);
    log.observe([blocked("a")], T0 + 1000);
    expect(log.list(T0 + 1000 + NOTICE_TTL_MS + 1)).toEqual([]);
    const many = Array.from({ length: NOTICE_LIMIT + 5 }, (_, i) => blocked(`c${i}`));
    log.observe(many, T0 + 2000);
    expect(log.list(T0 + 2000)).toHaveLength(NOTICE_LIMIT);
  });
});
