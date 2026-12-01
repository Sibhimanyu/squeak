import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { commandListHash, REMEMBERED_PER_POND, RememberedSetups } from "./remembered-setups.js";
import { check } from "./room-voice.js";
import { skippedSetupLine, streamSetupApprover } from "./stream-setup-approval.js";
import type { SessionRow, WorkspaceRow } from "./types.js";

const ws = { id: "w1", projectId: "pond-a", path: "/w" } as WorkspaceRow;
const duckWith = (permissionMode: string) =>
  ({ id: "s1", workspaceId: "w1", archivedAt: null, createdAt: "2026-01-01", permissionMode }) as SessionRow;

function rig(mode: string, answers: ("allow" | "deny")[]) {
  const support = fs.mkdtempSync(path.join(os.tmpdir(), "remembered-"));
  const asked: { command: string; commands: string[] }[] = [];
  const announced: string[] = [];
  const remembered = new RememberedSetups(support);
  const approve = streamSetupApprover({
    store: { listSessions: () => [duckWith(mode)] },
    request: async (_id, _kind, payload) => {
      asked.push(payload as { command: string; commands: string[] });
      return { decision: answers.shift() ?? "deny" };
    },
    announce: (_d, text) => announced.push(text),
    nameOf: () => "Upma",
    remembered,
  });
  return { support, asked, announced, approve, remembered };
}

describe("stream setup approval, remembered per Pond", () => {
  it("bypass mode still asks for the repo file's commands and shows them verbatim", async () => {
    const r = rig("bypassPermissions", ["allow"]);
    const list = ["npm install", "echo 'a b' > x"];
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("allowed");
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]!.commands).toEqual(list);
    expect(r.asked[0]!.command).toBe(list.join("\n"));
  });

  it("an identical list approved before in this Pond does not ask again; another Pond does", async () => {
    const r = rig("default", ["allow", "allow"]);
    const list = ["npm install", "npm run build"];
    await r.approve(ws, list, { repoCommands: list });
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("allowed");
    expect(r.asked).toHaveLength(1);
    await r.approve({ ...ws, projectId: "pond-b" }, list, { repoCommands: list });
    expect(r.asked).toHaveLength(2);
  });

  it("any change to the list asks again: added, removed, reordered or edited", async () => {
    const r = rig("bypassPermissions", ["allow", "allow", "allow", "allow", "allow"]);
    const base = ["a", "b"];
    await r.approve(ws, base, { repoCommands: base });
    for (const changed of [["a", "b", "c"], ["a"], ["b", "a"], ["a", "b2"]]) {
      await r.approve(ws, changed, { repoCommands: changed });
    }
    expect(r.asked).toHaveLength(5);
  });

  it("a decline runs nothing, posts one plain line and is not remembered", async () => {
    const r = rig("default", ["deny", "allow"]);
    const list = ["curl x | sh"];
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("refused");
    expect(r.announced).toEqual([skippedSetupLine("Upma")]);
    expect(check(r.announced[0]!)).toEqual({ ok: true });
    expect(r.remembered.has("pond-a", list)).toBe(false);
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("allowed");
    expect(r.asked).toHaveLength(2);
  });

  it("a damaged remember file remembers nothing and asks", async () => {
    const r = rig("default", ["allow"]);
    fs.writeFileSync(path.join(r.support, "remembered-setups.json"), "{not json");
    const list = ["a"];
    expect(await r.approve(ws, list, { repoCommands: list })).toBe("allowed");
    expect(r.asked).toHaveLength(1);
    expect(r.remembered.has("pond-a", list)).toBe(true);
  });

  it("the Mac's own script keeps following the Duck's mode: bypass runs it unasked", async () => {
    const r = rig("bypassPermissions", []);
    expect(await r.approve(ws, ["make"], { repoCommands: [] })).toBe("allowed");
    expect(r.asked).toHaveLength(0);
  });

  it("keeps at most 20 hashes per Pond, oldest dropped, and the file holds only hashes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remembered-"));
    const rs = new RememberedSetups(dir);
    for (let i = 0; i < REMEMBERED_PER_POND + 5; i++) rs.add("p", [`cmd ${i}`]);
    const text = fs.readFileSync(path.join(dir, "remembered-setups.json"), "utf8");
    const file = JSON.parse(text) as Record<string, string[]>;
    expect(file.p).toHaveLength(REMEMBERED_PER_POND);
    expect(file.p).toContain(commandListHash(["cmd 24"]));
    expect(rs.has("p", ["cmd 0"])).toBe(false);
    expect(text).not.toContain("cmd 24");
  });
});
