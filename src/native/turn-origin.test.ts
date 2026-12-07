import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NativeStore } from "./store.js";
import { legacyFieldsOfOrigin, readTimelineEvent, readTurnOrigin, type TurnOrigin } from "../shared/timeline-event.js";
import type { TimelineEvent } from "./timeline.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

const spec = { cwd: "/w", agent: "claude" as const, model: "m", permissionMode: "default" };

class FakeRunner implements Runner {
  readonly canSteer = false;
  constructor(readonly hooks: RunnerHooks) {}
  async send() {
    this.hooks.onStatus("working");
  }
  async steer() {
    return false;
  }
  async interrupt() {}
  async setPermissionMode() {}
  async setModel() {}
  async close() {}
}

function setup() {
  const store = new NativeStore(":memory:");
  const host = new SessionHost({ store, runnerFactory: (_s: SessionRow, hooks) => new FakeRunner(hooks) });
  const timeline = (id: string): TimelineEvent[] => host.timelinePage(id, { turns: 100 }).events;
  const started = (id: string) => timeline(id).filter((e) => e.type === "turn.started");
  return { store, host, timeline, started };
}

describe("every turn carries its origin", () => {
  it("stamps the origin on turn.started, with the old fields derived from it", async () => {
    const { store, host, started } = setup();
    const s = store.createSession(spec);
    await host.send(s.id, "do it", { origin: { kind: "task", taskId: "task-1" } });
    const [turn] = started(s.id) as Array<Record<string, unknown>>;
    expect(turn).toMatchObject({ origin: { kind: "task", taskId: "task-1" }, room: true });
    expect(turn).not.toHaveProperty("fromRoom");
    expect(turn).not.toHaveProperty("auto");
  });

  it("a mention derives fromRoom, a thread with a post and task derives fromRoom with threadId, outside derives nothing", async () => {
    const { store, host, started } = setup();
    const a = store.createSession(spec);
    await host.send(a.id, "hi", { origin: { kind: "mention", postId: "p1" } });
    expect(started(a.id)[0]).toMatchObject({ origin: { kind: "mention", postId: "p1" }, fromRoom: { postId: "p1" } });
    const b = store.createSession(spec);
    await host.send(b.id, "hi", { origin: { kind: "thread", duckId: "d1", postId: "p2", taskId: "t9" } });
    expect(started(b.id)[0]).toMatchObject({ fromRoom: { postId: "p2", threadId: "t9" } });
    const c = store.createSession(spec);
    await host.send(c.id, "hi", { origin: { kind: "outside" } });
    const turn = started(c.id)[0] as Record<string, unknown>;
    expect(turn.origin).toEqual({ kind: "outside" });
    for (const k of ["room", "fromRoom", "auto"]) expect(turn).not.toHaveProperty(k);
  });

  it("what the caller sets wins over what the origin derives", async () => {
    const { store, host, started } = setup();
    const s = store.createSession(spec);
    const fromRoom = { postId: "p7", threadId: "card" };
    await host.send(s.id, "hi", { origin: { kind: "mention", postId: "p1" }, room: true, fromRoom });
    expect(started(s.id)[0]).toMatchObject({ room: true, fromRoom });
  });

  it("a Squeak-sent turn (compact) is an ordinary prompt turn on the wire, with an auto/squeak origin", async () => {
    const { store, host, started } = setup();
    const s = store.createSession(spec);
    await host.compact(s.id);
    const turn = started(s.id)[0] as Record<string, unknown>;
    expect(turn.origin).toEqual({ kind: "auto", by: "squeak" });
    expect(turn).not.toHaveProperty("auto");
  });

  it("the agent's own turn is auto/agent and keeps `auto: true`", () => {
    expect(legacyFieldsOfOrigin({ kind: "auto", by: "agent" })).toEqual({ auto: true });
    expect(legacyFieldsOfOrigin({ kind: "auto", by: "squeak" })).toEqual({});
    expect(legacyFieldsOfOrigin({ kind: "handoff", fromSessionId: "s" })).toEqual({ room: true });
  });

  it("a queued send keeps its origin on prompt.queued and stamps it when its turn starts", async () => {
    const { store, host, timeline, started } = setup();
    const s = store.createSession(spec);
    await host.send(s.id, "first", { origin: { kind: "outside" } });
    const origin: TurnOrigin = { kind: "mention", postId: "p5" };
    const fromRoom = { postId: "p5" };
    const r = await host.send(s.id, "second", { origin, fromRoom });
    expect(r.queued).toBe(true);
    const queued = timeline(s.id).find((e) => e.type === "prompt.queued") as Record<string, unknown>;
    expect(queued.origin).toEqual(origin);
    // the first turn ends; the queued one starts with its own origin and its Room link
    (host as unknown as { runners: Map<string, FakeRunner> }).runners.get(s.id)?.hooks.onStatus("idle");
    await (host as unknown as { afterTurn(id: string): Promise<void> }).afterTurn(s.id);
    const second = started(s.id)[1] as Record<string, unknown>;
    expect(second).toMatchObject({ text: "second", origin, fromRoom });
  });
});

