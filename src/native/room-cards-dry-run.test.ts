import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { assertNotLiveDb, dryRunRoomCards, formatDryRun, liveSupportDirs } from "./room-cards-dry-run.js";
import { NativeStore } from "./store.js";

const dirs: string[] = [];
const temp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "dry-run-cards-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A stand-in "real home" with a live support folder holding a native.db, and a copy of it elsewhere. */
function world() {
  const home = temp();
  const [live] = liveSupportDirs(home, {});
  fs.mkdirSync(live!, { recursive: true });
  const liveDb = path.join(live!, "native.db");
  const store = new NativeStore(liveDb);
  const dir = temp();
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const session = store.createSession({
    cwd: dir,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    title: "Standardize Interfaces",
  });
  const duck = store.createDuck({ projectId: project.id, name: "Mithu" });
  store.attachSessionToDuck(duck.id, session.id);
  const at = Date.parse("2026-12-04T06:00:00Z");
  store.addRoomPost({
    id: `fb:trace:${session.id}:t1`,
    projectId: project.id,
    authorKind: "agent",
    authorId: null,
    authorName: "Mithu",
    sessionId: session.id,
    kind: "message",
    level: "room",
    text: "A",
    toSessionId: null,
    card: JSON.stringify({ headline: "A", status: "Done", points: ["Pull request #153 is merged"] }),
    at,
  });
  store.addRoomPost({
    projectId: project.id,
    authorKind: "agent",
    authorId: null,
    authorName: "Mithu",
    sessionId: session.id,
    kind: "message",
    level: "room",
    text: "Interfaces are standard now. Every route uses them.",
    toSessionId: null,
    at: at + 3 * 3_600_000,
  });
  const own = {
    projectId: project.id,
    authorKind: "agent" as const,
    authorId: null,
    authorName: "Mithu",
    sessionId: session.id,
    kind: "message" as const,
    level: "room" as const,
    toSessionId: null,
  };
  const person = store.addRoomPost({ ...own, authorKind: "person", sessionId: null, text: "status?", at: at - 1 });
  store.addRoomPost({ ...own, text: "All good.", replyTo: person.id, at: at + 4 * 3_600_000 });
  store.addRoomPost({
    ...own,
    text: "Shipped",
    card: JSON.stringify({ headline: "Shipped", status: "Done", points: [] }),
    at: at + 5 * 3_600_000,
  });
  store.close();
  const copy = path.join(temp(), "native-copy.db");
  fs.copyFileSync(liveDb, copy);
  return { home, live: live!, liveDb, copy };
}

describe("assertNotLiveDb: the dry run never touches the live data", () => {
  it("refuses the live native.db and anything under the support folders, whatever the letter case", () => {
    const w = world();
    expect(() => assertNotLiveDb(w.liveDb, { home: w.home, env: {} })).toThrow(/Refusing/);
    expect(() => assertNotLiveDb(path.join(w.live, "native.db.backup-before-x"), { home: w.home, env: {} })).toThrow(
      /Refusing/,
    );
    expect(() => assertNotLiveDb(path.join(w.live, "sub", "..", "native.db"), { home: w.home, env: {} })).toThrow(
      /Refusing/,
    );
    const shouting = w.liveDb.replace(path.basename(w.live), path.basename(w.live).toUpperCase());
    expect(() => assertNotLiveDb(shouting, { home: w.home, env: {} })).toThrow(/Refusing/);
  });

  it("refuses a symlink that points into the live folder, and the folder named by SQUEAK_SUPPORT_DIR", () => {
    const w = world();
    const link = path.join(temp(), "innocent.db");
    fs.symlinkSync(w.liveDb, link);
    expect(() => assertNotLiveDb(link, { home: w.home, env: {} })).toThrow(/Refusing/);
    const custom = temp();
    fs.writeFileSync(path.join(custom, "native.db"), "x");
    expect(() =>
      assertNotLiveDb(path.join(custom, "native.db"), { home: w.home, env: { SQUEAK_SUPPORT_DIR: custom } }),
    ).toThrow(/Refusing/);
  });

  it("accepts a copy elsewhere, and refuses a path with no file (it would make an empty database)", () => {
    const w = world();
    expect(assertNotLiveDb(w.copy, { home: w.home, env: {} })).toBe(fs.realpathSync(w.copy));
    expect(() => assertNotLiveDb(path.join(temp(), "nope.db"), { home: w.home, env: {} })).toThrow(/No database file/);
  });

  it("uses the real home by default: the temp one the test guard installs is not the folder it protects", () => {
    expect(liveSupportDirs(os.userInfo().homedir, {}).length).toBeGreaterThanOrEqual(2);
  });
});

describe("dryRunRoomCards", () => {
  it("runs both migrations on the copy, reports, and leaves the live file and its folder untouched", () => {
    const w = world();
    const liveBefore = fs.readdirSync(w.live).sort();
    const bytes = fs.readFileSync(w.liveDb);
    const report = dryRunRoomCards(w.copy, { home: w.home, env: {}, now: Date.parse("2026-12-05T00:00:00Z") });
    expect(report).toMatchObject({
      tracesConverted: 1,
      titles: ["Standardize Interfaces", "Standardize Interfaces"],
      accounts: {
        total: 4,
        traces: 1,
        groupedPosts: 1,
        groupedCards: 1,
        replyToOrThread: 1,
        ownCard: 1,
        absorbedIntoTasks: 0,
        unaccounted: 0,
      },
    });
    expect(fs.existsSync(`${w.copy}.backup-before-traces-to-cards`)).toBe(true);
    expect(fs.existsSync(`${w.copy}.backup-before-duck-posts-to-cards`)).toBe(true);
    expect(fs.readdirSync(w.live).sort()).toEqual(liveBefore);
    expect(fs.readFileSync(w.liveDb).equals(bytes)).toBe(true);
    const text = formatDryRun(report);
    expect(text).toContain("1 turns converted");
    expect(text).toContain("1 posts into 1 cards");
    expect(text).toContain("not accounted for: 0");
    expect(text).toContain("- Standardize Interfaces");
  });

  it("refuses the live file before opening it", () => {
    const w = world();
    const bytes = fs.readFileSync(w.liveDb);
    expect(() => dryRunRoomCards(w.liveDb, { home: w.home, env: {} })).toThrow(/Refusing/);
    expect(fs.readFileSync(w.liveDb).equals(bytes)).toBe(true);
  });
});
