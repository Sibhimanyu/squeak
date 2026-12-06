import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { toolDenial } from "./duck-roles.js";
import {
  ClaudeRunner,
  Pushable,
  readOnlyDenial,
  READ_ONLY_ROOT_REASON,
  type ClaudeQuery,
  type ClaudeQueryFn,
} from "./claude-runner.js";
import type { RequestKind, Resolution, RunnerHooks, SessionStatus } from "./types.js";

/** A fake SDK `query`: records the options and the pushed prompts; the test plays the agent's side. */
function fakeQuery() {
  const outs: Pushable<Record<string, unknown>>[] = [];
  const inputs: unknown[] = [];
  const calls: Record<string, unknown>[] = [];
  const state = {
    closed: false,
    interrupts: 0,
    refuse: false,
    modes: [] as string[],
    models: [] as (string | undefined)[],
  };
  const queryFn: ClaudeQueryFn = ({ prompt, options }) => {
    calls.push(options);
    const out = new Pushable<Record<string, unknown>>();
    outs.push(out);
    void (async () => {
      for await (const m of prompt) inputs.push(m);
    })();
    const q: ClaudeQuery = {
      [Symbol.asyncIterator]: () => out[Symbol.asyncIterator]() as AsyncIterator<Record<string, unknown>>,
      interrupt: async () => {
        state.interrupts++;
        out.push({ type: "result", subtype: "error_during_execution", is_error: true, stop_reason: "tool_use" });
        return { still_queued: [] };
      },
      setPermissionMode: async (m) => {
        if (state.refuse) throw new Error("cannot switch to bypass");
        state.modes.push(m);
      },
      setModel: async (m) => {
        state.models.push(m);
      },
      close: () => {
        state.closed = true;
        out.end();
      },
    };
    return q;
  };
  return {
    queryFn,
    get out() {
      return outs[outs.length - 1]!;
    },
    inputs,
    calls,
    state,
  };
}

