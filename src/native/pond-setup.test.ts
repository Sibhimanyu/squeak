import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { newestClaude } from "./chat-starter.js";
import { parsePondSetup, PondSetupError, pondSetupOf, rememberPondSetup } from "./pond-setup.js";
import { composeForTest } from "../test-support/compose.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
});

async function rig() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-setup-")));
  const folder = path.join(dir, "notes");
  fs.mkdirSync(folder);
  const tokenPath = path.join(dir, "hook-token");
  const { store, host, workspaces, server, starter } = composeForTest({
    dir,
    tokenPath,
    routines: false,
    workspaces: { workspacesRoot: path.join(dir, "ws") },
  });
  const port = await server.start();
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  stops.push(async () => {
    await server.stop();
    await host.stop();
  });
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "x-squeak-token": token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  return { store, starter, call, pond: workspaces.addProject(folder) };
}

const balanced = {
  preset: "balanced",
  agent: "claude",
  modelId: "opus-5-5",
  level: "medium",
  code: "sonnet",
  run: "haiku",
  planFirst: false,
};

describe("the Pond remembers its model setup", () => {
  it("is null until one is chosen, and a new Duck then defaults to the newest Claude", async () => {
    const h = await rig();
    expect((await h.call("GET", `/native/projects/${h.pond.id}/model-setup`)).json).toEqual({ setup: null });
    expect(h.starter.defaultsFor(h.pond.id)).toEqual(newestClaude());
  });

  it("writes and reads the setup per Pond, and the default for a new Duck is that setup", async () => {
    const h = await rig();
    const put = await h.call("PUT", `/native/projects/${h.pond.id}/model-setup`, { setup: balanced });
    expect(put.status).toBe(200);
    expect((await h.call("GET", `/native/projects/${h.pond.id}/model-setup`)).json).toEqual({ setup: balanced });
    expect(h.starter.defaultsFor(h.pond.id)).toEqual({ agent: "claude", model: "opus-5-5", setup: balanced });
    // Another Pond (or no Pond) is untouched.
    expect(h.starter.defaultsFor(null)).toEqual(newestClaude());
  });

  it("survives a settings save and can be forgotten", async () => {
    const h = await rig();
    await h.call("PUT", `/native/projects/${h.pond.id}/model-setup`, { setup: balanced });
    h.store.saveProjectSettings({ ...h.store.getProjectSettings(h.pond.id), branchPrefix: "x/" });
    expect(pondSetupOf(h.store, h.pond.id)).toEqual(balanced);
    expect((await h.call("PUT", `/native/projects/${h.pond.id}/model-setup`, { setup: null })).json).toEqual({
      setup: null,
    });
    expect(pondSetupOf(h.store, h.pond.id)).toBeNull();
  });

  it("refuses a bad setup and an unknown Pond", async () => {
    const h = await rig();
    expect(
      (await h.call("PUT", `/native/projects/${h.pond.id}/model-setup`, { setup: { ...balanced, code: "gpt" } }))
        .status,
    ).toBe(400);
    expect((await h.call("PUT", "/native/projects/nope/model-setup", { setup: balanced })).status).toBe(404);
    expect((await h.call("GET", "/native/projects/nope/model-setup")).status).toBe(404);
  });

  it("an unreadable stored value is no setup", async () => {
    const h = await rig();
    h.store.savePondSetupJson(h.pond.id, "{not json");
    expect(pondSetupOf(h.store, h.pond.id)).toBeNull();
    rememberPondSetup(h.store, h.pond.id, parsePondSetup(balanced));
    expect(pondSetupOf(h.store, h.pond.id)).toEqual(balanced);
  });
});

describe("parsePondSetup", () => {
  it("takes Codex with no split and refuses a split or plan-first on it", () => {
    const codex = { preset: "codex", agent: "codex", modelId: "gpt-5.5", level: "high" };
    expect(parsePondSetup(codex)).toMatchObject({ agent: "codex", code: null, run: null, planFirst: false });
    expect(() => parsePondSetup({ ...codex, code: "sonnet" })).toThrow(PondSetupError);
    expect(() => parsePondSetup({ ...codex, planFirst: true })).toThrow(PondSetupError);
    expect(() => parsePondSetup({ ...balanced, preset: "codex" })).toThrow(PondSetupError);
  });
  it("refuses unknown fields and choices", () => {
    expect(() => parsePondSetup({ ...balanced, extra: 1 })).toThrow(PondSetupError);
    expect(() => parsePondSetup({ ...balanced, preset: "fast" })).toThrow(PondSetupError);
    expect(() => parsePondSetup(null)).toThrow(PondSetupError);
  });
});
