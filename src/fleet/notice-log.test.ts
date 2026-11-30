import { describe, expect, it } from "vitest";

import { PUSH_KINDS } from "./attention.js";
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

describe("NoticeLog finished kind (Mac banners only)", () => {
  const done = (key: string, extra: Record<string, unknown> = {}) =>
    row(key, { state: "finished", lastActivityAt: "2026-12-01T10:00:00.000Z", ...extra });
  const kinds = (log: NoticeLog, at = T0 + 10_000) => log.list(at).map((n) => `${n.sessionKey}:${n.kind}`);

  it("working -> finished yields one finished notice with a stable id", () => {
    const log = new NoticeLog();
    log.observe([row("a")], T0 - 5000);
    log.observe([done("a")], T0);
    const first = log.list(T0 + 1000);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ sessionKey: "a", kind: "finished", since: "2026-12-01T10:00:00.000Z" });
    log.observe([done("a")], T0 + 3000);
    log.observe([done("a")], T0 + 6000);
    expect(log.list(T0 + 7000).map((n) => n.id)).toEqual(first.map((n) => n.id));
  });

  it("working -> error is failed, working -> approval is approval, never finished", () => {
    const log = new NoticeLog();
    log.observe([row("a"), row("b")], T0 - 5000);
    log.observe([row("a", { state: "error", lastActivityAt: "2026-12-01T10:00:00.000Z" }), blocked("b")], T0);
    expect(kinds(log).sort()).toEqual(["a:failed", "b:approval"]);
  });

  it("is silent on the first poll and for a chat first seen already finished", () => {
    const log = new NoticeLog();
    log.observe([done("a")], T0);
    expect(log.list(T0)).toEqual([]);
    log.observe([done("a"), done("b")], T0 + 1000);
    expect(log.list(T0 + 1000)).toEqual([]);
  });

  it("is dropped for the focused chat", () => {
    const log = new NoticeLog();
    log.setFocused(() => "a");
    log.observe([row("a"), row("b")], T0 - 5000);
    log.observe([done("a"), done("b")], T0);
    expect(kinds(log)).toEqual(["b:finished"]);
  });

  it("mirrors the Mac detector's conditions (NotificationPolicy.detect)", () => {
    const cases: Array<[string, FleetSession, FleetSession, string[]]> = [
      ["idle -> finished fires (state differs, :83)", row("a", { state: "idle" }), done("a"), ["a:finished"]],
      ["finished -> idle does not (:84-89)", done("a"), row("a", { state: "idle" }), []],
      [
        "conductor origin fires (:85)",
        row("a", { origin: "conductor" }),
        done("a", { origin: "conductor" }),
        ["a:finished"],
      ],
      ["terminal origin does not (:85)", row("a", { origin: "terminal" }), done("a", { origin: "terminal" }), []],
      ["helpers running keep it working (:72)", row("a"), done("a", { ducklings: { running: 1 } }), []],
      [
        "finished on a question is a question, not finished (:77)",
        row("a"),
        done("a", { asks: "Open a PR?" }),
        ["a:question"],
      ],
    ];
    for (const [name, before, after, want] of cases) {
      const log = new NoticeLog();
      log.observe([before], T0 - 5000);
      log.observe([after], T0);
      expect({ name, got: kinds(log) }).toEqual({ name, got: want });
    }
  });

  it("announces when the helpers end (:72 then :83)", () => {
    const log = new NoticeLog();
    log.observe([row("a")], T0 - 5000);
    log.observe([done("a", { ducklings: { running: 1 } })], T0);
    expect(log.list(T0)).toEqual([]);
    log.observe([done("a")], T0 + 3000);
    expect(kinds(log, T0 + 3000)).toEqual(["a:finished"]);
  });

  it("leaves the pushing kinds alone", () => {
    expect([...PUSH_KINDS].sort()).toEqual(["asked_question", "blocked_approval", "blocked_question"]);
  });
});
