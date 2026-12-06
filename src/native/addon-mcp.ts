import fs from "node:fs";
import path from "node:path";

import { writeJsonAtomic } from "../utils/json-file.js";
import { MCP_SERVER_NAME } from "./agent-tools.js";

/**
 * MCP servers an enabled add-on offers to Squeak's own chats. The add-ons live in the daemon and the chats run in the
 * session host (another process), so the daemon writes this file and the host reads it at every Claude start.
 */
export const ADDON_MCP_FILE = "addon-mcp-servers.json";

/** A local stdio MCP server: the program, its arguments and (optionally) extra environment. */
export interface AddonMcpServer {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

const NAME = /^[a-z][a-z0-9_-]{0,31}$/;

/** Only well-formed entries, never Squeak's own server name. */
export function cleanMcpServers(input: unknown): Record<string, AddonMcpServer> {
  const out: Record<string, AddonMcpServer> = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [name, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!NAME.test(name) || name === MCP_SERVER_NAME) continue;
    const entry = raw as { command?: unknown; args?: unknown; env?: unknown } | null;
    if (!entry || typeof entry.command !== "string" || !entry.command) continue;
    const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === "string") : [];
    const env: Record<string, string> = {};
    if (entry.env && typeof entry.env === "object") {
      for (const [k, v] of Object.entries(entry.env as Record<string, unknown>)) if (typeof v === "string") env[k] = v;
    }
    out[name] = { command: entry.command, args, ...(Object.keys(env).length > 0 ? { env } : {}) };
  }
  return out;
}

export function writeAddonMcpServers(supportDir: string, servers: Record<string, AddonMcpServer>): void {
  const file = path.join(supportDir, ADDON_MCP_FILE);
  const clean = cleanMcpServers(servers);
  if (Object.keys(clean).length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(supportDir, { recursive: true });
  writeJsonAtomic(file, clean, { mode: 0o600, newline: true });
}

/** What the host hands each Claude chat besides Squeak's own tools; `{}` when the file is absent or unreadable. */
export function readAddonMcpServers(supportDir: string): Record<string, AddonMcpServer> {
  try {
    return cleanMcpServers(JSON.parse(fs.readFileSync(path.join(supportDir, ADDON_MCP_FILE), "utf8")));
  } catch {
    return {};
  }
}
