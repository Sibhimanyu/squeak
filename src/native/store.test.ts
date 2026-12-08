import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { MessageRow } from "./types.js";
import { Room } from "./room.js";
import { NativeStore } from "./store.js";
import { MIGRATIONS } from "./store-schema.js";
import { rawDbForTests } from "./store-test-support.js";

describe("NativeStore", () => {
  const REMOVED = [
    "duck-names-no-digits",
    "duck-names-are-masks",
    "archived-to-off-duty",
    "hide-move-notes",
    "ducks-to-pond",
  ];
  const migrationRows = (store: NativeStore) =>
    rawDbForTests(store).prepare("SELECT name, at FROM host_migrations ORDER BY name").all() as {
      name: string;
      at: string;
    }[];

  it("a new store and the Room built on it write no host_migrations row for the five removed one-shots", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "native-store-")), "native.db");
    const store = new NativeStore(file);
    new Room({ store, ownerName: () => "Sam" });
    expect(
      migrationRows(store)
        .map((r) => r.name)
        .filter((n) => REMOVED.includes(n)),
    ).toEqual([]);
  });

  it("opens a DB that already holds the five rows: no throw, rows untouched", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "native-store-")), "native.db");
    const first = new NativeStore(file);
    for (const name of REMOVED)
      rawDbForTests(first)
        .prepare("INSERT INTO host_migrations (name, at) VALUES (?,?)")
        .run(name, "2026-01-01T00:00:00.000Z");
    const before = migrationRows(first).filter((r) => REMOVED.includes(r.name));
    first.close();
    const again = new NativeStore(file);
    new Room({ store: again, ownerName: () => "Sam" });
    expect(migrationRows(again).filter((r) => REMOVED.includes(r.name))).toEqual(before);
  });

  it("opens a DB with session_ducks rows: no throw, the table is kept, and nothing reads it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-"));
    const file = path.join(dir, "native.db");
    const first = new NativeStore(file);
    first.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const s = first.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Old" });
    rawDbForTests(first)
      .prepare("INSERT INTO session_ducks (session_id, name, role, state) VALUES (?,?,?,?)")
      .run(s.id, "Pip", "layout", "closed");
    first.close();

    const store = new NativeStore(file);
    const db = rawDbForTests(store);
    const prepare = vi.spyOn(db, "prepare");
    new Room({ store, ownerName: () => "Sam" });
    const duck = store.duckBySession(s.id)!;
    expect(duck).toMatchObject({ role: null, state: "open", colourSeed: s.id, currentSessionId: s.id });
    expect(duck.name).not.toBe("Pip");
    expect(prepare.mock.calls.map(([sql]) => String(sql)).filter((sql) => /session_ducks/.test(sql))).toEqual([]);
    prepare.mockRestore();
    expect(db.prepare("SELECT name, state FROM session_ducks WHERE session_id=?").get(s.id)).toEqual({
      name: "Pip",
      state: "closed",
    });
    store.close();
  });

  it("reads a long chat's tail from the index, whatever the chat's length (perf)", () => {
    const store = new NativeStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "native-store-")), "native.db"));
    const other = store.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    const s = store.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    const body = "x".repeat(2000);
    rawDbForTests(store).exec("BEGIN");
    for (let i = 0; i < 6000; i++) {
      store.appendMessage(i % 2 ? s.id : other.id, "agent", "assistant", {
        message: { content: [{ type: "text", text: body }] },
      });
    }
    store.appendMessage(s.id, "user", "user", { big: "y".repeat(600_000) });
    rawDbForTests(store).exec("COMMIT");
    const started = performance.now();
    const tail = store.messagesBefore(s.id, null, 500);
    const took = performance.now() - started;
    expect(tail).toHaveLength(500);
    expect(tail.at(-1)!.kind).toBe("user");
    expect(took).toBeLessThan(1500);
    const plan = rawDbForTests(store)
      .prepare(
        "EXPLAIN QUERY PLAN SELECT * FROM messages WHERE session_id=? AND seq<? AND hidden=0 ORDER BY seq DESC LIMIT ?",
      )
      .all(s.id, 1e9, 500) as { detail: string }[];
    expect(plan.map((p) => p.detail).join(" ")).toMatch(/USING (COVERING )?INDEX messages_session/);
  });

  it("leaves out the kinds a reader asks to skip, and counts the limit over what is kept", () => {
    const store = new NativeStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "native-store-")), "native.db"));
    const s = store.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    for (let i = 0; i < 30; i++) store.appendMessage(s.id, "agent", "system/task_progress", { n: i });
    store.appendMessage(s.id, "agent", "assistant", { a: 1 });
    store.appendMessage(s.id, "agent", "system/init", { big: "z".repeat(27_000) });
    store.appendMessage(s.id, "user", "user", { b: 2 });
    const lean = store.messagesAfter(s.id, 0, 2, ["system/task_progress", "system/init"]);
    expect(lean.map((m) => m.kind)).toEqual(["assistant", "user"]);
    expect(store.messagesAfter(s.id, 0, 500)).toHaveLength(33);
  });

  it("helperRows reads a chat's last day through the created_at index, skips an idle chat, and keeps the author", () => {
    const store = new NativeStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "native-store-")), "native.db"));
    const s = store.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    const launch = { message: { content: [{ type: "tool_use", id: "t1", name: "Task", input: {} }] } };
    store.appendMessage(s.id, "agent", "assistant", launch);
    store.appendMessage(s.id, "agent", "assistant", { ...launch, parent_tool_use_id: "t1" });
    store.appendMessage(s.id, "user", "user/text", { text: "mine" });
    const day = new Date(Date.now() - 86_400_000).toISOString();
    expect(store.helperRows(s.id, day)).toHaveLength(1);
    expect(store.helperRows(s.id, new Date(Date.now() + 1000).toISOString())).toHaveLength(0);
    const plan = rawDbForTests(store)
      .prepare(
        "EXPLAIN QUERY PLAN SELECT seq FROM messages INDEXED BY messages_session_created WHERE session_id=? AND created_at>=?",
      )
      .all(s.id, day) as { detail: string }[];
    expect(plan.map((p) => p.detail).join(" ")).toContain("messages_session_created");
  });

  it("keeps every step of every turn, thinking and tool calls included, across a reopen, and pages them whole", () => {
    // The Mac builds a finished turn's folded steps from these rows: nothing may be dropped, for either agent.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-"));
    const file = path.join(dir, "native.db");
    const a = new NativeStore(file);
    const s = a.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    const rows: [MessageRow["role"], string, unknown][] = [
      ["user", "user/text", { text: "first" }],
      ["agent", "assistant", { message: { content: [{ type: "thinking", thinking: "plan" }] } }],
      [
        "agent",
        "assistant",
        { message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
      ],
      ["agent", "user", { message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "a" }] } }],
      ["agent", "assistant", { message: { content: [{ type: "text", text: "done" }] } }],
      ["user", "user/text", { text: "second" }],
      ["agent", "item/commandExecution", { id: "c1", command: "npm test", exitCode: 0, aggregatedOutput: "ok" }],
      ["agent", "item/agentMessage", { text: "done too" }],
    ];
    for (const [role, kind, payload] of rows) a.appendMessage(s.id, role, kind, payload);
    a.close();
    const b = new NativeStore(file);
    const tail = b.messagesBefore(s.id, null, 100);
    expect(tail.map((m) => m.kind)).toEqual(rows.map((r) => r[1]));
    expect(tail.map((m) => m.payload)).toEqual(rows.map((r) => r[2]));
    // A page before a cursor is the rows just under it, whole and in order.
    const page = b.messagesBefore(s.id, tail[5]!.seq, 3);
    expect(page.map((m) => m.kind)).toEqual(["assistant", "user", "assistant"]);
    expect(b.getSession(s.id)!.prunedThrough).toBe(0);
    b.close();
  });

  it("migrates a new file to the latest version and leaves a second open alone", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-"));
    const file = path.join(dir, "nested", "native.db");
    const a = new NativeStore(file);
    expect(rawDbForTests(a).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    expect(rawDbForTests(a).pragma("journal_mode", { simple: true })).toBe("wal");
    const s = a.createSession({ cwd: "/x", agent: "claude", model: "opus-5-1m", permissionMode: "default" });
    a.close();
    const b = new NativeStore(file);
    expect(b.getSession(s.id)?.cwd).toBe("/x");
    expect(rawDbForTests(b).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    b.close();
  });

  it("adds the author columns to an existing database, once, keeping its rows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-"));
    const file = path.join(dir, "native.db");
    const old = new NativeStore(file);
    // Roll back to the schema before authors: drop the columns and the version.
    rawDbForTests(old).exec(
      "ALTER TABLE messages DROP COLUMN author_id; ALTER TABLE messages DROP COLUMN author_name;",
    );
    rawDbForTests(old).exec("ALTER TABLE queue DROP COLUMN author_id; ALTER TABLE queue DROP COLUMN author_name;");
    // And the stream title column, which came after.
    rawDbForTests(old).exec("ALTER TABLE workspaces DROP COLUMN title;");
    // And the queue's hold flag.
    rawDbForTests(old).exec("ALTER TABLE queue DROP COLUMN held;");
    // And the session archive time.
    rawDbForTests(old).exec("ALTER TABLE sessions DROP COLUMN archived_at;");
    // And the automatic-title columns.
    rawDbForTests(old).exec(
      "ALTER TABLE sessions DROP COLUMN title_auto; ALTER TABLE sessions DROP COLUMN title_tried;",
    );
    // And the project kind.
    rawDbForTests(old).exec("ALTER TABLE projects DROP COLUMN kind;");
    rawDbForTests(old).exec(
      "ALTER TABLE project_settings DROP COLUMN clone_dependencies; ALTER TABLE project_settings DROP COLUMN auto_compact_tokens;",
    );
    rawDbForTests(old).exec("DROP TABLE timeline_events;");
    rawDbForTests(old).exec("ALTER TABLE queue DROP COLUMN client_nonce;");
    // Ducks own their branch: its columns are the newest migration.
    rawDbForTests(old).exec(
      "ALTER TABLE sessions DROP COLUMN branch; ALTER TABLE ducks DROP COLUMN workspace_id; ALTER TABLE ducks DROP COLUMN branch;",
    );
    rawDbForTests(old).exec("DROP TABLE shown_artifacts;"); // the Artifacts migration is newest
    rawDbForTests(old).exec("ALTER TABLE queue DROP COLUMN room;"); // the queue's room mark is the newest
    rawDbForTests(old).exec(
      "ALTER TABLE project_settings DROP COLUMN ask_before_starting; ALTER TABLE project_settings DROP COLUMN max_working_ducks;",
    ); // the Task start rules are the newest
    rawDbForTests(old).exec("ALTER TABLE room_posts DROP COLUMN detail; ALTER TABLE room_posts DROP COLUMN reply_to;");
    rawDbForTests(old).exec("DROP TABLE pond_notebook;");
    rawDbForTests(old).exec("ALTER TABLE room_posts DROP COLUMN canvases;"); // the Room canvas cards are the newest
    rawDbForTests(old).exec(
      "ALTER TABLE sessions DROP COLUMN title_stage; ALTER TABLE messages DROP COLUMN hidden; ALTER TABLE room_posts DROP COLUMN summary; ALTER TABLE room_posts DROP COLUMN full_body; ALTER TABLE sessions DROP COLUMN error_seen_at;",
    ); // the newest columns
    rawDbForTests(old).pragma(`user_version = ${MIGRATIONS.length - 39}`);
    rawDbForTests(old)
      .prepare(
        "INSERT INTO messages (session_id,role,kind,payload,created_at) VALUES ('s','user','user/text','{}','t')",
      )
      .run();
    old.close();
    const store = new NativeStore(file);
    expect(rawDbForTests(store).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    expect(store.messagesAfter("s")[0]).not.toHaveProperty("author");
    const q = store.enqueue("s", "later");
    expect(store.holdQueued("s", q.id, true)).toBe(true);
    expect(store.queued("s")[0]!.held).toBe(true);
    expect(store.dequeue("s")).toBeNull();
    store.close();
    expect(new NativeStore(file).messagesAfter("s")).toHaveLength(1);
  });

  it("rewrites old status names in stored chats", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-"));
    const file = path.join(dir, "native.db");
    const old = new NativeStore(file);
    const ids = ["needs_user_permission", "needs_plan_response", "needs_user_input", "cancelling", "working"].map(
      (status) => {
        const row = old.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
        rawDbForTests(old).prepare("UPDATE sessions SET status=? WHERE id=?").run(status, row.id);
        return row.id;
      },
    );
    rawDbForTests(old).exec(
      "ALTER TABLE sessions DROP COLUMN title_auto; ALTER TABLE sessions DROP COLUMN title_tried;",
    );
    // And the project kind.
    rawDbForTests(old).exec("ALTER TABLE projects DROP COLUMN kind;");
    rawDbForTests(old).exec(
      "ALTER TABLE project_settings DROP COLUMN clone_dependencies; ALTER TABLE project_settings DROP COLUMN auto_compact_tokens;",
    );
    rawDbForTests(old).exec("DROP TABLE timeline_events;");
    rawDbForTests(old).exec("ALTER TABLE queue DROP COLUMN client_nonce;");
    // Ducks own their branch: its columns are the newest migration.
    rawDbForTests(old).exec(
      "ALTER TABLE sessions DROP COLUMN branch; ALTER TABLE ducks DROP COLUMN workspace_id; ALTER TABLE ducks DROP COLUMN branch;",
    );
    rawDbForTests(old).exec("DROP TABLE shown_artifacts;");
    rawDbForTests(old).exec("ALTER TABLE queue DROP COLUMN room;"); // the queue's room mark is the newest
    rawDbForTests(old).exec(
      "ALTER TABLE project_settings DROP COLUMN ask_before_starting; ALTER TABLE project_settings DROP COLUMN max_working_ducks;",
    ); // the Task start rules are the newest
    rawDbForTests(old).exec("ALTER TABLE room_posts DROP COLUMN detail; ALTER TABLE room_posts DROP COLUMN reply_to;");
    rawDbForTests(old).exec("DROP TABLE pond_notebook;");
    rawDbForTests(old).exec("ALTER TABLE room_posts DROP COLUMN canvases;"); // the Room canvas cards are the newest
    rawDbForTests(old).exec(
      "ALTER TABLE sessions DROP COLUMN title_stage; ALTER TABLE messages DROP COLUMN hidden; ALTER TABLE room_posts DROP COLUMN summary; ALTER TABLE room_posts DROP COLUMN full_body; ALTER TABLE sessions DROP COLUMN error_seen_at;",
    ); // the newest columns
    rawDbForTests(old).pragma(`user_version = ${MIGRATIONS.length - 35}`);
    old.close();
    const store = new NativeStore(file);
    expect(ids.map((id) => store.getSession(id)!.status)).toEqual([
      "awaiting_approval",
      "awaiting_plan",
      "awaiting_answer",
      "stopping",
      "working",
    ]);
    store.close();
  });

  it("stores a message's author and returns it only when there is one", () => {
    const store = new NativeStore(":memory:");
    const s = store.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    const own = store.appendMessage(s.id, "user", "user/text", { text: "mine" });
    const theirs = store.appendMessage(s.id, "user", "user/text", { text: "hi" }, { id: "m2", name: "Aarav" });
    expect(own).not.toHaveProperty("author");
    expect(theirs.author).toEqual({ id: "m2", name: "Aarav" });
    const rows = store.messagesAfter(s.id, 0);
    expect(rows[0]).not.toHaveProperty("author");
    expect(rows[1]!.author).toEqual({ id: "m2", name: "Aarav" });
    expect(store.messagesBefore(s.id, null, 10)[1]!.author).toEqual({ id: "m2", name: "Aarav" });
    expect(store.enqueue(s.id, "later", { id: "m2", name: "Aarav" }).author?.name).toBe("Aarav");
    expect(store.queued(s.id)[0]!.author).toEqual({ id: "m2", name: "Aarav" });
  });

  it("applies only the migrations above the stored version", () => {
    const store = new NativeStore(":memory:");
    const tables = rawDbForTests(store).prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
      name: string;
    }[];
    for (const t of ["projects", "workspaces", "sessions", "messages", "requests", "queue"]) {
      expect(tables.map((x) => x.name)).toContain(t);
    }
  });

  it("22.8: the role columns migrate once; a database that has them already skips them; an old one gains them", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-role-"));
    const file = path.join(dir, "native.db");
    const old = new NativeStore(file);
    const s = old.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    rawDbForTests(old).exec("ALTER TABLE sessions DROP COLUMN role_name; ALTER TABLE sessions DROP COLUMN role_tools;");
    rawDbForTests(old).pragma(`user_version = ${MIGRATIONS.length - 14}`);
    old.close();
    for (let pass = 0; pass < 2; pass++) {
      const store = new NativeStore(file);
      expect(rawDbForTests(store).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
      expect(store.roleOf(s.id)).toBeNull();
      const r = store.createSession({
        cwd: "/x",
        agent: "claude",
        model: "m",
        permissionMode: "default",
        roleName: "Reviewer",
        roleTools: ["read", "squeak"],
      });
      expect(store.roleOf(r.id)).toEqual({ name: "Reviewer", tools: ["read", "squeak"] });
      store.close();
    }
  });

  it("22.8: the role migration skips columns an earlier dev build already added", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-role2-"));
    const file = path.join(dir, "native.db");
    const old = new NativeStore(file);
    rawDbForTests(old).pragma(`user_version = ${MIGRATIONS.length - 14}`);
    old.close();
    const store = new NativeStore(file);
    expect(rawDbForTests(store).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    store.close();
  });

  it("gives messages a rising seq and pages from a cursor", () => {
    const store = new NativeStore(":memory:");
    const s = store.createSession({ cwd: "/x", agent: "codex", model: "m", permissionMode: "default" });
    const seqs = [1, 2, 3].map((n) => store.appendMessage(s.id, "agent", "k", { n }).seq);
    expect(seqs[2]! > seqs[1]! && seqs[1]! > seqs[0]!).toBe(true);
    expect(store.messagesAfter(s.id, seqs[0]!).map((m) => m.payload)).toEqual([{ n: 2 }, { n: 3 }]);
    expect(store.messagesAfter(s.id, 0, 1)).toHaveLength(1);
    expect(store.lastSeq(s.id)).toBe(seqs[2]);
    store.pruneMessages(s.id, seqs[1]!);
    expect(store.messagesAfter(s.id, 0)).toHaveLength(1);
    expect(store.getSession(s.id)?.prunedThrough).toBe(seqs[1]);
  });

  it("resolves a request once and queues in order", () => {
    const store = new NativeStore(":memory:");
    const s = store.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    const r = store.createRequest(s.id, "tool", { toolName: "Bash" });
    expect(store.openRequests(s.id)).toHaveLength(1);
    expect(store.resolveRequest(r.id, { decision: "allow" })).toBe(true);
    expect(store.resolveRequest(r.id, { decision: "deny" })).toBe(false);
    expect(store.getRequest(r.id)?.resolution).toEqual({ decision: "allow" });
    store.enqueue(s.id, "one");
    store.enqueue(s.id, "two");
    expect(store.dequeue(s.id)?.text).toBe("one");
    expect(store.dequeue(s.id)?.text).toBe("two");
    expect(store.dequeue(s.id)).toBeNull();
  });

  it("keeps a chat's allow rules across a host restart (file db, migration 2)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-rules-"));
    const file = path.join(dir, "native.db");
    let store = new NativeStore(file);
    const s = store.createSession({ cwd: "/x", agent: "claude", model: "m", permissionMode: "default" });
    const a = store.addRule(s.id, { kind: "bash-prefix", value: "npm test" });
    expect(store.addRule(s.id, { kind: "bash-prefix", value: "npm test" }).id).toBe(a.id);
    store.addRule(s.id, { kind: "tool", value: "Edit" });
    store.close();
    store = new NativeStore(file);
    expect(rawDbForTests(store).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    expect(store.listRules(s.id).map((r) => `${r.kind}:${r.value}`)).toEqual(["bash-prefix:npm test", "tool:Edit"]);
    expect(store.removeRule(s.id, a.id)).toBe(true);
    expect(store.listRules(s.id)).toHaveLength(1);
    expect(store.listRules("other")).toEqual([]);
    store.close();
  });
  it("gives a chat the workspace its folder is, at creation and by repair, and leaves strangers alone", () => {
    const store = new NativeStore(":memory:");
    const p = store.createProject({ name: "greenroom", rootPath: "/r", defaultBranch: "main" });
    const ws = store.createWorkspace({ projectId: p.id, name: "hong-kong", path: "/r/hong-kong", branch: "b" });
    const made = store.createSession({ cwd: "/r/hong-kong", agent: "claude", model: "m", permissionMode: "default" });
    expect(made.workspaceId).toBe(ws.id);
    const stranger = store.createSession({ cwd: "/elsewhere", agent: "claude", model: "m", permissionMode: "default" });
    expect(stranger.workspaceId).toBeNull();
    rawDbForTests(store).prepare("UPDATE sessions SET workspace_id=NULL WHERE id=?").run(made.id);
    rawDbForTests(store).prepare("UPDATE sessions SET workspace_id='' WHERE id=?").run(stranger.id);
    expect(store.adoptWorkspaces()).toBe(1);
    expect(store.getSession(made.id)?.workspaceId).toBe(ws.id);
    expect(store.getSession(stranger.id)?.workspaceId ?? "").toBe("");
    expect(store.adoptWorkspaces()).toBe(0);
  });

  describe("ducks own their branch: migration and links", () => {
    const rewind = (file: string, withoutDuckTables = false) => {
      const old = new NativeStore(file);
      const project = old.createProject({ name: "p", rootPath: "/p", defaultBranch: "main" });
      const ws = old.createWorkspace({ projectId: project.id, name: "quiet", path: "/w/quiet", branch: "feat/quiet" });
      const onBranch = old.createSession({
        cwd: ws.path,
        agent: "claude",
        model: "m",
        permissionMode: "default",
        workspaceId: ws.id,
      });
      const inMain = old.createSession({ cwd: "/p", agent: "claude", model: "m", permissionMode: "default" });
      const d1 = old.duckForSession(onBranch.id, project.id)!;
      const d2 = old.duckForSession(inMain.id, project.id)!;
      rawDbForTests(old).exec(
        "ALTER TABLE sessions DROP COLUMN branch; ALTER TABLE ducks DROP COLUMN workspace_id; ALTER TABLE ducks DROP COLUMN branch;",
      );
      if (withoutDuckTables)
        rawDbForTests(old).exec("DROP TABLE ducks; DROP TABLE duck_sessions; DROP TABLE session_ducks;");
      rawDbForTests(old).exec("DROP TABLE shown_artifacts;");
      rawDbForTests(old).exec("ALTER TABLE queue DROP COLUMN room;"); // the queue's room mark is the newest
      rawDbForTests(old).exec(
        "ALTER TABLE project_settings DROP COLUMN ask_before_starting; ALTER TABLE project_settings DROP COLUMN max_working_ducks;",
      ); // the Task start rules are the newest
      rawDbForTests(old).exec(
        "ALTER TABLE room_posts DROP COLUMN detail; ALTER TABLE room_posts DROP COLUMN reply_to;",
      );
      rawDbForTests(old).exec("DROP TABLE pond_notebook;");
      rawDbForTests(old).exec("ALTER TABLE room_posts DROP COLUMN canvases;"); // the Room canvas cards are the newest
      rawDbForTests(old).exec("DROP TABLE host_migrations; DROP TABLE deleted_duck_chats;"); // the No Archived migration is the newest
      rawDbForTests(old).exec(
        "ALTER TABLE sessions DROP COLUMN title_stage; ALTER TABLE messages DROP COLUMN hidden; ALTER TABLE room_posts DROP COLUMN summary; ALTER TABLE room_posts DROP COLUMN full_body; ALTER TABLE sessions DROP COLUMN error_seen_at;",
      ); // the newest columns
      rawDbForTests(old).pragma(`user_version = ${MIGRATIONS.length - 27}`);
      old.close();
      return { ws, onBranch, inMain, d1, d2 };
    };

    it("streams become branches, chats ducks on that branch, Main chats ducks on main; idempotent", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-"));
      const file = path.join(dir, "native.db");
      const { ws, onBranch, inMain, d1, d2 } = rewind(file);
      for (let pass = 0; pass < 2; pass++) {
        const store = new NativeStore(file);
        expect(rawDbForTests(store).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
        expect(store.getSession(onBranch.id)).toMatchObject({ branch: "feat/quiet", duckId: d1.id });
        expect(store.getSession(inMain.id)!.branch).toBeUndefined();
        expect(store.duckRow(d1.id)).toMatchObject({ workspaceId: ws.id, branch: "feat/quiet" });
        expect(store.duckRow(d2.id)).toMatchObject({ workspaceId: null, branch: null });
        expect(store.listSessions()).toHaveLength(2);
        store.close();
      }
    });

    it("makes the duck tables itself when an old database never had them", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-store-"));
      const file = path.join(dir, "native.db");
      const { onBranch } = rewind(file, true);
      const store = new NativeStore(file);
      expect(store.getSession(onBranch.id)).toMatchObject({ branch: "feat/quiet" });
      expect(store.duckForSession(onBranch.id, "p")).toMatchObject({ branch: "feat/quiet" });
      store.close();
    });

    it("a new chat carries its workspace's branch; the duck follows its current chat; a renamed branch follows everywhere", () => {
      const store = new NativeStore(":memory:");
      const project = store.createProject({ name: "p", rootPath: "/p", defaultBranch: "main" });
      const ws = store.createWorkspace({ projectId: project.id, name: "a", path: "/w/a", branch: "bird" });
      const s = store.createSession({
        cwd: ws.path,
        agent: "claude",
        model: "m",
        permissionMode: "default",
        workspaceId: ws.id,
      });
      expect(s.branch).toBe("bird");
      const duck = store.createDuck({ projectId: project.id, currentSessionId: s.id });
      expect(duck).toMatchObject({ workspaceId: ws.id, branch: "bird" });
      const main = store.createSession({ cwd: "/p", agent: "claude", model: "m", permissionMode: "default" });
      store.attachSessionToDuck(duck.id, main.id);
      expect(store.duckRow(duck.id)).toMatchObject({ workspaceId: null, branch: null });
      store.attachSessionToDuck(duck.id, s.id);
      store.markBranchRenamed(ws.id, "feat/login");
      expect(store.getSession(s.id)!.branch).toBe("feat/login");
      expect(store.duckRow(duck.id)!.branch).toBe("feat/login");
      expect(store.ducksInStream(ws.id).map((d) => d.id)).toEqual([duck.id]);
    });

    it("a Duck's chat carries the Duck's colourSeed in the session list; a chat with no Duck carries none", () => {
      const store = new NativeStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "native-store-")), "native.db"));
      const project = store.createProject({ name: "p", rootPath: "/p", defaultBranch: "main" });
      const mk = () => store.createSession({ cwd: "/p", agent: "claude", model: "m", permissionMode: "default" });
      const withDuck = mk();
      const plain = mk();
      const duck = store.createDuck({ projectId: project.id, colourSeed: "seed-teal", currentSessionId: withDuck.id });
      store.attachSessionToDuck(duck.id, withDuck.id);
      const listed = new Map(store.listSessions().map((s) => [s.id, s] as const));
      expect(listed.get(withDuck.id)!.colourSeed).toBe("seed-teal");
      expect(store.getSession(withDuck.id)!.colourSeed).toBe("seed-teal");
      expect(listed.get(plain.id)).not.toHaveProperty("colourSeed");
      store.close();
    });
  });
});
