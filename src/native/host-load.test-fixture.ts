import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

/**
 * A native.db and a set of real git repos shaped like the owner's Mac, built in a temp dir for load tests and
 * profiling (`scripts/host-load.ts`). Never points at the live support dir: the caller hands in a temp `dir`.
 */
export interface LoadFixtureSize {
  ponds: number;
  /** Streams (git worktrees) per Pond, each with one Duck and one chat. */
  streams: number;
  /** Total message rows across every chat. */
  messages: number;
  /** How many chats are "long" (they hold a third of the messages and have many turns with checkpoints). */
  longChats: number;
  /** Turns (with start/end commits) per long chat. */
  turns: number;
}

export const LIVE_SIZE: LoadFixtureSize = { ponds: 30, streams: 4, messages: 400_000, longChats: 4, turns: 250 };
export const TEST_SIZE: LoadFixtureSize = { ponds: 4, streams: 2, messages: 20_000, longChats: 1, turns: 20 };

export interface LoadFixture {
  dbPath: string;
  dir: string;
  ponds: Array<{
    projectId: string;
    root: string;
    streams: Array<{ workspaceId: string; path: string; sessionId: string }>;
  }>;
  /** Chats with many turns (the ones the Mac's History view reads). */
  longSessions: string[];
  /** The newest chat of the first Pond: the one "open" in the emulated Mac. */
  openSession: string;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).trim();
}

const LOREM =
  "The quick brown fox jumps over the lazy dog while the agent reads files, edits code and runs the tests again. ";

function payloadFor(i: number): { role: "user" | "agent" | "system"; kind: string; payload: string } {
  const m = i % 10;
  if (m === 0) return { role: "user", kind: "user/text", payload: JSON.stringify({ text: LOREM.repeat(2) }) };
  if (m <= 3) {
    return {
      role: "agent",
      kind: "assistant",
      payload: JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: LOREM.repeat(1 + (i % 4)) }] },
      }),
    };
  }
  if (m <= 5) {
    return {
      role: "agent",
      kind: "assistant",
      payload: JSON.stringify({
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id: `tu${i}`, name: "Bash", input: { command: `ls -la src/file${i}.ts` } }],
        },
      }),
    };
  }
  if (m <= 7) {
    return {
      role: "agent",
      kind: "user",
      payload: JSON.stringify({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: `tu${i}`, content: LOREM.repeat(3) }] },
      }),
    };
  }
  return { role: "system", kind: "system/progress", payload: JSON.stringify({ text: `progress ${i}`, pct: i % 100 }) };
}

export function buildLoadFixture(dir: string, size: LoadFixtureSize): LoadFixture {
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, "native.db");
  const store = new NativeStore(dbPath);
  const db = rawDbForTests(store);
  const ponds: LoadFixture["ponds"] = [];
  const sessionIds: string[] = [];
  for (let p = 0; p < size.ponds; p++) {
    const root = path.join(dir, "repos", `pond${p}`);
    fs.mkdirSync(root, { recursive: true });
    git(root, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(root, "README.md"), `# pond ${p}\n`);
    for (let f = 0; f < 20; f++) fs.writeFileSync(path.join(root, `file${f}.ts`), `export const v${f} = ${f};\n`);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "init");
    const project = store.createProject({ name: `pond ${p}`, rootPath: root, defaultBranch: "main", kind: "git" });
    const streams: LoadFixture["ponds"][number]["streams"] = [];
    for (let s = 0; s < size.streams; s++) {
      const wsPath = path.join(dir, "ws", `pond${p}`, `stream${s}`);
      fs.mkdirSync(path.dirname(wsPath), { recursive: true });
      git(root, "worktree", "add", "-q", "-b", `stream-${p}-${s}`, wsPath);
      // Committed work, then uncommitted edits and a new file in some streams.
      fs.writeFileSync(path.join(wsPath, `work${s}.ts`), `export const w = ${s};\n`);
      git(wsPath, "add", "-A");
      git(wsPath, "commit", "-q", "-m", `work ${s}`);
      if (s % 2 === 0) {
        fs.appendFileSync(path.join(wsPath, "file1.ts"), "// edited\n");
        fs.writeFileSync(path.join(wsPath, `new${s}.ts`), "export {};\n");
      }
      const ws = store.createWorkspace({
        projectId: project.id,
        name: `stream-${s}`,
        path: wsPath,
        branch: `stream-${p}-${s}`,
      });
      const session = store.createSession({
        workspaceId: ws.id,
        cwd: wsPath,
        agent: "claude",
        model: "sonnet",
        permissionMode: "default",
        title: `chat ${p}.${s}`,
      });
      store.createDuck({ projectId: project.id, currentSessionId: session.id });
      streams.push({ workspaceId: ws.id, path: wsPath, sessionId: session.id });
      sessionIds.push(session.id);
    }
    ponds.push({ projectId: project.id, root, streams });
  }

  const longSessions = ponds.slice(0, size.longChats).map((p) => p.streams[0]!.sessionId);
  const insert = db.prepare("INSERT INTO messages (session_id,role,kind,payload,created_at) VALUES (?,?,?,?,?)");
  const longShare = Math.floor((size.messages * 0.3) / Math.max(1, longSessions.length));
  const shortShare = Math.floor(
    (size.messages - longShare * longSessions.length) / Math.max(1, sessionIds.length - longSessions.length),
  );
  const t0 = Date.now() - 30 * 86_400_000;
  let n = 0;
  db.transaction(() => {
    for (const id of sessionIds) {
      const count = longSessions.includes(id) ? longShare : shortShare;
      for (let i = 0; i < count; i++) {
        const m = payloadFor(i);
        insert.run(id, m.role, m.kind, m.payload, new Date(t0 + n * 60).toISOString());
        n++;
      }
    }
  })();

  // Turns with checkpoints: commits in the long chats' worktrees, ranges over the chat's rows.
  for (const id of longSessions) {
    const session = store.getSession(id)!;
    const cwd = session.cwd;
    const commits: string[] = [git(cwd, "rev-parse", "HEAD")];
    const per = Math.min(size.turns, 60);
    for (let c = 0; c < per; c++) {
      fs.writeFileSync(path.join(cwd, `t${c}.ts`), `export const t = ${c};\n`);
      git(cwd, "add", "-A");
      git(cwd, "commit", "-q", "-m", `turn ${c}`);
      commits.push(git(cwd, "rev-parse", "HEAD"));
    }
    const total = store.lastSeq(id);
    const first = (db.prepare("SELECT MIN(seq) AS s FROM messages WHERE session_id=?").get(id) as { s: number }).s;
    const span = Math.floor((total - first) / size.turns);
    for (let t = 0; t < size.turns; t++) {
      const row = store.addTurn(id, `turn ${t}: do the thing`, first + t * span);
      const at = Math.min(t, per - 1);
      store.setTurnStartCommit(id, row.n, commits[at]!);
      store.endTurn(id, row.n, first + (t + 1) * span - 1, commits[Math.min(at + 1, commits.length - 1)]!);
    }
  }
  // The one-shot data repairs the Room runs at start (each copies the database first): done here, so a run measures a
  // host that has already shipped, not its first start.
  store.nameUnnamedDucks();
  store.keepClosedDuckNames();
  store.recordImpliedDuckStreams();
  store.backfillPostThreads();
  store.backfillAuthorKinds();
  store.close();
  return { dbPath, dir, ponds, longSessions, openSession: ponds[0]!.streams[ponds[0]!.streams.length - 1]!.sessionId };
}
