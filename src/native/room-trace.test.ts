/* eslint-disable @typescript-eslint/no-explicit-any -- host events and timeline rows are built loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTrace } from "./room-trace.js";
import { humanFile } from "./room-voice.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import type { HostEvent } from "./host.js";
import { rawDbForTests } from "./store-test-support.js";

const iso = (minAgo: number): string => new Date(Date.now() - minAgo * 60_000).toISOString();

function rig(members: number) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sibhi", members: () => members });
  const chat = (name: string) => {
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: name });
    room.setDuck(s.id, { name });
    return s;
  };
  const log = new TimelineLog(rawDbForTests(store));
  const trace = new RoomTrace({ store, room });
  const listeners: Array<(e: HostEvent) => void> = [];
  trace.attach({ on: (_n: string, l: any) => void listeners.push(l), off: () => undefined } as any);
  const turn = (sessionId: string, turnId: string, labels: string[], opts: { room?: boolean } = {}) => {
    log.append(sessionId, {
      type: "turn.started",
      turnId,
      promptMessageId: "m",
      text: "go",
      at: iso(5),
      ...(opts.room ? { room: true } : {}),
    } as any);
    labels.forEach((label, i) =>
      log.append(sessionId, {
        type: "step.added",
        turnId,
        stepId: `s${i}`,
        kind: "tool",
        label,
        status: "done",
        at: iso(4),
      }),
    );
    log.append(sessionId, { type: "reply.done", turnId, messageId: `r-${turnId}`, text: "Done.", at: iso(1) });
    const event = { type: "turn.ended", turnId, outcome: "done", at: iso(0) } as any;
    log.append(sessionId, event);
    for (const l of listeners) l({ type: "timeline", sessionId, event } as any);
  };
  return { store, project, room, chat, turn, trace, lines: () => store.roomPosts(project.id, { limit: 50 }) };
}

describe("RoomTrace (16.2a)", () => {
  it("a direct turn with one Edit step leaves exactly one Room line", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Read App.tsx", "Edit LoginPage.tsx"]);
    await r.trace.idle();
    const rows = r.lines();
    expect(rows.map((p) => p.text)).toEqual(["Upma changed the login page for Sibhi"]);
    expect(rows[0]).toMatchObject({ authorKind: "agent", sessionId: s.id });
  });

  it("is marked on behalf of the Duck and tied to its turn", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    expect(r.lines()[0]!.id).toMatch(/^fb:/);
  });

  it("a turn with only Read steps leaves none", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Read LoginPage.tsx", "Run ls"]);
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
  });

  it("a push counts as a change", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Run git push origin work"]);
    await r.trace.idle();
    expect(r.lines().map((p) => p.text)).toEqual(["Upma pushed the changes for Sibhi"]);
  });

  it("a solo one-Duck Pond leaves none", async () => {
    const r = rig(0);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
  });

  it("a Room turn never leaves a trace line", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"], { room: true });
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
  });

  it("says files as people do", () => {
    expect(humanFile("LoginPage.tsx")).toBe("login page");
    expect(humanFile("room_voice.test.ts")).toBe("room voice test");
  });
});
