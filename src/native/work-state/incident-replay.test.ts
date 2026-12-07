// The "Hi" incident, replayed through the interfaces (work-state design 9). A reply typed in a Duck's Room thread once
// became a work card, a Squeak-written `fb:` post, two Needs-you badges and a stuck "is working" row. The rows come from a
// trimmed fixture (fixtures/thread-hi-incident.json, rebuilt by hand from findings-thread.md because the live-DB copy was
// not there). Part one replays the timeline through the real ports of a composed graph; part two runs the
// `clean-thread-hi-1` migration over the ORIGINAL polluted rows. Temp store, temp dirs, no host process, no ports.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { TimelineEvent } from "../../shared/timeline-event.js";
import { composeForTest } from "../../test-support/compose.js";
import type { HostEvent } from "../host.js";
import { roomMoments } from "../room-moments.js";
import { NativeStore } from "../store.js";

interface Fixture {
  pond: { id: string; name: string };
  duck: { name: string };
  session: { id: string };
  timeline: Array<Record<string, unknown> & { seq: number; type: string }>;
  roomPosts: Array<{
    seq: number;
    id: string;
    authorKind: "person" | "agent";
    authorId: string;
    authorName: string;
    kind: string;
    level: "room";
    text: string;
    threadOf: string | null;
    at: number;
  }>;
  roomTask: Record<string, unknown> & { id: string; messageId: string; updatedAt: number };
}
const fx = JSON.parse(
  fs.readFileSync(new URL("../fixtures/thread-hi-incident.json", import.meta.url), "utf8"),
) as Fixture;

const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

/** The incident's polluted rows, in a store, under a fresh Pond (real ids are random; the fixture's are labels). */
function loadPolluted(store: NativeStore, pondId: string): void {
  for (const p of fx.roomPosts) {
    store.addRoomPost({
      id: p.id,
      projectId: pondId,
      authorKind: p.authorKind,
      authorId: p.authorId,
      authorName: p.authorName,
      sessionId: null,
      kind: p.kind as "message",
      level: p.level,
      text: p.text,
      toSessionId: null,
      threadOf: p.threadOf,
      at: p.at,
    });
  }
  store.saveRoomTask({
    id: fx.roomTask.id,
    projectId: pondId,
    messageId: fx.roomTask.messageId,
    data: JSON.stringify(fx.roomTask),
    updatedAt: fx.roomTask.updatedAt,
  });
}

