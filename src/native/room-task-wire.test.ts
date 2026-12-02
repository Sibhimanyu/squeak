// 05.8 characterisation: what the `task` -> `task` code rename must never change. A Task's stored and feed JSON keys
// carry no `task` key, the model's check reply is still `{"task": boolean}`, the agent tools keep their names and the
// `jobId` input, and the flag keeps its `roomJobs` / SQUEAK_ROOM_JOBS name.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { handleMcpMessage, type AgentTools } from "./agent-tools.js";
import { Room } from "./room.js";
import { parseTaskCheck, RoomTasks } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { FLAGS } from "../squeak/flags.js";

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-wire-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam" });
  const tasks = new RoomTasks({
    store,
    room,
    send: async () => {},
    newThread: async () => {
      throw new Error("not used");
    },
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"job":false,"text":""}',
  });
  return { store, project, room, tasks };
}

describe("room task wire shapes (05.8)", () => {
  it("a stored Task and its feed item have no `job` key", () => {
    const r = rig();
    const post = r.room.personPost(r.project.id, "fix the layout builder spacing");
    const made = r.tasks.fromMessage(r.project.id, post.id);
    const stored = JSON.parse(r.store.roomTaskRowByMessage(post.id)!.data) as Record<string, unknown>;
    expect(stored).not.toHaveProperty("job");
    expect(stored).toMatchObject({ id: made.id, messageId: post.id, state: "waiting" });
    expect(Object.keys(stored)).toEqual(expect.arrayContaining(["id", "messageId", "text", "title", "state"]));
    expect(Object.keys(r.tasks.item(made))).not.toContain("job");
  });

  it("the model's check reply is still keyed `job`, mapped to the Task answer", () => {
    expect(parseTaskCheck('{"job":true,"text":"Fix the bar"}')).toMatchObject({ text: "Fix the bar" });
    expect(parseTaskCheck('{"job":"yes"}')).toBeNull();
  });

  it("the agent tools keep open_jobs / claim_job and the jobId input", async () => {
    const res = (await handleMcpMessage({} as AgentTools, "s", { jsonrpc: "2.0", id: 1, method: "tools/list" })) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> };
    };
    const byName = new Map(res.result.tools.map((t) => [t.name, t]));
    expect(byName.has("open_jobs")).toBe(true);
    expect(Object.keys(byName.get("claim_job")!.inputSchema.properties)).toEqual(["jobId", "eta"]);
  });

  it("the flag keeps its roomJobs / SQUEAK_ROOM_JOBS name", () => {
    const flag = (FLAGS as ReadonlyArray<{ name: string; env: string }>).find((f) => f.name === "roomJobs");
    expect(flag?.env).toBe("SQUEAK_ROOM_JOBS");
  });
});
