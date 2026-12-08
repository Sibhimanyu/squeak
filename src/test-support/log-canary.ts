// The Cliq log canary (docs/agents/cliq-secrets.md). While a test file under src/cliq/ or src/mirror/ runs, everything
// written through console.* is kept; after each test it is scanned for a secret that was not redacted. A leak fails the
// test that caused it. Installed from vitest-setup.ts, so it covers every test in those two folders, not one file.
import { afterEach, expect } from "vitest";

/** Values the Cliq tests may use as stand-ins for the real secrets; any appearance in a log is a leak. */
export const CANARY = {
  relaySecret: "canary-relay-secret-0123456789abcdef0123456789abcdef",
  cliqKey: "canary-cliq-key-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345",
  zapikey: "1001.canaryzapikey0123456789abcdef.0123456789abcdefcanary",
  ownerId: "canary-owner-8800112233",
  ownerEmail: "canary.owner@example.invalid",
  ticket: "canary-ticket-Zk3p9QdXw2mT7vLb4nHs8RyC1aEfGu0J",
} as const;

/** What a log line must never contain, as patterns: a secret-bearing key or header with its value showing. */
const LEAK_PATTERNS: Array<[string, RegExp]> = [
  ["zapikey value", /zapikey=(?!\[REDACTED\])[^&\s"']+/i],
  [
    "Cliq secret in an env line",
    /SQUEAK_CLIQ_(?:RELAY_SECRET|KEY|WEBHOOK_URL|OWNER_ID|OWNER_EMAIL|RELAY_ID)\s*[=:]\s*(?!\[REDACTED\])\S+/,
  ],
  ["relay header value", /x-squeak-(?:cliq|mac-key|sig|key)["']?\s*[:=]\s*["']?(?!\[REDACTED\])[^"'\s,}]+/i],
  ["signing secret shape (64 hex)", /\b[0-9a-f]{64}\b/],
  ["bearer token", /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{8,}/i],
];

/** The leaks in a block of logged text: a label per finding, never the value itself. */
export function findLeaks(text: string): string[] {
  const found: string[] = [];
  for (const [name, value] of Object.entries(CANARY)) if (text.includes(value)) found.push(`canary ${name}`);
  for (const [label, pattern] of LEAK_PATTERNS) if (pattern.test(text)) found.push(label);
  return found;
}

const METHODS = ["log", "info", "warn", "error", "debug"] as const;
let captured: string[] = [];
let installed = false;

function render(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === "string") return arg;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(" ");
}

/** Everything console wrote since the last test ended. */
export function capturedLogs(): string[] {
  return [...captured];
}

function watched(): boolean {
  const file = expect.getState().testPath ?? "";
  return /[\\/]src[\\/](?:cliq|mirror)[\\/]/.test(file);
}

export function installLogCanary(): void {
  if (installed) return;
  installed = true;
  for (const method of METHODS) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      if (watched()) captured.push(render(args));
      original(...args);
    };
  }
  afterEach(() => {
    const lines = captured;
    captured = [];
    if (!watched()) return;
    const leaks = findLeaks(lines.join("\n"));
    if (leaks.length > 0) {
      throw new Error(`A Cliq secret reached the logs (${leaks.join(", ")}). See docs/agents/cliq-secrets.md.`);
    }
  });
}