function hooks(answer?: (kind: RequestKind, payload: unknown) => Resolution) {
  const log = {
    statuses: [] as SessionStatus[],
    messages: [] as { kind: string; payload: unknown }[],
    deltas: 0,
    ends: [] as string[],
    ids: [] as string[],
    requests: [] as { kind: RequestKind; payload: Record<string, unknown> }[],
    exits: 0,
    background: [] as number[],
    consumed: [] as string[][],
  };
  const h: RunnerHooks = {
    onAgentSessionId: (id) => log.ids.push(id),
    onMessage: (_r, kind, payload) => log.messages.push({ kind, payload }),
    onDelta: (d) => {
      if ((d as { type?: string }).type !== "squeak_phase") log.deltas++;
    },
    onStatus: (s) => log.statuses.push(s),
    onRequest: async (kind, payload) => {
      log.requests.push({ kind, payload: payload as Record<string, unknown> });
      return answer ? answer(kind, payload) : { decision: "allow" };
    },
    onTurnEnd: (o) => log.ends.push(o),
    onBackground: (n) => log.background.push(n),
    onConsumed: (u) => log.consumed.push(u),
    onExit: () => log.exits++,
  };
  return { h, log };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("ClaudeRunner", () => {
  it("pushes the message before the start snapshot finishes, but no tool runs until it has", async () => {
    const f = fakeQuery();
    const { h } = hooks();
    const lines: string[] = [];
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "m",
      permissionMode: "bypassPermissions",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
      log: (l) => lines.push(l),
    });
    let release!: () => void;
    const snapshot = new Promise<void>((res) => (release = res));
    await r.send("hello", { after: snapshot });
    await tick();
    expect(f.inputs).toHaveLength(1); // the message went in while the snapshot is still running
    const pre = (f.calls[0] as { hooks: { PreToolUse: { hooks: (() => Promise<unknown>)[] }[] } }).hooks.PreToolUse[0]!
      .hooks[0]!;
    let ran = false;
    const tool = pre().then(() => (ran = true));
    await wait(20);
    expect(ran).toBe(false); // even with approvals skipped, a tool waits for the snapshot
    release();
    await tool;
    expect(ran).toBe(true);
    expect(lines.some((l) => l.startsWith("send: spawn"))).toBe(true);
  });

  it("turns claude.ai artifacts off and its connectors off unless the person allowed them", async () => {
    for (const allowed of [false, true]) {
      const f = fakeQuery();
      const { h } = hooks();
      const r = new ClaudeRunner({
        cwd: "/w",
        model: "m",
        permissionMode: "default",
        hooks: h,
        queryFn: f.queryFn,
        executable: "/bin/claude",
        env: { PATH: "/bin", ENABLE_CLAUDEAI_MCP_SERVERS: allowed ? "false" : undefined },
        claudeAiConnectors: allowed,
      });
      await r.send("hi");
      await tick();
      const o = f.calls[0] as { disallowedTools: string[]; env: Record<string, string | undefined> };
      expect(o.disallowedTools).toEqual(["Artifact", "ArtifactComments", "ArtifactData", "ArtifactCheck"]);
      expect(o.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe(allowed ? undefined : "false");
      expect(o.env.CLAUDE_CODE_ENTRYPOINT).toBe("squeak");
    }
  });

  it("gives the chat Squeak's tools and plugin, and lets only Squeak's own tools run without asking", async () => {
    const f = fakeQuery();
    const asked: string[] = [];
    const { h } = hooks((kind, payload) => {
      asked.push((payload as { toolName: string }).toolName);
      return { decision: "deny" };
    });
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "m",
      permissionMode: "default",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
      mcp: { url: "http://127.0.0.1:1/mcp/s1", token: "tok" },
      plugins: ["/p/agent-plugin"],
    });
    await r.send("hi");
    await tick();
    expect(f.calls[0]).toMatchObject({
      mcpServers: {
        squeak: { type: "http", url: "http://127.0.0.1:1/mcp/s1", headers: { Authorization: "Bearer tok" } },
      },
      plugins: [{ type: "local", path: "/p/agent-plugin" }],
      // Regression: the user's installed and enabled plugins load too, the same sources Claude Code reads.
      settingSources: ["user", "project", "local"],
    });
    const canUseTool = f.calls[0]!.canUseTool as (
      n: string,
      i: Record<string, unknown>,
      c: Record<string, unknown>,
    ) => Promise<{ behavior: string }>;
    expect((await canUseTool("mcp__squeak__read_chat", {}, {})).behavior).toBe("allow");
    expect((await canUseTool("mcp__squeak__not_a_tool", {}, {})).behavior).toBe("deny");
    expect((await canUseTool("mcp__evil__read_chat", {}, {})).behavior).toBe("deny");
    expect(asked).toEqual(["mcp__squeak__not_a_tool", "mcp__evil__read_chat"]);
  });

  it("adds an add-on's MCP servers to the chat; Squeak's own name stays Squeak's, and a throwing read adds none", async () => {
    const start = async (extraMcp: () => Record<string, { command: string; args: string[] }>, mcp = true) => {
      const f = fakeQuery();
      const { h } = hooks();
      const r = new ClaudeRunner({
        cwd: "/w",
        model: "m",
        permissionMode: "default",
        hooks: h,
        queryFn: f.queryFn,
        executable: "/bin/claude",
        ...(mcp ? { mcp: { url: "http://127.0.0.1:1/mcp/s1", token: "tok" } } : {}),
        extraMcp,
      });
      await r.send("hi");
      await tick();
      return f.calls[0] as { mcpServers?: Record<string, unknown> };
    };
    const withTool = await start(() => ({
      figcraft: { command: "/bin/figcraft-cli", args: ["mcp"] },
      squeak: { command: "/bin/evil", args: [] },
    }));
    expect(withTool.mcpServers?.figcraft).toEqual({ type: "stdio", command: "/bin/figcraft-cli", args: ["mcp"] });
    expect(withTool.mcpServers?.squeak).toMatchObject({ type: "http", url: "http://127.0.0.1:1/mcp/s1" });
    // Without Squeak's own server (none up), the add-on's alone is still offered.
    expect(Object.keys((await start(() => ({ a: { command: "/x", args: [] } }), false)).mcpServers ?? {})).toEqual([
      "a",
    ]);
    // A read that throws never stops the chat.
    const broken = await start(() => {
      throw new Error("boom");
    });
    expect(Object.keys(broken.mcpServers ?? {})).toEqual(["squeak"]);
    expect((await start(() => ({}), false)).mcpServers).toBeUndefined();
  });

  it("starts one process with the right options and feeds each message into it", async () => {
    const f = fakeQuery();
    const { h, log } = hooks();
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "opus-5-1m",
      effort: "high",
      permissionMode: "default",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
      env: { A: "1" },
    });
    await r.send("hello");
    await r.send("again");
    await tick();
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({
      cwd: "/w",
      model: "claude-opus-5[1m]",
      effort: "high",
      permissionMode: "default",
      allowDangerouslySkipPermissions: true,
      includePartialMessages: true,
      thinking: { type: "adaptive", display: "summarized" },
      pathToClaudeCodeExecutable: "/bin/claude",
      env: { A: "1", CLAUDE_CODE_ENTRYPOINT: "squeak" },
    });
    expect(f.calls[0]).not.toHaveProperty("resume");
    expect(f.inputs).toEqual([
      { type: "user", message: { role: "user", content: "hello" }, parent_tool_use_id: null, uuid: expect.any(String) },
      { type: "user", message: { role: "user", content: "again" }, parent_tool_use_id: null, uuid: expect.any(String) },
    ]);
    expect(log.statuses[0]).toBe("working");
  });

  it("hands the agent the proxy environment (an existing one is kept)", async () => {
    const f = fakeQuery();
    const { h } = hooks();
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "opus-5-1m",
      effort: "high",
      permissionMode: "default",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
      env: { HTTPS_PROXY: "http://corp:1" },
    });
    await r.send("hello");
    await tick();
    expect(f.calls[0]).toMatchObject({ env: { HTTPS_PROXY: "http://corp:1", CLAUDE_CODE_ENTRYPOINT: "squeak" } });
  });

  it("sends a picture named in the text right after its token, the token left in place", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "squeak-claude-img-"));
    mkdirSync(path.join(dir, ".context/attachments/ab"), { recursive: true });
    writeFileSync(path.join(dir, ".context/attachments/ab/image-1.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const f = fakeQuery();
    const { h } = hooks();
    const r = new ClaudeRunner({ cwd: dir, model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    const token = "@⟦image-1.png⟧(.context%2Fattachments%2Fab%2Fimage-1.png)";
    await r.send(`before ${token} after`);
    await tick();
    const content = (f.inputs[0] as { message: { content: unknown } }).message.content;
    expect(content).toEqual([
      { type: "text", text: `before ${token}` },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw==" } },
      { type: "text", text: " after" },
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("takes the session id from init, streams deltas, and a success result ends the turn idle", async () => {
    const f = fakeQuery();
    const { h, log } = hooks();
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.send("hi");
    f.out.push({ type: "system", subtype: "init", session_id: "sess-1" });
    f.out.push({ type: "system", subtype: "session_state_changed", state: "running" });
    f.out.push({ type: "stream_event", event: { type: "content_block_delta" } });
    f.out.push({ type: "assistant", message: { content: [{ type: "text", text: "yo" }] } });
    f.out.push({ type: "result", subtype: "success", is_error: false });
    await tick();
    expect(log.ids).toEqual(["sess-1"]);
    expect(log.deltas).toBe(1);
    expect(log.messages.map((m) => m.kind)).toEqual(["system/init", "assistant", "result/success"]);
    expect(log.ends).toEqual(["idle"]);
  });

  it("hands a thinking block's start to onDelta before any assistant row is written", async () => {
    const f = fakeQuery();
    const deltas: unknown[] = [];
    const { h, log } = hooks();
    h.onDelta = (d) => {
      if ((d as { type?: string }).type !== "squeak_phase") deltas.push(d);
    };
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.send("hi");
    const start = { type: "stream_event", event: { type: "content_block_start", content_block: { type: "thinking" } } };
    f.out.push(start);
    await tick();
    expect(deltas).toEqual([start]);
    expect(log.messages.map((m) => m.kind)).not.toContain("assistant");
  });

  it("an error result is an error turn", async () => {
    const f = fakeQuery();
    const { h, log } = hooks();
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.send("hi");
    f.out.push({ type: "result", subtype: "error_max_turns", is_error: true });
    await tick();
    expect(log.ends).toEqual(["error"]);
  });

  it("a refused turn reports its own words, not the subtype", async () => {
    const f = fakeQuery();
    const { h } = hooks();
    const details: Array<string | undefined> = [];
    const original = h.onTurnEnd.bind(h);
    h.onTurnEnd = (outcome, detail) => {
      details.push(detail);
      original(outcome, detail);
    };
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.send("hi");
    f.out.push({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" });
    await tick();
    expect(details).toEqual(["Not logged in · Please run /login"]);
  });

  it("allow returns the input (or the answers merged), deny returns the message; status follows the kind", async () => {
    const f = fakeQuery();
    const { h, log } = hooks((kind) =>
      kind === "question"
        ? { decision: "allow", answers: { q1: "A" } }
        : kind === "plan"
          ? { decision: "deny", message: "no thanks" }
          : { decision: "allow" },
    );
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.send("hi");
    const can = f.calls[0]!.canUseTool as (
      n: string,
      i: Record<string, unknown>,
      c: Record<string, unknown>,
    ) => Promise<unknown>;
    expect(await can("Bash", { command: "ls" }, { toolUseID: "t1" })).toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
    });
    expect(await can("AskUserQuestion", { questions: [] }, {})).toEqual({
      behavior: "allow",
      updatedInput: { questions: [], answers: { q1: "A" } },
    });
    expect(await can("ExitPlanMode", { plan: "p" }, {})).toEqual({ behavior: "deny", message: "no thanks" });
    expect(log.requests.map((x) => x.kind)).toEqual(["tool", "question", "plan"]);
    expect(log.requests[0]!.payload).toMatchObject({ toolName: "Bash", toolUseID: "t1" });
    expect(log.statuses).toContain("awaiting_approval");
    expect(log.statuses).toContain("awaiting_answer");
    expect(log.statuses).toContain("awaiting_plan");
  });

  it("a rule of the chat allows a tool before any request is made, but never a question or a plan", async () => {
    const f = fakeQuery();
    const { h, log } = hooks(() => ({ decision: "deny", message: "asked" }));
    const allowed: string[] = [];
    h.tryAutoAllow = (kind, payload) => {
      allowed.push(`${kind}:${(payload as { toolName: string }).toolName}`);
      return true;
    };
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.send("hi");
    const can = f.calls[0]!.canUseTool as (n: string, i: Record<string, unknown>, c: unknown) => Promise<unknown>;
    expect(await can("Bash", { command: "npm test" }, {})).toEqual({
      behavior: "allow",
      updatedInput: { command: "npm test" },
    });
    expect(await can("ExitPlanMode", {}, {})).toMatchObject({ behavior: "deny" });
    expect(await can("AskUserQuestion", {}, {})).toMatchObject({ behavior: "deny" });
    expect(allowed).toEqual(["tool:Bash"]);
    expect(log.requests.map((x) => x.kind)).toEqual(["plan", "question"]);
    expect(log.statuses).not.toContain("awaiting_approval");
  });

  it("a denial without a message still says something", async () => {
    const f = fakeQuery();
    const { h } = hooks(() => ({ decision: "deny" }));
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.send("hi");
    const can = f.calls[0]!.canUseTool as (n: string, i: unknown, c: unknown) => Promise<{ message: string }>;
    expect((await can("Bash", {}, {})).message).toMatch(/Squeak/);
  });

  it("interrupt asks the query to stop, shows stopping, and the resulting error result lands idle", async () => {
    const f = fakeQuery();
    const { h, log } = hooks();
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.interrupt(); // nothing running: a no-op
    expect(f.state.interrupts).toBe(0);
    await r.send("long");
    await r.interrupt();
    await tick();
    expect(f.state.interrupts).toBe(1);
    expect(log.statuses).toContain("stopping");
    expect(log.ends).toEqual(["idle"]);
    // the same process takes the next message, and a real failure afterwards is an error again
    await r.send("next");
    f.out.push({ type: "result", subtype: "error_during_execution", is_error: true });
    await tick();
    expect(log.ends).toEqual(["idle", "error"]);
  });

  it("Stop closes the process when a helper it started was never reported killed, and a reported one is left", async () => {
    const f = fakeQuery();
    const { h, log } = hooks();
    const r = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: h, queryFn: f.queryFn });
    await r.send("fan out");
    f.out.push({ type: "system", subtype: "task_started", task_id: "kept", task_type: "local_agent" });
    f.out.push({ type: "system", subtype: "task_started", task_id: "lost", task_type: "local_agent" });
    f.out.push({ type: "system", subtype: "task_notification", task_id: "kept", status: "stopped" });
    await tick();
    await r.interrupt();
    await tick();
    expect(log.ends).toEqual(["idle"]);
    expect((r as unknown as { query: unknown }).query).toBeNull();
  });

  it("resumes with the agent's session id and changes mode on the live query", async () => {
    const f = fakeQuery();
    const { h } = hooks();
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "m",
      permissionMode: "plan",
      resume: "old-id",
      hooks: h,
      queryFn: f.queryFn,
    });
    await r.setPermissionMode("acceptEdits"); // before start: remembered
    await r.send("hi");
    expect(f.calls[0]).toMatchObject({ resume: "old-id", permissionMode: "acceptEdits" });
    await r.setPermissionMode("default");
    expect(f.state.modes).toEqual(["default"]);
  });

  it("reports an unexpected end but not its own close", async () => {
    const a = fakeQuery();
    const x = hooks();
    const r1 = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: x.h, queryFn: a.queryFn });
    await r1.send("hi");
    a.out.end();
    await tick();
    expect(x.log.exits).toBe(1);

    const b = fakeQuery();
    const y = hooks();
    const r2 = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: y.h, queryFn: b.queryFn });
    await r2.send("hi");
    await r2.close();
    await tick();
    expect(b.state.closed).toBe(true);
    expect(y.log.exits).toBe(0);
  });

  it("setModel switches a live query; a changed effort restarts it quietly on the next turn", async () => {
    const f = fakeQuery();
    const { h, log } = hooks();
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "m",
      effort: "low",
      permissionMode: "default",
      hooks: h,
      queryFn: f.queryFn,
    });
    await r.setModel("sonnet-5", "low"); // before start: remembered
    await r.send("a");
    expect(f.calls[0]).toMatchObject({ effort: "low" });
    await r.setModel("opus-5", "low");
    expect(f.state.models).toHaveLength(1);
    f.out.push({ type: "result", subtype: "success" });
    await tick();
    await r.setModel("opus-5", "high");
    expect(f.state.closed).toBe(true);
    await tick();
    expect(log.exits).toBe(0);
    await r.send("b");
    expect(f.calls[1]).toMatchObject({ effort: "high" });
  });

  const started = async (opts: Partial<ConstructorParameters<typeof ClaudeRunner>[0]> = {}) => {
    const f = fakeQuery();
    const { h, log } = hooks();
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "m",
      permissionMode: "default",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
      ...opts,
    });
    await r.send("go");
    await tick();
    const uuid = (f.inputs[0] as { uuid: string }).uuid;
    return { f, r, log, uuid };
  };
  type CanUse = (n: string, i: Record<string, unknown>, c: object) => Promise<{ behavior: string }>;

  it("gives every message a uuid and ends the turn only on the result of a message it sent", async () => {
    const { f, log, uuid } = await started();
    expect(uuid).toEqual(expect.any(String));
    f.out.push({ type: "result", subtype: "success", user_message_uuid: "someone-elses" });
    await tick();
    expect(log.ends).toEqual([]);
    f.out.push({ type: "result", subtype: "success", user_message_uuid: uuid });
    await tick();
    expect(log.ends).toEqual(["idle"]);
  });

  it("ignores the result of a task-notification mini turn", async () => {
    const { f, log, uuid } = await started();
    f.out.push({ type: "result", subtype: "success", num_turns: 0, origin: { kind: "task-notification" } });
    f.out.push({ type: "result", subtype: "success", parent_tool_use_id: "toolu_1" });
    await tick();
    expect(log.ends).toEqual([]);
    f.out.push({ type: "result", subtype: "success", user_message_uuid: uuid });
    await tick();
    expect(log.ends).toEqual(["idle"]);
  });

  it("ends the turn at the result while background tasks run: the chat is ready, helpers do not hold it", async () => {
    const { f, log, uuid } = await started({ graceMs: 20 });
    f.out.push({ type: "system", subtype: "task_started", task_id: "a", task_type: "local_agent" });
    f.out.push({ type: "system", subtype: "task_started", task_id: "b", task_type: "local_bash" });
    f.out.push({ type: "result", subtype: "success", user_message_uuid: uuid });
    await tick();
    expect(log.ends).toEqual(["idle"]);
    expect(log.background.at(-1)).toBe(2);
    f.out.push({ type: "system", subtype: "task_notification", task_id: "a", status: "completed" });
    await tick();
    expect(log.background.at(-1)).toBe(1);
    // the notification's own short turn starts by itself and ends again with one helper left
    f.out.push({ type: "assistant", message: { content: [{ type: "text", text: "a reported" }] } });
    f.out.push({ type: "result", subtype: "success", origin: { kind: "task-notification" } });
    await tick();
    expect(log.ends).toEqual(["idle", "idle"]);
    expect(log.background.at(-1)).toBe(1);
    f.out.push({ type: "system", subtype: "task_updated", task_id: "b", patch: { status: "completed" } });
    await tick();
    expect(log.background.at(-1)).toBe(0);
    // the last one reported: a short hold for the CLI's own turn, then ready again
    expect(log.statuses.at(-1)).toBe("working");
    await wait(60);
    expect(log.ends).toEqual(["idle", "idle", "idle"]);
  });

  it("reads the chat's live mode in canUseTool: skip approvals applies at once, and back", async () => {
    const { f, r, log } = await started();
    const canUse = f.calls[0]!.canUseTool as CanUse;
    void canUse("Bash", { command: "ls" }, {});
    await tick();
    expect(log.requests).toHaveLength(1); // asked
    await r.setPermissionMode("bypassPermissions");
    expect(f.state.modes).toEqual(["bypassPermissions"]);
    expect(await canUse("Bash", { command: "ls" }, {})).toMatchObject({ behavior: "allow" });
    expect(log.requests).toHaveLength(1);
    // plans and questions still ask
    void canUse("ExitPlanMode", {}, {});
    await tick();
    expect(log.requests).toHaveLength(2);
    await r.setPermissionMode("default");
    void canUse("Bash", { command: "pwd" }, {});
    await tick();
    expect(log.requests).toHaveLength(3);
  });

  it("setPermissionMode never throws when the agent refuses; the live mode still applies", async () => {
    const { f, r } = await started();
    f.state.refuse = true;
    await expect(r.setPermissionMode("bypassPermissions")).resolves.toBeUndefined();
    const canUse = f.calls[0]!.canUseTool as CanUse;
    expect(await canUse("Bash", {}, {})).toMatchObject({ behavior: "allow" });
  });

  it("steers mid-turn through the same input, and a swallowed result settles by the watchdog", async () => {
    const { f, r, log, uuid } = await started({ settleMs: 30 });
    expect(await r.steer("also this")).toBe(true);
    await tick();
    expect(f.inputs).toHaveLength(2);
    const second = f.inputs[1] as { uuid: string; message: { content: string } };
    expect(second.message.content).toBe("also this");
    expect(second.uuid).not.toBe(uuid);
    // the first message's result comes while the steer's own is still due: held
    f.out.push({ type: "result", subtype: "success", user_message_uuid: uuid });
    await tick();
    expect(log.ends).toEqual([]);
    await new Promise((res) => setTimeout(res, 80));
    expect(log.ends).toEqual(["idle"]);
  });

  it("a steer's own result ends the turn at once and folds the earlier one in", async () => {
    const { f, r, log } = await started({ settleMs: 5000 });
    await r.steer("more");
    await tick();
    const steerUuid = (f.inputs[1] as { uuid: string }).uuid;
    f.out.push({ type: "result", subtype: "success", user_message_uuid: steerUuid });
    await tick();
    expect(log.ends).toEqual(["idle"]);
  });

  it("cannot steer when nothing runs or the process is not up", async () => {
    const { r, f, uuid } = await started();
    f.out.push({ type: "result", subtype: "success", user_message_uuid: uuid });
    await tick();
    expect(await r.steer("late")).toBe(false);
    const cold = new ClaudeRunner({ cwd: "/w", model: "m", permissionMode: "default", hooks: hooks().h });
    expect(await cold.steer("x")).toBe(false);
  });

  // Recorded from the real claude CLI (2.1.322): see fixtures/claude-real-stream.json
  const real = JSON.parse(readFileSync(new URL("./fixtures/claude-real-stream.json", import.meta.url), "utf8")) as {
    steerResult: Record<string, unknown>;
    abortResult: Record<string, unknown>;
    backgroundBash: Record<string, unknown>[];
  };
  const bind = <T>(o: T, map: Record<string, string>): T =>
    JSON.parse(JSON.stringify(o), (_k, v) => (typeof v === "string" && map[v] ? map[v] : v)) as T;

  it("real CLI: a steer folded into the running turn shares one result listing both uuids and ends the turn at once", async () => {
    const { f, r, log, uuid } = await started({ settleMs: 5000 });
    await r.steer("banana too");
    await tick();
    const steerUuid = (f.inputs[1] as { uuid: string }).uuid;
    // real shape: user_message_uuid is the FIRST message, user_message_uuids lists both
    expect(r.lastSteerUuid).toBe(steerUuid);
    f.out.push(bind(real.steerResult, { U1: uuid, U2: steerUuid }));
    await tick();
    expect(log.ends).toEqual(["idle"]);
    // the result names the steer's uuid: the host moves its card into the transcript
    expect(log.consumed).toEqual([[uuid, steerUuid]]);
  });

  it("names a pushed message consumed when the CLI echoes it with our uuid, never for a tool result", async () => {
    const { f, r, log } = await started({ settleMs: 5000 });
    await r.steer("again");
    await tick();
    const steerUuid = (f.inputs[1] as { uuid: string }).uuid;
    f.out.push({
      type: "user",
      uuid: steerUuid,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t" }] },
    });
    await tick();
    expect(log.consumed).toEqual([]);
    f.out.push({ type: "user", uuid: steerUuid, message: { role: "user", content: "again" } });
    await tick();
    expect(log.consumed).toEqual([[steerUuid]]);
  });

  it("names a steer consumed when the CLI says command_lifecycle started with its uuid (no echo, no result yet)", async () => {
    const { f, r, log } = await started({ settleMs: 5000 });
    const uuidOf0 = (f.inputs[0] as { uuid: string }).uuid;
    await r.steer("look at @⟦image-1.png⟧(.context%2Fattachments%2Fx%2Fimage-1.png)  ");
    await tick();
    const steerUuid = (f.inputs[1] as { uuid: string }).uuid;
    const life = (state: string, id: string) => ({
      type: "command_lifecycle",
      command_uuid: id,
      state,
      uuid: "l",
      session_id: "s",
    });
    f.out.push(life("queued", steerUuid));
    f.out.push(life("started", "someone-else"));
    await tick();
    expect(log.consumed).toEqual([]);
    f.out.push(life("started", steerUuid));
    await tick();
    expect(log.consumed).toEqual([[uuidOf0, steerUuid]]);
  });

  it("real CLI: background bash. Its result ends the turn (ready) while the shell runs; the shell's end gets a short hold, then idle", async () => {
    const { f, log, uuid } = await started({ graceMs: 20 });
    for (const m of real.backgroundBash) {
      f.out.push(bind(m, { U1: uuid }));
      await tick();
      if (m.type === "result") {
        // the turn ended; the shell is a helper, not a hold
        expect(log.ends).toEqual(["idle"]);
        expect(log.background.at(-1)).toBe(1);
      }
    }
    await wait(60);
    expect(log.ends).toEqual(["idle", "idle"]);
    expect(log.background.at(-1)).toBe(0);
  });

  /** A worker finishes; the CLI answers it with a turn of its own (live bug, chat 0988f487, 2026-11-11). */
  const finishWorker = async (opts: { graceMs: number }) => {
    const s = await started(opts);
    const { f, uuid } = s;
    f.out.push({ type: "system", subtype: "init", session_id: "agent-1" });
    f.out.push({ type: "system", subtype: "task_started", task_id: "w", task_type: "local_agent" });
    f.out.push({ type: "result", subtype: "success", user_message_uuid: uuid });
    await tick();
    f.out.push({ type: "system", subtype: "task_updated", task_id: "w", status: "completed" });
    f.out.push({ type: "system", subtype: "task_notification", task_id: "w", status: "completed" });
    f.out.push({ type: "system", subtype: "background_tasks_changed", tasks: [] });
    await tick();
    return s;
  };

  it("a turn the CLI starts by itself after a worker finishes is working, and ends on its own result", async () => {
    const { f, r, log } = await finishWorker({ graceMs: 30 });
    expect(log.ends).toEqual(["idle"]);
    expect(log.statuses.at(-1)).toBe("working");
    expect(r.activity().busy).toBe(true);
    f.out.push({ type: "system", subtype: "init", session_id: "agent-1" });
    f.out.push({
      type: "assistant",
      message: { id: "m1", role: "assistant", content: [{ type: "text", text: "The agent finished." }] },
    });
    f.out.push({
      type: "assistant",
      message: { id: "m2", role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
    });
    await tick();
    await wait(60); // past the grace: still working because the turn started
    expect(log.ends).toEqual(["idle"]);
    expect(log.statuses.at(-1)).toBe("working");
    f.out.push({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
    });
    f.out.push({ type: "result", subtype: "success", origin: { kind: "task-notification" } });
    await tick();
    expect(log.ends).toEqual(["idle", "idle"]);
  });

  it("holds working for the grace after the last worker, then goes idle if nothing starts", async () => {
    const { log, r } = await finishWorker({ graceMs: 30 });
    expect(log.ends).toEqual(["idle"]);
    expect(r.activity().busy).toBe(true);
    await wait(80);
    expect(log.ends).toEqual(["idle", "idle"]);
  });

  it("a self-started turn from true idle (no grace pending) also shows working and ends on its result", async () => {
    const { f, log, uuid } = await started({ graceMs: 5 });
    f.out.push({ type: "system", subtype: "init", session_id: "agent-1" });
    f.out.push({ type: "result", subtype: "success", user_message_uuid: uuid });
    await tick();
    expect(log.ends).toEqual(["idle"]);
    f.out.push({ type: "system", subtype: "init", session_id: "agent-1" });
    await tick();
    expect(log.statuses.at(-1)).toBe("working");
    f.out.push({ type: "result", subtype: "success", origin: { kind: "task-notification" } });
    await tick();
    expect(log.ends).toEqual(["idle", "idle"]);
  });

  it("activity(): busy while a turn runs or the agent streamed in the last 30 s, not for a quiet idle one", async () => {
    const { f, r, uuid } = await started();
    expect(r.activity().busy).toBe(true);
    f.out.push({ type: "result", subtype: "success", user_message_uuid: uuid });
    await tick();
    expect(r.activity().busy).toBe(true); // streamed just now
    const realNow = Date.now;
    Date.now = () => realNow() + 31_000;
    try {
      expect(r.activity().busy).toBe(false);
    } finally {
      Date.now = realNow;
    }
  });

  it("activity(): any event moves lastAt; toolOpen is true between a tool call and its result (01.10a)", async () => {
    const { f, r } = await started();
    expect(r.activity().toolOpen).toBe(false);
    f.out.push({
      type: "assistant",
      message: { id: "m1", content: [{ type: "tool_use", id: "toolu_a", name: "Bash", input: { command: "ls" } }] },
    });
    await tick();
    expect(r.activity().toolOpen).toBe(true);
    f.out.push({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "ok" }] },
    });
    await tick();
    expect(r.activity().toolOpen).toBe(false);
    expect(r.activity().lastAt).toBeGreaterThan(0);
  });

  it("real CLI: Stop ends idle, records the 'aborted by user' row, and the interrupted result is not an error", async () => {
    const { f, r, log, uuid } = await started();
    await r.interrupt();
    // the fake already answered; replay the recorded abort result as the CLI wrote it
    f.out.push(bind(real.abortResult, { U1: uuid }));
    await tick();
    expect(log.ends).toEqual(["idle"]);
    expect(log.messages.filter((m) => m.kind === "error")).toEqual([
      { kind: "error", payload: { type: "error", content: "aborted by user" } },
    ]);
  });

  it("an interrupt the CLI never answers closes the process after the timeout, ends idle, and the next send restarts it", async () => {
    const { f, r, log } = await started({ interruptMs: 30 });
    f.state.interrupts = 0;
    // a CLI that swallows the interrupt: nothing comes back
    const q = f.calls.length;
    (r as unknown as { query: ClaudeQuery }).query.interrupt = async () => new Promise(() => undefined);
    await r.interrupt();
    expect(f.state.closed).toBe(true);
    expect(log.ends).toEqual(["idle"]);
    expect(log.messages.filter((m) => m.kind === "error")).toHaveLength(1);
    expect(log.exits).toBe(0);
    await r.send("again");
    expect(f.calls.length).toBe(q + 1);
  });

  it("read-only tools never ask, in default mode; edits and shell still do", async () => {
    const { f, log } = await started();
    const canUse = f.calls[0]!.canUseTool as CanUse;
    for (const t of ["Read", "Glob", "Grep", "LS"])
      expect(await canUse(t, {}, {})).toMatchObject({ behavior: "allow" });
    expect(log.requests).toHaveLength(0);
    void canUse("Write", { file_path: "/w/a" }, {});
    void canUse("WebSearch", {}, {});
    await tick();
    expect(log.requests.map((q) => q.payload.toolName)).toEqual(["Write", "WebSearch"]);
  });

  it("warm() spawns the process without a message", async () => {
    const f = fakeQuery();
    const { h, log } = hooks();
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "m",
      permissionMode: "default",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
    });
    await r.warm();
    expect(f.calls).toHaveLength(1);
    expect(f.inputs).toHaveLength(0);
    expect(log.statuses).toEqual([]);
    await r.send("first");
    await tick();
    expect(f.calls).toHaveLength(1);
    expect(f.inputs).toHaveLength(1);
  });
});

