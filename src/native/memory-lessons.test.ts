/* eslint-disable @typescript-eslint/no-explicit-any -- host events and timeline rows are built loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lessonsOf, MemoryLessons } from "./memory-lessons.js";
import { PondNotebook } from "./pond-notebook.js";
import { Room } from "./room.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import { rawDbForTests } from "./store-test-support.js";

const isoAgo = (minAgo: number): string => new Date(Date.now() - minAgo * 60_000).toISOString();
const saved = process.env.SQUEAK_HANDOVER_NOTE;
beforeEach(() => {
  process.env.SQUEAK_HANDOVER_NOTE = "on";
});
afterEach(() => {
  if (saved === undefined) delete process.env.SQUEAK_HANDOVER_NOTE;
  else process.env.SQUEAK_HANDOVER_NOTE = saved;
});

const RULE = "Always run the migration check before you change the schema.";

function rig(opts: { task?: boolean } = {}) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lessons-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sibhi", members: () => 2 });
  const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Pixel" });
  room.setDuck(s.id, { name: "Pixel" });
  const log = new TimelineLog(rawDbForTests(store));
  let n = 0;
  const turn = (reply: string) => {
    n++;
    log.append(s.id, { type: "turn.started", turnId: `t${n}`, promptMessageId: "m", text: "go", at: isoAgo(5) } as any);
    log.append(s.id, { type: "reply.done", turnId: `t${n}`, messageId: `r${n}`, text: reply, at: isoAgo(1) });
    log.append(s.id, { type: "turn.ended", turnId: `t${n}`, outcome: "done", at: isoAgo(0) } as any);
  };
  const notebook = new PondNotebook(store);
  const lessons = new MemoryLessons({
    store,
    room,
    notebook,
    workingTaskOf: () =>
      opts.task === false ? null : { projectId: project.id, task: { id: "task-1", title: "Fix the login page" } },
  });
  const listeners: Array<(e: { sessionId: string }) => void> = [];
  lessons.attach({ on: (_n: string, l: any) => void listeners.push(l), off: () => undefined } as any);
  const announce = () => listeners.forEach((l) => l({ sessionId: s.id }));
  const entries = () => store.notebookEntries(project.id);
  return { store, s, turn, lessons, announce, entries };
}

describe("lessonsOf (the heuristic)", () => {
  it("keeps a lasting rule, drops status, first person, questions, paths and codes", () => {
    const reply = [
      "I fixed the button and the tests pass now.",
      RULE,
      "Should the button say Sign in?",
      "Never edit src/native/store.ts by hand.",
      "Always revert to commit a1b2c3d4 first.",
      "Next I will check the phone layout.",
    ].join(" ");
    expect(lessonsOf(reply)).toEqual([RULE]);
  });

  it("returns at most two and nothing for plain status", () => {
    expect(lessonsOf(`${RULE} Never ship on a Friday. Prefer small pull requests over big ones.`)).toHaveLength(2);
    expect(lessonsOf("Done. The login page now has a green button and I updated the copy.")).toEqual([]);
  });
});

describe("lessonsOf never keeps a secret (Members read Memory)", () => {
  const keep = "Always run the migration check before you change the schema.";
  const secrets = [
    "Always use the key sk-abcdefghijklmnop1234 when you call the service.",
    "Always set the token ghp_abcdefghijklmnop1234 before you push.",
    "Never forget to send the header Bearer abcdefghijklmnop1234 on every call.",
    "Always pass api_key=abcdefghijklmnop1234 when you start the tool.",
    "Always use this code abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP when you sign in.",
  ];
  for (const secret of secrets) {
    it(`drops: ${secret.slice(0, 40)}...`, () => {
      expect(lessonsOf(secret)).toEqual([]);
      // The rule next to it is still kept.
      expect(lessonsOf(`${secret} ${keep}`)).toEqual([keep]);
    });
  }
});

describe("MemoryLessons (21.18)", () => {
  it("flag on: a compacting Duck writes its lasting rule to Memory as a Duck entry with the Task title", () => {
    const r = rig();
    r.turn(`I fixed the button. ${RULE} Next I will test on a phone.`);
    r.announce();
    expect(r.entries().map((e) => e.text)).toEqual([RULE]);
    expect(r.entries()[0]!.by).toEqual({ kind: "duck", name: "Pixel", taskTitle: "Fix the login page" });
    expect(r.entries()[0]!.pinned).toBe(false);
  });

  it("a status-only reply writes nothing", () => {
    const r = rig();
    r.turn("Done. I fixed the button and the tests pass.");
    r.announce();
    expect(r.entries()).toHaveLength(0);
  });

  it("a repeated event writes nothing new and spends no slot", () => {
    const r = rig();
    r.turn(RULE);
    r.announce();
    r.announce();
    r.lessons.write(r.s.id);
    expect(r.entries()).toHaveLength(1);
    expect(r.store.markOnce("notebook:task-1:2", Date.now())).toBe(true);
    expect(r.store.markOnce("notebook:task-1:3", Date.now())).toBe(true);
  });

  it("flag off: nothing is written", () => {
    process.env.SQUEAK_HANDOVER_NOTE = "off";
    const r = rig();
    r.turn(RULE);
    r.announce();
    expect(r.entries()).toHaveLength(0);
  });

  it("a Duck with no Task writes nothing (the same refusal as remember)", () => {
    const r = rig({ task: false });
    r.turn(RULE);
    r.announce();
    expect(r.entries()).toHaveLength(0);
  });

  it("respects the per-Task cap shared with remember", () => {
    const r = rig();
    for (const n of [1, 2, 3]) r.store.markOnce(`notebook:task-1:${n}`, Date.now());
    r.turn(RULE);
    r.announce();
    expect(r.entries()).toHaveLength(0);
  });

  it("never throws into the host", () => {
    const r = rig();
    r.turn(RULE);
    (r.store as any).notebookEntries = () => {
      throw new Error("db gone");
    };
    expect(() => r.announce()).not.toThrow();
  });
});