describe("the 'Hi' incident, replayed", () => {
  it("a thread turn makes no Task, no card, no summary post, no moment, no Needs-you; the Duck ends idle and its thread frame goes out", () => {
    const g = composeForTest();
    closers.push(() => g.workShell.dispose());
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "incident-replay-"));
    const pond = g.store.createProject({ name: fx.pond.name, rootPath: dir, defaultBranch: "main", kind: "folder" });
    const chat = g.store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    const duck = g.store.duckForSession(chat.id, pond.id)!;
    g.store.updateDuck(duck.id, { name: fx.duck.name });
    const frames: Array<{ state?: string; id?: string }> = [];
    g.room.on("thread", (f: { thread: { state?: string; id?: string } }) => frames.push(f.thread));

    for (const raw of fx.timeline) {
      const { type, seq, ...rest } = raw;
      let event = { type, seq, ...rest } as unknown as TimelineEvent;
      if (type === "turn.started") {
        // The legacy turn.started (seq 611) carries no origin: it was sent unmarked, which was the bug. The thread POST
        // now stamps `{ kind: "thread", duckId }` (routes/duck-thread.ts), so the replay stamps it the same way.
        expect((event as { origin?: unknown }).origin).toBeUndefined();
        event = { ...event, origin: { kind: "thread", duckId: duck.id } } as TimelineEvent;
        g.host.emit("event", { type: "timeline", sessionId: chat.id, event } satisfies HostEvent);
        // mid-turn: the Duck is working, and that is all that is true (still no Task or card)
        expect(g.workShell.work.read({ duck: duck.id }).ducks[0]).toMatchObject({ working: true });
        expect(frames.at(-1)?.state).toBe("working");
      } else g.host.emit("event", { type: "timeline", sessionId: chat.id, event } satisfies HostEvent);
    }

    // no Task: not in WorkState, not as a row
    expect(g.workShell.work.read({ pond: pond.id }).tasks).toEqual([]);
    expect(g.store.roomTaskRows(pond.id)).toEqual([]);
    // no work card and no fb:/ot: post in what a reader sees
    const read = g.view.read(pond.id, { page: {} });
    expect(read.tasks).toEqual([]);
    expect(read.rows.filter((r) => /^(fb|ot):/.test(r.id))).toEqual([]);
    expect(g.store.roomPosts(pond.id, { since: 0, limit: 100 })).toEqual([]);
    // no moment, no Needs-you anywhere
    const moments = roomMoments({
      store: g.store,
      room: g.room,
      projectId: pond.id,
      pondName: pond.name,
      since: 0,
      view: g.view,
    });
    expect(JSON.stringify(moments)).not.toMatch(/"kind":"(question|approval|failure|result)"/);
    expect(g.attention.header(pond.id)).toEqual({ working: 0, needsYou: 0 });
    const scope = `pond:${pond.id}` as const;
    expect(g.attention.read([scope])[scope]).toMatchObject({ unread: 0, needsYou: 0, mark: null });
    // the Duck ends idle, and a thread frame went out at the turn's end (the stuck "is working" row)
    const view = g.workShell.work.read({ duck: duck.id }).ducks[0]!;
    expect(view).toMatchObject({ working: false });
    expect(view.need).toBeUndefined();
    expect(frames.at(-1)?.state).toBe("idle");
    expect(frames.some((f) => f.state === "working")).toBe(true);
  });

  it("`clean-thread-hi-1` over the original polluted rows hides posts 654-656 and the Task from the feed and the unread count", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "incident-migrate-"));
    const ids = fx.roomPosts.map((p) => p.id);
    const seen = (store: NativeStore) => {
      const g = composeForTest({ store });
      closers.push(() => g.workShell.dispose());
      const pond = store.listProjects()[0]!;
      const scope = `pond:${pond.id}` as const;
      return {
        g,
        pond,
        served: g.view.read(pond.id).rows.map((r) => r.id),
        unread: g.attention.read([scope])[scope]!.unread,
      };
    };
    const polluted = () => {
      const store = new NativeStore(":memory:");
      const pond = store.createProject({ name: fx.pond.name, rootPath: dir, defaultBranch: "main", kind: "folder" });
      loadPolluted(store, pond.id);
      // the owner had read the Room before the incident (a Pond with no marker is seeded as read at start)
      store.advanceRoomMarker(pond.id, "read", 0);
      return store;
    };

    // BEFORE: with the migration marked done, the same rows are the incident (the summary served and counted unread).
    const raw = polluted();
    raw.recordMigration("clean-thread-hi-1");
    const before = seen(raw);
    expect(before.served).toContain("fb:task:59e41038");
    expect(before.unread).toBeGreaterThan(0);
    expect(raw.absorbedPostIds(ids).size).toBe(0);
    expect(JSON.parse(raw.roomTaskRow(fx.roomTask.id)!.data).hidden).toBeUndefined();

    // AFTER: composing over the untouched rows runs the migration, as a restart does.
    const store = polluted();
    const after = seen(store);
    expect([...store.absorbedPostIds(ids)].sort()).toEqual(["fb:task:59e41038", "ot:4400e903:t417979"]);
    expect(JSON.parse(store.roomTaskRow(fx.roomTask.id)!.data).hidden).toBe(true);
    expect(after.served).not.toContain("ot:4400e903:t417979");
    expect(after.served).not.toContain("fb:task:59e41038");
    expect(after.unread).toBe(0);
    const scope = `pond:${after.pond.id}` as const;
    expect(after.g.attention.read([scope])[scope]).toMatchObject({ needsYou: 0, mark: null });
    // 655 is a reply under the hidden anchor: a thread post (the page serves it, the Mac draws replies only under their
    // root), so it is never a main-feed row and never counted. The migration does not absorb it itself (reported).
    const reply = store.roomPostById("mirror-655")!;
    expect(reply.threadOf).toBe("ot:4400e903:t417979");
    expect(store.absorbedPostIds(["mirror-655"]).has("mirror-655")).toBe(false);
    // nothing is deleted: the rows are history; a second run changes nothing
    for (const id of ids) expect(store.roomPostById(id)).not.toBeNull();
    expect(store.hideThreadHiRows()).toBe(0);
  });
});