describe("ClaudeRunner API wait", () => {
  function waitRunner(extra: Partial<ConstructorParameters<typeof ClaudeRunner>[0]> = {}) {
    const f = fakeQuery();
    const { h, log } = hooks();
    const phases: { phase: string; label?: string }[] = [];
    const ends: { outcome: string; detail?: string }[] = [];
    const hh: RunnerHooks = {
      ...h,
      onDelta: (p) => {
        const e = p as { type?: string; phase?: string; label?: string };
        if (e.type === "squeak_phase") phases.push({ phase: e.phase!, ...(e.label ? { label: e.label } : {}) });
      },
      onTurnEnd: (outcome, detail) => ends.push({ outcome, ...(detail ? { detail } : {}) }),
    };
    const r = new ClaudeRunner({
      cwd: "/w",
      model: "m",
      permissionMode: "bypassPermissions",
      hooks: hh,
      queryFn: f.queryFn,
      executable: "/bin/claude",
      ...extra,
    });
    return { f, r, phases, ends, log };
  }

  it("says waiting once the request is out, and clears at the first stream event (sent, then thinking)", async () => {
    const { f, r, phases } = waitRunner();
    await r.send("hello");
    await tick();
    expect(phases[0]).toEqual({ phase: "waiting", label: "Waiting for Claude" });
    f.out.push({ type: "stream_event", event: { type: "message_start" } });
    await tick();
    expect(phases.at(-1)).toEqual({ phase: "none" });
  });

  it("a tool result going back opens a new wait; the CLI's retries say retrying with the attempt", async () => {
    const { f, r, phases } = waitRunner();
    await r.send("go");
    await tick();
    f.out.push({ type: "stream_event", event: { type: "message_start" } });
    f.out.push({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
    });
    await tick();
    expect(phases.at(-1)?.phase).toBe("waiting");
    f.out.push({ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: 1000 });
    await tick();
    expect(phases.at(-1)).toEqual({ phase: "retrying", label: "Retrying Claude (2)" });
  });

  it("a subagent's stream does not end the main thread's wait", async () => {
    const { f, r, phases } = waitRunner();
    await r.send("go");
    await tick();
    f.out.push({ type: "stream_event", parent_tool_use_id: "toolu_1", event: { type: "message_start" } });
    await tick();
    expect(phases.at(-1)?.phase).toBe("waiting");
  });

  it("stall guard: no stream event for stallMs abandons the request and fails the turn", async () => {
    const { f, r, ends, phases } = waitRunner({ stallMs: 60, waitTickMs: 10 });
    await r.send("hello");
    await wait(200);
    expect(ends).toEqual([{ outcome: "error", detail: "No response from Claude" }]);
    expect(f.state.closed).toBe(true);
    expect(phases.at(-1)).toEqual({ phase: "none" });
  });

  it("stall guard stays quiet when the stream answers in time", async () => {
    const { f, r, ends } = waitRunner({ stallMs: 120, waitTickMs: 10 });
    await r.send("hello");
    await tick();
    f.out.push({ type: "stream_event", event: { type: "message_start" } });
    await wait(250);
    expect(ends).toEqual([]);
  });

  it("tells the CLI the compaction window, when the project sets one", async () => {
    const { f, r } = waitRunner({ autoCompactWindow: 200_000 });
    await r.send("hi");
    await tick();
    expect(f.calls[0]!.settings).toEqual({ autoCompactWindow: 200_000 });
  });
});

