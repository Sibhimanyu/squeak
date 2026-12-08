// The proof behind docs/agents/cliq-secrets.md: each Cliq secret, pushed down the paths that could log it, never shows in
// what is logged. The canary in src/test-support/log-canary.ts also scans every other test in src/cliq and src/mirror.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "../utils/logger.js";
import { forgetSecrets, redactLogString, registerSecret } from "../utils/log-redact.js";
import { CANARY, capturedLogs, findLeaks } from "../test-support/log-canary.js";
import { CliqWebhook, logCliqFailure } from "./client.js";
import { CliqHandlers } from "./handlers.js";
import { CliqRelayInbox, type RelayStore } from "./inbox.js";
import { signCliqBox } from "./inbox.js";
import { writeCliqRelay } from "./setup.js";

const WEBHOOK = `https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=${CANARY.zapikey}`;
const dirs: string[] = [];

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-secret-logs-"));
  dirs.push(dir);
  return dir;
}

function registerAll(): void {
  for (const value of [
    CANARY.relaySecret,
    CANARY.cliqKey,
    CANARY.zapikey,
    WEBHOOK,
    CANARY.ownerId,
    CANARY.ownerEmail,
    CANARY.ticket,
  ])
    registerSecret(value);
}

beforeEach(() => {
  forgetSecrets();
  registerAll();
});

afterEach(() => {
  forgetSecrets();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the canary", () => {
  it("flags an unredacted secret and passes a redacted one", () => {
    expect(findLeaks(`posted ${CANARY.relaySecret}`)).toContain("canary relaySecret");
    expect(findLeaks("https://cliq.zoho.in/x?zapikey=abc123")).toContain("zapikey value");
    expect(findLeaks("SQUEAK_CLIQ_KEY=somevalue")).toContain("Cliq secret in an env line");
    expect(findLeaks('headers:{"x-squeak-cliq":"somevalue"}')).toContain("relay header value");
    expect(findLeaks("sig " + "a".repeat(64))).toContain("signing secret shape (64 hex)");
    expect(findLeaks("https://cliq.zoho.in/x?zapikey=[REDACTED]&a=1 SQUEAK_CLIQ_KEY=[REDACTED]")).toEqual([]);
  });
});

describe("the logger", () => {
  it("redacts a registered secret in the message, the metadata and an error's message and cause", () => {
    logger.warn(`could not post with ${CANARY.cliqKey}`, {
      error: `Failed to parse URL from ${WEBHOOK}`,
      nested: { owner: CANARY.ownerEmail, again: [CANARY.ownerId] },
    });
    logger.error("boom", new Error(`relay said no to ${CANARY.relaySecret}`, { cause: `ticket ${CANARY.ticket}` }));
    const out = capturedLogs().join("\n");
    expect(out).toContain("[REDACTED]");
    expect(findLeaks(out)).toEqual([]);
    for (const value of Object.values(CANARY)) expect(out).not.toContain(value);
  });

  it("redacts the key=value, header and query shapes even for a value it was never told about", () => {
    forgetSecrets();
    const text = [
      "SQUEAK_CLIQ_RELAY_SECRET=never-registered-value",
      'headers:{"x-squeak-cliq":"never-registered-key"}',
      "x-squeak-mac-key: never-registered-mac",
      "https://relay.example/x?auth=never-registered-auth&n=1",
      "Authorization: Bearer never-registered-bearer",
    ].join("\n");
    const out = redactLogString(text);
    for (const leaked of [
      "never-registered-value",
      "never-registered-key",
      "never-registered-mac",
      "never-registered-auth",
      "never-registered-bearer",
    ])
      expect(out).not.toContain(leaked);
    expect(out).toContain("n=1");
  });

  it("logCliqFailure and a failing webhook post keep the zapikey out", async () => {
    logCliqFailure("cliq post failed", new Error(`fetch failed for ${WEBHOOK}`));
    const webhook = new CliqWebhook(WEBHOOK, {
      fetch: async () => {
        throw new Error(`socket hang up (${WEBHOOK})`);
      },
    } as never);
    await webhook.post("hello").catch(() => undefined);
    expect(findLeaks(capturedLogs().join("\n"))).toEqual([]);
  });
});

