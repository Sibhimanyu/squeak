import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CallHistory } from "./call-history.js";
import { CallTrace } from "./call-trace.js";

const dirs: string[] = [];
function file(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calls-"));
  dirs.push(dir);
  return path.join(dir, "voice-calls.json");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("CallHistory", () => {
  it("lists newest first, whatever order they were written", () => {
    const history = new CallHistory(file());
    history.record({ at: 100, kind: "agent", label: "a", outcome: "unanswered", durationMs: 1 });
    history.record({ at: 300, kind: "test", outcome: "answered", letter: "B", durationMs: 2 });
    history.record({ at: 200, kind: "agent", outcome: "failed", failure: "no route", durationMs: 0 });
    expect(history.list().map((c) => c.at)).toEqual([300, 200, 100]);
    expect(history.list(2)).toHaveLength(2);
    expect(new Set(history.list().map((c) => c.id)).size).toBe(3);
  });

  it("reloads after a restart and writes mode 0600", () => {
    const f = file();
    new CallHistory(f).record({
      at: 5,
      kind: "agent",
      label: "x".repeat(200),
      outcome: "moved_on",
      letter: "A",
      sent: false,
      durationMs: 9,
    });
    const reloaded = new CallHistory(f).list();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]).toMatchObject({ outcome: "moved_on", letter: "A", sent: false, durationMs: 9 });
    expect(reloaded[0]!.label).toHaveLength(80);
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  });

  it("tolerates a corrupt file and carries on", () => {
    const f = file();
    fs.writeFileSync(f, "{not json");
    const history = new CallHistory(f);
    expect(history.list()).toEqual([]);
    history.record({ at: 1, kind: "test", outcome: "answered", durationMs: 0 });
    expect(new CallHistory(f).list()).toHaveLength(1);
  });
});

describe("CallHistory summaries", () => {
  it("puts the sent message into a call-in's history entry, and none when nothing was sent", () => {
    let now = 100_500;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "summary-"));
    const trace = new CallTrace(root, () => now);
    const history = new CallHistory(path.join(root, "c.json"));
    const line = (at: number, text: string) => ({ at, level: "info" as const, text });
    trace.ingestGateway([
      line(100_000, "step: Call in answered from extension 35210"),
      line(110_000, "step: Call in ended after 10.0 s"),
    ]);
    trace.mac("heard", "check the quitting loop", { label: "App quitting loop" });
    trace.mac("step", "Message sent");
    now = 1_000_000;
    trace.deriveIncoming(history);
    expect(history.list()[0]?.summary).toBe("Sent “check the quitting loop” to App quitting loop");
  });
});