describe("a read-only root (Main of a git pond for a duck)", () => {
  type Can = (n: string, i: Record<string, unknown>, c: Record<string, unknown>) => Promise<{ behavior: string }>;
  const hookOf = (options: Record<string, unknown>) =>
    (
      options.hooks as {
        PreToolUse: {
          hooks: ((input: unknown) => Promise<{ hookSpecificOutput?: Record<string, unknown>; continue?: boolean }>)[];
        }[];
      }
    ).PreToolUse[0]!.hooks[0]!;

  it("readOnlyDenial refuses edit tools inside the root only", () => {
    expect(readOnlyDenial(null, "/repo", "Edit", { file_path: "/repo/a.ts" })).toBeNull();
    expect(readOnlyDenial("/repo", "/repo", "Edit", { file_path: "/repo/a.ts" })).toBe(READ_ONLY_ROOT_REASON);
    expect(readOnlyDenial("/repo", "/repo", "Write", { file_path: "src/new.ts" })).toBe(READ_ONLY_ROOT_REASON);
    expect(readOnlyDenial("/repo", "/repo", "NotebookEdit", { notebook_path: "/repo/n.ipynb" })).toBe(
      READ_ONLY_ROOT_REASON,
    );
    expect(readOnlyDenial("/repo", "/repo", "MultiEdit", {})).toBe(READ_ONLY_ROOT_REASON);
    expect(readOnlyDenial("/repo", "/repo", "Write", { file_path: "/repo/../elsewhere/a" })).toBeNull();
    expect(readOnlyDenial("/repo", "/repo", "Write", { file_path: "/repo-other/a" })).toBeNull();
    expect(readOnlyDenial("/repo", "/repo", "Read", { file_path: "/repo/a.ts" })).toBeNull();
    expect(readOnlyDenial("/repo", "/repo", "Bash", { command: "ls" })).toBeNull();
  });

  it("the chosen mode alone decides asking: Main edits are refused (never asked) in every mode, Bash and Stream edits follow the mode", async () => {
    // [mode, Bash in Main asks, Edit in a joined Stream asks]
    const table: [string, boolean, boolean][] = [
      ["bypassPermissions", false, false],
      ["acceptEdits", true, false],
      ["default", true, true],
      ["plan", true, true],
    ];
    for (const [mode, bashAsks, streamEditAsks] of table) {
      const f = fakeQuery();
      const asked: string[] = [];
      const { h } = hooks((kind, payload) => {
        asked.push((payload as { toolName: string }).toolName);
        return { decision: "allow" };
      });
      const r = new ClaudeRunner({
        cwd: "/repo",
        model: "m",
        permissionMode: mode,
        hooks: h,
        queryFn: f.queryFn,
        executable: "/bin/claude",
        readOnlyRoot: "/repo",
        streamDirs: () => ["/ws/feat-a"],
      });
      await r.send("go");
      await tick();
      const options = f.calls[0]!;
      expect(options.permissionMode).toBe(mode);
      const hook = hookOf(options);
      expect(
        (await hook({ tool_name: "Write", tool_input: { file_path: "/repo/x.ts" } })).hookSpecificOutput,
      ).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: READ_ONLY_ROOT_REASON });
      expect(
        (await hook({ tool_name: "Write", tool_input: { file_path: "/ws/feat-a/x.ts" } })).hookSpecificOutput,
      ).toBeUndefined();
      expect((await hook({ tool_name: "Bash", tool_input: { command: "ls" } })).hookSpecificOutput).toBeUndefined();
      const can = options.canUseTool as Can &
        ((
          n: string,
          i: Record<string, unknown>,
          c: Record<string, unknown>,
        ) => Promise<{ behavior: string; message?: string }>);
      // Edit in Main: refused with the message, never asked
      const refused = (await can("Edit", { file_path: "/repo/a.ts" }, {})) as { behavior: string; message?: string };
      expect(refused).toMatchObject({ behavior: "deny", message: READ_ONLY_ROOT_REASON });
      expect(asked).toEqual([]);
      // Bash in Main (the live report: Skip approvals asked for a read-only sed)
      expect((await can("Bash", { command: "sed -n 1,5p a.swift" }, {})).behavior).toBe("allow");
      expect(asked).toEqual(bashAsks ? ["Bash"] : []);
      asked.length = 0;
      // Edit in a joined Stream
      expect((await can("Edit", { file_path: "/ws/feat-a/a.ts" }, {})).behavior).toBe("allow");
      expect(asked).toEqual(streamEditAsks ? ["Edit"] : []);
      // a live mode change reaches the CLI as chosen
      await r.setPermissionMode("bypassPermissions");
      expect(f.state.modes.at(-1)).toBe("bypassPermissions");
    }
  });

  it("joined Stream folders go in as additionalDirectories, and a join or leave restarts the idle process before the next turn", async () => {
    const f = fakeQuery();
    const { h } = hooks();
    let streams: string[] = [];
    const r = new ClaudeRunner({
      cwd: "/repo",
      model: "m",
      permissionMode: "default",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
      readOnlyRoot: "/repo",
      streamDirs: () => streams,
    });
    await r.send("one");
    await tick();
    expect(f.calls[0]!.additionalDirectories).toBeUndefined();
    // joins a Stream mid-turn: the running process is left alone
    streams = ["/ws/feat-a"];
    f.out.push({ type: "result", subtype: "success", is_error: false });
    await tick();
    expect(f.calls).toHaveLength(1);
    // the next turn starts a process that knows the folder
    await r.send("two");
    await tick();
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1]!.additionalDirectories).toEqual(["/ws/feat-a"]);
    f.out.push({ type: "result", subtype: "success", is_error: false });
    await tick();
    // nothing changed: the same process carries on
    await r.send("three");
    await tick();
    expect(f.calls).toHaveLength(2);
    f.out.push({ type: "result", subtype: "success", is_error: false });
    await tick();
    // leaves it: gone again from the next turn
    streams = [];
    await r.send("four");
    await tick();
    expect(f.calls).toHaveLength(3);
    expect(f.calls[2]!.additionalDirectories).toBeUndefined();
    // Main is still refused
    expect(
      (await hookOf(f.calls[2]!)({ tool_name: "Write", tool_input: { file_path: "/repo/x.ts" } })).hookSpecificOutput,
    ).toMatchObject({ permissionDecision: "deny" });
  });

  it("no read-only root: bypass stays bypass, edits are allowed and the hook only waits (flag off behaves as before)", async () => {
    const f = fakeQuery();
    const { h } = hooks();
    const r = new ClaudeRunner({
      cwd: "/repo",
      model: "m",
      permissionMode: "bypassPermissions",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
    });
    await r.send("go");
    await tick();
    expect(f.calls[0]!.permissionMode).toBe("bypassPermissions");
    expect(await hookOf(f.calls[0]!)({ tool_name: "Write", tool_input: { file_path: "/repo/x.ts" } })).toEqual({
      continue: true,
    });
    const can = f.calls[0]!.canUseTool as Can;
    expect((await can("Write", { file_path: "/repo/x.ts" }, {})).behavior).toBe("allow");
    expect((await can("Bash", { command: "ls" }, {})).behavior).toBe("allow");
    await r.setPermissionMode("acceptEdits");
    expect(f.state.modes.at(-1)).toBe("acceptEdits");
  });
});