describe("the hosted key registration", () => {
  it("logs only fixed wording, whatever the network or the relay says", async () => {
    const dir = tmp();
    const envPath = path.join(dir, ".env");
    fs.writeFileSync(
      envPath,
      `SQUEAK_CLIQ_RELAY_ID=relay-id-12345678\nSQUEAK_CLIQ_RELAY_SECRET=${CANARY.relaySecret}\n`,
      { mode: 0o600 },
    );
    const cloud = {
      provider: "catalyst",
      hosted: true,
      relayUrl: "https://x.catalystserverless.in/server/squeak_relay",
      relayKey: CANARY.cliqKey,
    } as never;
    const fetchFails = vi.fn(async () => {
      throw new Error(`ECONNRESET talking to relay with key ${CANARY.cliqKey} and ${CANARY.ticket}`);
    });
    const handlers = new CliqHandlers({ envPath, supportDir: dir, cloud: () => cloud, fetch: fetchFails });
    await handlers.ensure(true);
    expect(handlers.view().registerError).toBe("Squeak's cloud could not set up Cliq. Try again in a moment.");

    const refused = new CliqHandlers({
      envPath,
      supportDir: dir,
      cloud: () => cloud,
      fetch: async () => new Response(`denied: ${CANARY.cliqKey}`, { status: 401 }),
    });
    await refused.ensure(true);
    const out = capturedLogs().join("\n");
    expect(out).toContain("cliq token registration");
    expect(findLeaks(out)).toEqual([]);
  });
});

describe("the relay inbox", () => {
  it("drops a record with a bad signature or a replay without echoing the secret or the signature", async () => {
    const box = JSON.stringify({ kind: "message", sentat: 1, userid: CANARY.ownerId, body: CANARY.ticket });
    const good = signCliqBox(CANARY.relaySecret, box);
    const store: RelayStore = {
      list: async () => [
        { id: "a", doc: { box, sig: "0".repeat(64) } as never },
        { id: "b", doc: { box, sig: good } as never },
      ],
      delete: async () => undefined,
    };
    const inbox = new CliqRelayInbox({
      store,
      relayId: "relay-id-12345678",
      secret: CANARY.relaySecret,
      seen: { hasSeenCliqSignature: (sig: string) => sig === good, markCliqSignatureSeen: () => undefined },
    });
    await inbox.list();
    const out = capturedLogs().join("\n");
    expect(out).toContain("bad signature dropped");
    expect(out).toContain("replayed");
    expect(findLeaks(out)).toEqual([]);
    expect(out).not.toContain(good);
  });
});

describe("files that hold a secret", () => {
  it("writeCliqRelay leaves .env and the handlers file at 0600, new or already there", () => {
    const dir = tmp();
    const envPath = path.join(dir, ".env");
    fs.writeFileSync(envPath, "X=1\n", { mode: 0o644 });
    const written = writeCliqRelay(
      envPath,
      { SQUEAK_REMOTE_DATABASE_URL: "https://x-default-rtdb.firebasedatabase.app" },
      null,
      { rotate: true },
    );
    for (const file of [envPath, written.handlersPath]) expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("the Cliq state file the daemon writes is 0600", () => {
    const dir = tmp();
    new CliqHandlers({ envPath: path.join(dir, ".env"), supportDir: dir, cloud: () => null }).recordTap();
    expect(fs.statSync(path.join(dir, "cliq-state.json")).mode & 0o777).toBe(0o600);
  });

  it("the registered secret is replaced when the relay is written, so the handler text can never reach a log", () => {
    forgetSecrets();
    const dir = tmp();
    const written = writeCliqRelay(
      path.join(dir, ".env"),
      { SQUEAK_REMOTE_DATABASE_URL: "https://x-default-rtdb.firebasedatabase.app" },
      null,
      { rotate: true },
    );
    logger.info(`handlers written: ${written.handlerText}`);
    expect(capturedLogs().join("\n")).not.toContain(written.secret);
  });
});
