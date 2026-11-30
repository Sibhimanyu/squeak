import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { listRoles, loadRoles, parseRole, resolveModel, roleStart, TOOL_KINDS, toolDenial } from "./duck-roles.js";
import { SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

const file = (name: string, extra = "", body = "Be careful.") =>
  `---\nname: ${name}\ndescription: Does ${name}\nmodel: sonnet-5-5-1m\neffort: high\ntools: read, shell\n${extra}---\n${body}\n`;

function folders() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duck-roles-"));
  const pond = path.join(dir, "pond");
  const support = path.join(dir, "support");
  fs.mkdirSync(path.join(pond, ".squeak", "roles"), { recursive: true });
  fs.mkdirSync(path.join(support, "roles"), { recursive: true });
  return {
    dir,
    pond,
    support,
    pondFile: (n: string, t: string) => fs.writeFileSync(path.join(pond, ".squeak", "roles", n), t),
    myFile: (n: string, t: string) => fs.writeFileSync(path.join(support, "roles", n), t),
  };
}

describe("parseRole", () => {
  it("parses a valid file", () => {
    expect(parseRole(file("Reviewer"), "pond")).toEqual({
      name: "Reviewer",
      description: "Does Reviewer",
      model: "sonnet-5-5-1m",
      effort: "high",
      tools: ["read", "shell"],
      instructions: "Be careful.",
      source: "pond",
    });
  });

  it("a file without tools allows every kind; quotes are stripped", () => {
    const r = parseRole('---\nname: "Tester"\n---\n', "personal");
    expect(r).toMatchObject({ name: "Tester", tools: [...TOOL_KINDS], model: null, effort: null, instructions: "" });
  });

  it.each([
    ["a bad kind", file("X", "").replace("read, shell", "read, teleport"), "teleport"],
    ["a missing name", "---\ndescription: none\n---\nbody", "no name"],
    ["a bad effort", file("X").replace("effort: high", "effort: max"), "effort"],
    ["an unknown key", file("X", "colour: red\n"), "colour"],
    ["no front matter", "just text", "front matter"],
    ["an unclosed block", "---\nname: X\n", "closing"],
    ["empty tools", file("X").replace("read, shell", ""), "empty"],
  ])("reports %s, never throws", (_label, text, word) => {
    const r = parseRole(text, "pond");
    expect(typeof r).toBe("string");
    expect(r as string).toContain(word);
  });
});

describe("loadRoles", () => {
  it("reports invalid files with a reason and keeps the good ones", () => {
    const f = folders();
    f.pondFile("good.md", file("Good"));
    f.pondFile("bad-kind.md", file("Bad").replace("read, shell", "fly"));
    f.pondFile("noname.md", "---\ndescription: x\n---\n");
    f.pondFile("notes.txt", "ignored");
    const got = loadRoles({ pondRoot: f.pond, supportDir: f.support });
    expect(got.roles.map((r) => r.name)).toEqual(["Good"]);
    expect(got.invalid.map((i) => i.file).sort()).toEqual([".squeak/roles/bad-kind.md", ".squeak/roles/noname.md"]);
    expect(got.invalid.every((i) => i.reason.length > 0)).toBe(true);
  });

  it("a Pond role overrides a personal one of the same name, ignoring case", () => {
    const f = folders();
    f.pondFile("r.md", file("Reviewer", "", "pond body"));
    f.myFile("mine.md", file("reviewer", "", "personal body"));
    const got = loadRoles({ pondRoot: f.pond, supportDir: f.support }).roles;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ source: "pond", instructions: "pond body" });
  });

  it("lists Pond roles first, then personal ones, without instructions", () => {
    const f = folders();
    f.pondFile("z.md", file("Zed"));
    f.pondFile("a.md", file("Alpha"));
    f.myFile("b.md", file("Builder"));
    const list = listRoles({ pondRoot: f.pond, supportDir: f.support });
    expect(list.roles.map((r) => [r.name, r.source])).toEqual([
      ["Alpha", "pond"],
      ["Zed", "pond"],
      ["Builder", "personal"],
    ]);
    expect(list.roles[0]).not.toHaveProperty("instructions");
  });

  it("missing folders are no roles, not an error", () => {
    expect(loadRoles({ pondRoot: "/nope/x", supportDir: "/nope/y" })).toEqual({ roles: [], invalid: [] });
    expect(loadRoles({ pondRoot: null })).toEqual({ roles: [], invalid: [] });
  });
});