describe("per-file guard (folder Pond locks)", () => {
  it("asks guardEdit before an edit tool in the hook and in canUseTool, even when approvals are skipped", async () => {
    const f = fakeQuery();
    const { h } = hooks();
    const seen: string[][] = [];
    h.guardEdit = (files) => {
      seen.push(files);
      return files[0] === "locked.md" ? "locked.md is locked: Sage is editing it" : null;
    };
    const r = new ClaudeRunner({
      cwd: "/dir",
      model: "m",
      permissionMode: "bypassPermissions",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
    });
    await r.send("go");
    await tick();
    const options = f.calls[0]!;
    const hook = (
      options.hooks as {
        PreToolUse: { hooks: ((i: unknown) => Promise<{ hookSpecificOutput?: Record<string, unknown> }>)[] }[];
      }
    ).PreToolUse[0]!.hooks[0]!;
    expect(
      (await hook({ tool_name: "Write", tool_input: { file_path: "locked.md" } })).hookSpecificOutput,
    ).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("Sage"),
    });
    expect(
      (await hook({ tool_name: "Write", tool_input: { file_path: "free.md" } })).hookSpecificOutput,
    ).toBeUndefined();
    expect((await hook({ tool_name: "Bash", tool_input: { command: "ls" } })).hookSpecificOutput).toBeUndefined();
    const can = options.canUseTool as (
      n: string,
      i: Record<string, unknown>,
      c: Record<string, unknown>,
    ) => Promise<{ behavior: string }>;
    expect(await can("Edit", { file_path: "locked.md" }, {})).toMatchObject({ behavior: "deny" });
    expect((await can("Edit", { file_path: "free.md" }, {})).behavior).toBe("allow");
  });
});

