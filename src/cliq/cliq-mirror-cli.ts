import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import type { CloudLocation } from "../cloud/location.js";
import { MirrorStore } from "../mirror/mirror-store.js";
import { botNameFrom } from "./cliq-bridge.js";
import { bindCliqMirror, buildCliqMirrorParts, CLIQ_PLATFORM } from "./cliq-mirror.js";
import { parseCliqTarget } from "./cliq-mirror-adapter.js";
import { parseCliqWebhookUrl } from "./client.js";
import { CLIQ_MIRROR_CONNECTION, cliqMirrorHandlerScripts, writeCliqRelay } from "./setup.js";

export interface CliqMirrorCliDeps {
  /** Where native.db lives (the session host's database). */
  supportDir: string;
  cloud: CloudLocation | null;
  fetch?: typeof fetch;
}

export interface CliqProbeCliDeps {
  /** The running daemon's loopback port and the file holding its control token. */
  port: number;
  tokenPath: string;
  print: (line: string) => void;
  fetch?: typeof fetch;
  pollMs?: number;
  /** Gives up this long after the last new line; the probe itself waits up to 60 s for the tap. */
  maxIdleMs?: number;
}

/**
 * `squeakd cliq probe`: asks the RUNNING daemon (its token-gated control route; this process never touches Cliq or starts
 * anything) to run the live check, and prints the report as it grows. Returns true when the probe passed.
 */
export async function runCliqProbe(deps: CliqProbeCliDeps): Promise<boolean> {
  const f = deps.fetch ?? fetch;
  let token = "";
  try {
    token = fs.readFileSync(deps.tokenPath, "utf8").trim();
  } catch {
    deps.print("Squeak is not running here (no control token). Start it first.");
    return false;
  }
  const call = async (
    method: "GET" | "POST",
    route: string,
  ): Promise<{ lines: string[]; done: boolean; pass: boolean | null }> => {
    const response = await f(`http://127.0.0.1:${deps.port}${route}`, { method, headers: { "x-squeak-token": token } });
    if (!response.ok) throw new Error(`The daemon answered ${response.status}`);
    return (await response.json()) as { lines: string[]; done: boolean; pass: boolean | null };
  };
  try {
    let view = await call("POST", "/control/cliq/probe");
    let shown = 0;
    let idleSince = Date.now();
    for (;;) {
      for (const line of view.lines.slice(shown)) deps.print(line);
      if (view.lines.length > shown) idleSince = Date.now();
      shown = view.lines.length;
      if (view.done) return view.pass === true;
      if (Date.now() - idleSince > (deps.maxIdleMs ?? 120_000)) {
        deps.print("The probe went quiet; check Cliq.");
        return false;
      }
      await new Promise((r) => setTimeout(r, deps.pollMs ?? 1000));
      view = await call("GET", "/control/cliq/probe/view");
    }
  } catch (error) {
    deps.print(`Could not reach Squeak: ${error instanceof Error ? error.message : "error"}.`);
    return false;
  }
}

const USAGE = [
  "Usage: squeakd cliq-mirror <command>",
  "  handlers [--relay]   Write the two handlers to paste into the bot (Incoming Webhook, Participation)",
  "  bind <pondId>        Make a private Cliq channel for a Pond and mirror its Room there",
  "  status               Show which Ponds are mirrored",
];

/**
 * `squeakd cliq-mirror`: owner-only setup for the Room mirror. The secret is never printed. Nothing here starts the
 * mirror: the session host starts it at its next start when a binding exists.
 */
export async function runCliqMirror(
  envPath: string,
  env: Record<string, string>,
  args: string[],
  deps: CliqMirrorCliDeps,
): Promise<string[]> {
  const [command, ...rest] = args;
  const webhook = env.SQUEAK_CLIQ_WEBHOOK_URL?.trim();
  if (command === "handlers") {
    if (!webhook) return ["Set SQUEAK_CLIQ_WEBHOOK_URL first (docs/cliq.md, step 1)."];
    const written = writeCliqRelay(envPath, env, deps.cloud, { rotate: false });
    const relayHost = parseCliqWebhookUrl(webhook).hostname;
    const text = cliqMirrorHandlerScripts(
      {
        projectId: env.SQUEAK_REMOTE_PROJECT?.trim() ?? "",
        relayId: written.relayId,
        secret: written.secret,
        databaseUrl: written.databaseUrl,
        catalyst: written.catalyst,
      },
      {
        bot: botNameFrom(webhook),
        connection: env.SQUEAK_CLIQ_MIRROR_CONNECTION?.trim() || CLIQ_MIRROR_CONNECTION,
        cliqHost: relayHost,
      },
    );
    const file = path.join(path.dirname(envPath), "cliq-mirror-handlers.txt");
    fs.writeFileSync(file, text, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return [
      `The two Room mirror handlers, filled in, are in ${file}`,
      "Make the Cliq connection first (the file's step 0), then paste handlers 1 and 2 into the bot.",
    ];
  }
  if (command === "bind") {
    const pondId = rest[0];
    if (!pondId) return USAGE;
    if (!webhook || !env.SQUEAK_CLIQ_RELAY_SECRET || !env.SQUEAK_CLIQ_OWNER_ID) {
      return ["Two-way Cliq must be set up first: SQUEAK_CLIQ_WEBHOOK_URL, the relay secret and SQUEAK_CLIQ_OWNER_ID."];
    }
    const dbPath = path.join(deps.supportDir, "native.db");
    if (!fs.existsSync(dbPath)) return [`No session host database at ${dbPath}.`];
    const db = new Database(dbPath);
    try {
      const pond = db.prepare("SELECT name FROM projects WHERE id = ?").get(pondId) as { name: string } | undefined;
      if (!pond) return [`No Pond has the id ${pondId}.`];
      const store = new MirrorStore(db);
      const existing = store.getBinding(pondId, CLIQ_PLATFORM);
      if (existing) {
        return [`That Pond is already mirrored to Cliq channel ${parseCliqTarget(existing.target).unique}.`];
      }
      const { bridge } = buildCliqMirrorParts(
        {
          webhookUrl: webhook,
          secret: env.SQUEAK_CLIQ_RELAY_SECRET,
          ownerId: env.SQUEAK_CLIQ_OWNER_ID,
        },
        deps.fetch ? { fetch: deps.fetch } : {},
      );
      const made = await bindCliqMirror(pondId, pond.name, { bridge, store });
      return [
        `Made the private Cliq channel ${made.unique} for ${pond.name} and bound it.`,
        "In Cliq, add the Squeak bot to that channel (open the bot's profile, Add to channel).",
        "Restart Squeak's session host so it starts the mirror.",
      ];
    } finally {
      db.close();
    }
  }
  if (command === "status") {
    const dbPath = path.join(deps.supportDir, "native.db");
    if (!fs.existsSync(dbPath)) return ["No session host database yet."];
    const db = new Database(dbPath, { readonly: true });
    try {
      const rows = db
        .prepare("SELECT pond_id, target, enabled FROM mirror_binding WHERE platform = ?")
        .all(CLIQ_PLATFORM) as Array<{ pond_id: string; target: string; enabled: number }>;
      return rows.length
        ? rows.map((r) => `${r.pond_id} -> ${r.target.split("|")[0]} (${r.enabled ? "on" : "off"})`)
        : ["No Pond is mirrored to Cliq."];
    } catch {
      return ["No Pond is mirrored to Cliq."];
    } finally {
      db.close();
    }
  }
  return USAGE;
}