describe("readTimelineEvent and origin", () => {
  const base = {
    seq: 1,
    at: "2026-01-01T00:00:00Z",
    type: "turn.started",
    turnId: "t1",
    promptMessageId: "m1",
    text: "x",
  };

  it("reads a valid origin of every kind", () => {
    const origins: TurnOrigin[] = [
      { kind: "task", taskId: "a" },
      { kind: "thread", duckId: "d", postId: "p", taskId: "t" },
      { kind: "thread", duckId: "d" },
      { kind: "mention", postId: "p" },
      { kind: "handoff", fromSessionId: "s", taskId: "t" },
      { kind: "outside" },
      { kind: "outside", by: { id: "u", name: "Una" } },
      { kind: "auto", by: "squeak" },
    ];
    for (const origin of origins) {
      expect(readTimelineEvent({ ...base, origin })).toMatchObject({ origin });
      expect(
        readTimelineEvent({ seq: 2, at: base.at, type: "prompt.queued", queuedId: "q", text: "x", origin }),
      ).toMatchObject({
        origin,
      });
    }
  });

  it("drops an unknown or malformed origin but still reads the event, and strips extra keys", () => {
    for (const origin of [{ kind: "teleport" }, { kind: "task" }, { kind: "auto", by: "robot" }, "task", 7]) {
      const e = readTimelineEvent({ ...base, origin });
      expect(e).not.toBeNull();
      expect(e).not.toHaveProperty("origin");
    }
    expect(readTurnOrigin({ kind: "task", taskId: "a", evil: 1 })).toEqual({ kind: "task", taskId: "a" });
    expect(readTimelineEvent(base)).not.toHaveProperty("origin");
  });
});

describe("every production host.send passes an origin", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) return d.name === "node_modules" ? [] : walk(p);
      return /\.ts$/.test(d.name) && !/\.test\.ts$|test-support/.test(p) ? [p] : [];
    });

  /** The argument text of each `host.send(` / `this.send(` (the SessionHost's own) call in a file. */
  const calls = (file: string, pattern: RegExp): Array<{ line: number; args: string }> => {
    const s = fs.readFileSync(file, "utf8");
    const found: Array<{ line: number; args: string }> = [];
    for (const m of s.matchAll(pattern)) {
      let depth = 1;
      let i = m.index! + m[0].length;
      const from = i;
      while (i < s.length && depth > 0) {
        const c = s[i++];
        if (c === "(") depth++;
        else if (c === ")") depth--;
      }
      found.push({ line: s.slice(0, m.index).split("\n").length, args: s.slice(from, i - 1) });
    }
    return found;
  };

  it("host.send( in src/ names an origin", () => {
    const missing: string[] = [];
    for (const file of walk(root)) {
      const pattern = file.endsWith(path.join("native", "host.ts")) ? /\bthis\.send\(/g : /\bhost\.send\(/g;
      for (const c of calls(file, pattern)) {
        // `host.send(id, text, options)` forwards the typed port options, which require an origin.
        if (!/\borigin\b/.test(c.args) && !/,\s*options\s*$/.test(c.args))
          missing.push(`${path.relative(root, file)}:${c.line}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