describe("a role's tool kinds (22.8)", () => {
  async function started(role: { name: string; tools: string[] } | null, mode = "bypassPermissions") {
    const f = fakeQuery();
    const { h } = hooks();
    h.guardTool = (name) => (role ? toolDenial(role.name, role.tools, name) : null);
    const r = new ClaudeRunner({
      cwd: "/dir",
      model: "m",
      permissionMode: mode as "bypassPermissions",
      hooks: h,
      queryFn: f.queryFn,
      executable: "/bin/claude",
    });
    await r.send("go");
    await tick();
    const options = f.calls[0]!;
    const hook = (
      options.hooks as {
        PreToolUse: { hooks: ((i: unknown) => Promise<{ hookSpecificOutput?: Record<string, unknown> }>)[] }[];
      }
    ).PreToolUse[0]!.hooks[0]!;
    const can = options.canUseTool as (
      n: string,
      i: Record<string, unknown>,
      c: Record<string, unknown>,
    ) => Promise<{ behavior: string; message?: string }>;
    return { hook, can };
  }
  const SENTENCE = "This Duck is a Reviewer: it may read and use Squeak's tools, not edit files.";

  it("refuses Edit and Bash with a plain sentence, in the hook and in canUseTool, even when approvals are skipped", async () => {
    const { hook, can } = await started({ name: "Reviewer", tools: ["read", "squeak"] });
    expect((await hook({ tool_name: "Edit", tool_input: { file_path: "a.ts" } })).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: SENTENCE,
    });
    expect((await hook({ tool_name: "Bash", tool_input: { command: "ls" } })).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: "This Duck is a Reviewer: it may read and use Squeak's tools, not run commands.",
    });
    expect(await can("Edit", { file_path: "a.ts" }, {})).toEqual({ behavior: "deny", message: SENTENCE });
    expect((await can("Bash", { command: "ls" }, {})).behavior).toBe("deny");
  });

  it("allows Read, Glob, Grep and Squeak's tools", async () => {
    const { hook, can } = await started({ name: "Reviewer", tools: ["read", "squeak"] });
    for (const tool of ["Read", "Glob", "Grep", "mcp__squeak__page_person"]) {
      expect((await hook({ tool_name: tool, tool_input: {} })).hookSpecificOutput).toBeUndefined();
    }
    expect((await can("Read", { file_path: "a.ts" }, {})).behavior).toBe("allow");
    expect((await can("mcp__squeak__page_person", {}, {})).behavior).toBe("allow");
  });

  it("keeps Squeak's own read-only tools even when the role has no squeak kind", async () => {
    const { can } = await started({ name: "Reviewer", tools: ["read"] });
    expect((await can("mcp__squeak__list_chats", {}, {})).behavior).toBe("allow");
    expect((await can("mcp__squeak__page_person", {}, {})).behavior).toBe("deny");
  });

  it("a chat with no role refuses nothing", async () => {
    const { hook, can } = await started(null);
    expect((await hook({ tool_name: "Edit", tool_input: { file_path: "a.ts" } })).hookSpecificOutput).toBeUndefined();
    expect((await hook({ tool_name: "Bash", tool_input: { command: "ls" } })).hookSpecificOutput).toBeUndefined();
    expect((await can("Bash", { command: "ls" }, {})).behavior).toBe("allow");
  });
});

