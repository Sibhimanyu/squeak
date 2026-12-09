import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { CloudLocation } from "../cloud/location.js";
import { databaseUrl as remoteDatabaseUrl } from "../squeak/config.js";
import { registerSecret } from "../utils/log-redact.js";
import { cliqHandlerScripts } from "./handler-contract.js";

export {
  cliqHandlerBlocks,
  cliqHandlerScripts,
  cliqMirrorHandlerBlocks,
  cliqMirrorHandlerScripts,
} from "./handler-contract.js";
import type { RelaySettings } from "./handler-code.js";

export {
  CLIQ_MAX_MESSAGE_CHARS,
  CLIQ_MIRROR_CONNECTION,
  CLIQ_MIRROR_SCOPES,
  type MirrorHandlerSettings,
  type RelaySettings,
} from "./handler-code.js";


/**
 * Set keys in an env file in place, appending the ones it lacks. Every
 * other line — comments, keys this does not know — is kept as it was.
 */
export function setEnvValues(envPath: string, values: Record<string, string>): void {
  const lines = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8").split("\n") : [];
  const pending = new Map(Object.entries(values));
  const updated = lines.map((line) => {
    const match = /^\s*#?\s*([A-Z0-9_]+)=/.exec(line);
    const key = match?.[1];
    if (key && pending.has(key)) {
      const value = pending.get(key)!;
      pending.delete(key);
      return `${key}=${value}`;
    }
    return line;
  });
  while (updated.length > 0 && updated[updated.length - 1] === "") {
    updated.pop();
  }
  for (const [key, value] of pending) {
    updated.push(`${key}=${value}`);
  }
  fs.writeFileSync(envPath, `${updated.join("\n")}\n`, { mode: 0o600 });
  // `mode` only applies to a new file; this one holds secrets either way.
  fs.chmodSync(envPath, 0o600);
}

export interface WrittenRelay {
  relayId: string;
  secret: string;
  cliqKey: string;
  /** True when this run made the Cliq key (an own-Catalyst relay's CLIQ_KEY must then be set to it; a hosted Mac registers its own). */
  newCliqKey: boolean;
  catalyst: { relayUrl: string; cliqKey: string } | null;
  databaseUrl: string | null;
  handlerText: string;
  handlersPath: string;
}

/**
 * Make (or keep) the relay id, signing secret and Cliq key, save them to `.env` and write `cliq-handlers.txt`.
 * `rotateKey: false` with `rotate` keeps an existing Cliq key: it is write-only and the hosted relay holds one
 * for everyone, so the in-app regenerate never needs the relay changed.
 */
export function writeCliqRelay(
  envPath: string,
  env: Record<string, string>,
  cloud: CloudLocation | null,
  options: { rotate: boolean; rotateKey?: boolean; relayId?: string; cliqKey?: string },
): WrittenRelay {
  const projectId = env.SQUEAK_REMOTE_PROJECT?.trim() ?? "";
  if (cloud?.provider !== "catalyst" && !remoteDatabaseUrl(env.SQUEAK_REMOTE_DATABASE_URL)) {
    throw new Error("Set SQUEAK_REMOTE_DATABASE_URL first: the relay lives in that Realtime Database.");
  }
  const { rotate } = options;
  const rotateKey = options.rotateKey ?? rotate;
  const relayId =
    options.relayId ??
    (!rotate && env.SQUEAK_CLIQ_RELAY_ID ? env.SQUEAK_CLIQ_RELAY_ID : randomBytes(32).toString("base64url"));
  const secret =
    !rotate && env.SQUEAK_CLIQ_RELAY_SECRET ? env.SQUEAK_CLIQ_RELAY_SECRET : randomBytes(32).toString("hex");
  const keep = !options.cliqKey && !rotateKey && Boolean(env.SQUEAK_CLIQ_KEY);
  const cliqKey = options.cliqKey ?? (keep ? env.SQUEAK_CLIQ_KEY! : randomBytes(32).toString("base64url"));
  const catalyst = cloud?.provider === "catalyst" ? { relayUrl: cloud.relayUrl, cliqKey } : null;
  registerSecret(secret);
  registerSecret(cliqKey);
  setEnvValues(envPath, {
    SQUEAK_CLIQ_RELAY_ID: relayId,
    SQUEAK_CLIQ_RELAY_SECRET: secret,
    ...(catalyst ? { SQUEAK_CLIQ_KEY: cliqKey } : {}),
  });

  const handlersPath = path.join(path.dirname(envPath), "cliq-handlers.txt");
  const databaseUrl = remoteDatabaseUrl(env.SQUEAK_REMOTE_DATABASE_URL);
  const handlerText = cliqHandlerScripts({ projectId, relayId, secret, databaseUrl, catalyst });
  fs.writeFileSync(handlersPath, handlerText, { mode: 0o600 });
  fs.chmodSync(handlersPath, 0o600);
  return { relayId, secret, cliqKey, newCliqKey: !keep, catalyst, databaseUrl, handlerText, handlersPath };
}

/**
 * `squeak cliq-relay [--rotate]`: make (or keep) the relay id and signing
 * secret, save them to `.env`, and write the three handlers with them filled
 * in to a private file for pasting into Cliq. The secret is never printed.
 */
export function runCliqRelay(
  envPath: string,
  env: Record<string, string>,
  args: string[],
  cloud: CloudLocation | null = null,
): string[] {
  const rotate = args.includes("--rotate");
  const { cliqKey, catalyst, databaseUrl, handlerText, handlersPath } = writeCliqRelay(envPath, env, cloud, { rotate });

  return [
    ...(rotate ? [handlerText] : []),
    rotate ? "Made a new relay id and secret; paste the handlers into Cliq again." : "Relay saved to .env.",
    `The three Cliq handlers, filled in, are in ${handlersPath}`,
    ...(catalyst && cloud?.provider === "catalyst" && cloud.hosted
      ? [
          "Squeak's cloud takes this Mac's own Cliq key: open Squeak › Settings › Zoho Cliq, which registers it for you.",
        ]
      : catalyst
        ? [
            `Set the relay function's CLIQ_KEY environment variable to ${cliqKey} (Catalyst console, squeak_relay, Configuration), or redeploy with it in the deploy copy's catalyst-config.json. Until then the handlers get a 401.`,
          ]
        : []),
    catalyst
      ? "They post to the Squeak cloud relay (Catalyst) with a write-only Cliq key; paste all three into Cliq."
      : databaseUrl
        ? "They post to the Realtime Database."
        : "Set SQUEAK_REMOTE_DATABASE_URL (or move to Squeak's cloud) and run this again.",
    env.SQUEAK_CLIQ_OWNER_ID && env.SQUEAK_CLIQ_OWNER_EMAIL
      ? "Restart Squeak to turn on two-way Cliq."
      : "Set SQUEAK_CLIQ_OWNER_ID and SQUEAK_CLIQ_OWNER_EMAIL too (docs/cliq.md), then restart Squeak.",
  ];
}
