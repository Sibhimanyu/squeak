import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { PondChangesReader, countUntrackedLines, createGate } from "./pond-changes.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

describe("a slow Pond changes read cannot stall other routes", () => {
  it("answers /native/sessions while /native/projects/:id/changes waits on git, and shares one read", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pond-stall-"));
    const store = new NativeStore(":memory:");
    const host = new SessionHost({ store });
    const tokenPath = path.join(dir, "hook-token");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let gitCalls = 0;
    const runGit = async (_d: string, args: string[]): Promise<string> => {
      gitCalls += 1;
      await gate; // git hangs until the test lets it go
      return args[0] === "rev-parse" ? "abc\nindex\n" : "";
    };
    const srv = new NativeServer({
      host,
      store,
      workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws"), gitUser: "t" }),
      tokenPath,
      port: 0,
      routines: false,
      pondChanges: (room) => new PondChangesReader({ store, room, runGit }),
    });
    open.push(async () => {
      release();
      await srv.stop();
      await host.stop();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "git" });
    const port = await srv.start();
    const headers = { "x-squeak-token": fs.readFileSync(tokenPath, "utf8").trim() };
    const url = (p: string): string => `http://127.0.0.1:${port}${p}`;

    const slow = [1, 2, 3].map(() => fetch(url(`/native/projects/${project.id}/changes`), { headers }));
    await new Promise((r) => setTimeout(r, 100));
    const started = Date.now();
    const sessions = await fetch(url("/native/sessions"), { headers });
    expect(sessions.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1_000); // the held git reads are not in its way
    const callsWhileHeld = gitCalls;
    expect(callsWhileHeld).toBeGreaterThan(0);
    release();
    expect((await Promise.all(slow)).every((r) => r.status === 200)).toBe(true);
    expect(callsWhileHeld).toBeLessThanOrEqual(2); // three requests, one read
  });
});

describe("createGate", () => {
  it("runs no more than its width at once and keeps order", async () => {
    const gate = createGate(2);
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4, 5].map((i) =>
        gate(async () => {
          active += 1;
          peak = Math.max(peak, active);
          order.push(i);
          await new Promise((r) => setTimeout(r, 5));
          active -= 1;
        }),
      ),
    );
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("keeps going after a task throws", async () => {
    const gate = createGate(1);
    await expect(gate(() => Promise.reject(new Error("x")))).rejects.toThrow("x");
    await expect(gate(async () => 7)).resolves.toBe(7);
  });
});

describe("countUntrackedLines", () => {
  it("counts lines like the numstat of a no-index diff, and spots binary files, without a process", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "untracked-"));
    open.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "one\ntwo");
    fs.writeFileSync(path.join(dir, "empty.txt"), "");
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([1, 0, 2]));
    for (const [name, expected] of [
      ["a.txt", 2],
      ["b.txt", 2],
      ["empty.txt", 0],
    ] as const) {
      expect(await countUntrackedLines(dir, name)).toEqual({ insertions: expected, binary: false });
      if (expected === 0) continue;
      let out: string;
      try {
        out = execFileSync("git", ["diff", "--no-index", "--numstat", "--", "/dev/null", name], {
          cwd: dir,
          encoding: "utf8",
        });
      } catch (e) {
        out = (e as { stdout: string }).stdout;
      }
      expect(out.startsWith(`${expected}\t0\t`)).toBe(true);
    }
    expect(await countUntrackedLines(dir, "bin.dat")).toEqual({ insertions: 0, binary: true });
  });
});