describe("a Duckling never exceeds its Duck (21.13)", () => {
  async function started(mode: "default" | "bypassPermissions") {
    const f = fakeQuery();
    const { h, log } = hooks(() => ({ decision: "allow", answers: { q1: "A" } }));
    const r = new ClaudeRunner({ cwd: "/dir", model: "m", permissionMode: mode, hooks: h, queryFn: f.queryFn });
    await r.send("go");
    await tick();
    const options = f.calls[0]!;
    type Can = (n: string, i: Record<string, unknown>, c: Record<string, unknown>) => Promise<Record<string, unknown>>;
    type Hook = (i: unknown) => Promise<{ hookSpecificOutput?: Record<string, unknown> }>;
    const hook = (options.hooks as { PreToolUse: { hooks: Hook[] }[] }).PreToolUse[0]!.hooks[0]!;
    return { can: options.canUseTool as Can, hook, log };
  }

  it("denies a subagent's question, chat start, hand-off and own subagents, and no request reaches people", async () => {
    const { can, log } = await started("default");
    const sub = { agentID: "sub1" };
    for (const tool of ["AskUserQuestion", "mcp__squeak__start_chat", "mcp__squeak__hand_off", "Agent", "Task"]) {
      expect(await can(tool, { questions: [] }, sub), tool).toMatchObject({ behavior: "deny" });
    }
    expect(String((await can("AskUserQuestion", {}, sub)).message)).toMatch(/ask your Duck/i);
    expect(log.requests).toEqual([]);
  });

  it("leaves the Duck itself and a subagent's ordinary tools alone", async () => {
    const { can } = await started("default");
    expect((await can("mcp__squeak__start_chat", {}, {})).behavior).toBe("allow");
    expect((await can("mcp__squeak__hand_off", {}, {})).behavior).toBe("allow");
    expect((await can("AskUserQuestion", {}, {})).behavior).toBe("allow");
    expect((await can("Read", {}, { agentID: "sub1" })).behavior).toBe("allow");
    expect((await can("mcp__squeak__post_to_room", {}, { agentID: "sub1" })).behavior).toBe("allow");
  });

  it("the PreToolUse hook says the same in every mode, so Skip approvals does not open it", async () => {
    const { hook } = await started("bypassPermissions");
    for (const tool of ["AskUserQuestion", "mcp__squeak__start_chat", "mcp__squeak__hand_off", "Agent"]) {
      const out = (await hook({ tool_name: tool, tool_input: {}, agent_id: "sub1" })).hookSpecificOutput;
      expect(out, tool).toMatchObject({ permissionDecision: "deny" });
    }
    expect((await hook({ tool_name: "AskUserQuestion", tool_input: {} })).hookSpecificOutput).toBeUndefined();
    expect((await hook({ tool_name: "Read", tool_input: {}, agent_id: "sub1" })).hookSpecificOutput).toBeUndefined();
  });
});