describe("resolveModel and roleStart", () => {
  const fallback = { agent: "claude", model: "opus-5-5-1m" } as const;
  it("knows ids and family aliases, and falls back for anything else", () => {
    expect(resolveModel("Sonnet-5-5-1m", fallback)).toMatchObject({ model: "sonnet-5-5-1m", known: true });
    expect(resolveModel("sonnet", fallback)).toMatchObject({ model: "sonnet-5-5-1m", known: true });
    expect(resolveModel("gpt-6.1-sol", fallback)).toMatchObject({ agent: "codex", known: true });
    expect(resolveModel("moon-9", fallback)).toMatchObject({ ...fallback, known: false });
    expect(resolveModel(null, fallback)).toMatchObject({ ...fallback, known: false });
  });

  it("drops an effort the model does not take", () => {
    const role = parseRole(file("R").replace("sonnet-5-5-1m", "haiku-4-5"), "pond") as Exclude<
      ReturnType<typeof parseRole>,
      string
    >;
    expect(roleStart(role, fallback)).not.toHaveProperty("effort");
  });
});

describe("GET /native/projects/<id>/roles", () => {
  it("lists the Pond's roles then personal ones with the skipped files, behind the token", async () => {
    const f = folders();
    f.pondFile("r.md", file("Reviewer"));
    f.pondFile("bad.md", "nope");
    f.myFile("d.md", file("Designer"));
    const store = new NativeStore(":memory:");
    const host = new SessionHost({ store });
    const workspaces = new WorkspaceManager({ store, workspacesRoot: path.join(f.dir, "ws") });
    const project = workspaces.addProject(f.pond);
    const tokenPath = path.join(f.dir, "token");
    const server = new NativeServer({
      host,
      store,
      workspaces,
      tokenPath,
      port: 0,
      routines: false,
      supportDir: f.support,
    });
    const port = await server.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const get = (url: string, withToken = true): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const r = http.request(
          { host: "127.0.0.1", port, path: url, method: "GET", headers: withToken ? { "x-squeak-token": token } : {} },
          (res) => {
            let b = "";
            res.on("data", (c: Buffer) => (b += c.toString()));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
          },
        );
        r.on("error", reject);
        r.end();
      });
    try {
      const ok = await get(`/native/projects/${project.id}/roles`);
      expect(ok.status).toBe(200);
      const body = JSON.parse(ok.body);
      expect(body.roles.map((r: { name: string; source: string }) => [r.name, r.source])).toEqual([
        ["Reviewer", "pond"],
        ["Designer", "personal"],
      ]);
      expect(body.invalid).toEqual([{ file: ".squeak/roles/bad.md", reason: expect.any(String) }]);
      expect((await get(`/native/projects/${project.id}/roles`, false)).status).toBeGreaterThanOrEqual(401);
      expect((await get("/native/projects/nope/roles")).status).toBe(404);
    } finally {
      await server.stop();
      await host.stop();
    }
  });
});

describe("toolDenial (22.8)", () => {
  it("allows only the role's kinds and says what it may do", () => {
    expect(toolDenial("Reviewer", ["read", "squeak"], "Read")).toBeNull();
    expect(toolDenial("Reviewer", ["read", "squeak"], "mcp__squeak__page_person")).toBeNull();
    expect(toolDenial("Reviewer", ["read", "squeak"], "Write")).toBe(
      "This Duck is a Reviewer: it may read and use Squeak's tools, not edit files.",
    );
    expect(toolDenial("Tester", ["read", "shell", "web"], "Edit")).toBe(
      "This Duck is a Tester: it may read, run commands and use the web, not edit files.",
    );
    expect(toolDenial("Tester", ["read"], "WebFetch")).toContain("not use the web");
    expect(toolDenial("Tester", ["edit"], "NotebookEdit")).toBeNull();
    expect(toolDenial("Tester", ["shell"], "Bash")).toBeNull();
  });

  it("keeps Squeak's read-only tools and the agent's bookkeeping, and refuses other servers' tools", () => {
    expect(toolDenial("Reviewer", ["read"], "mcp__squeak__list_chats")).toBeNull();
    expect(toolDenial("Reviewer", ["read"], "mcp__squeak__page_person")).toContain("not use Squeak's tools");
    expect(toolDenial("Reviewer", ["read"], "TodoWrite")).toBeNull();
    expect(toolDenial("Reviewer", ["read"], "mcp__github__create_issue")).toBe(
      "This Duck is a Reviewer: it may read, not use mcp__github__create_issue.",
    );
  });
});
