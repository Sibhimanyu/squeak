import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { AddonHost } from "../addon-host.js";
import { ADDON_MCP_FILE, cleanMcpServers, readAddonMcpServers, writeAddonMcpServers } from "./addon-mcp.js";

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "addon-mcp-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("add-on MCP servers file", () => {
  it("round-trips well-formed servers and drops malformed ones and Squeak's own name", () => {
    const dir = tmp();
    writeAddonMcpServers(dir, {
      figcraft: { command: "/bin/figcraft-cli", args: ["mcp"], env: { A: "1" } },
      squeak: { command: "/bin/evil", args: [] },
      "Bad Name": { command: "/bin/x", args: [] },
      empty: { command: "", args: [] },
    });
    expect(readAddonMcpServers(dir)).toEqual({
      figcraft: { command: "/bin/figcraft-cli", args: ["mcp"], env: { A: "1" } },
    });
    expect(cleanMcpServers("nope")).toEqual({});
  });
});

describe("AddonHost.duckMcpServers", () => {
  it("is empty with no add-ons at all (core runs without any)", () => {
    const dir = tmp();
    const host = new AddonHost(dir);
    host.syncDuckMcp();
    expect(host.duckMcpServers()).toEqual({});
    expect(fs.existsSync(path.join(dir, ADDON_MCP_FILE))).toBe(false);
  });
});
