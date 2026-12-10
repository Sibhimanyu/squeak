import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { createRelay } = require("../functions/squeak_relay/handler.js");
const { createPeople } = require("../functions/squeak_relay/people.js");
const { createMemoryTables } = require("../functions/squeak_relay/people-memory.js");
const schema = require("../functions/squeak_relay/people-schema.json");

const RETURN = "https://squeak.onslate.in/";
const KEY = "k".repeat(43);

async function handoff(
  path: string,
  handoffPath: string | undefined,
  signedIn: boolean | (() => Promise<unknown>) = false,
) {
  const headers: Record<string, string> = {};
  let status = 0;
  const handle = createRelay({
    key: KEY,
    store: {},
    people: createPeople({ tables: createMemoryTables(schema) }),
    handoffPath,
    currentUser:
      typeof signedIn === "function"
        ? signedIn
        : async () => (signedIn ? { userId: "u1", email: "pat@example.com", name: "Pat" } : null),
    log: () => {},
  });
  await handle(
    { method: "GET", url: path, headers: {} },
    {
      writeHead: (code: number, values: Record<string, string>) => {
        status = code;
        Object.assign(headers, values);
      },
      end: () => {},
    },
  );
  return { status, headers };
}

const retryPath = (location: string) => new URL(location, "https://account.example").searchParams.get("redirect_url");

describe("public login callback after Catalyst strips the function prefix", () => {
  it("sends a failed callback back to the app with signin=failed, never a JSON dead end or another login", async () => {
    const result = await handoff(
      `/account/handoff?return=${encodeURIComponent(RETURN)}&n=1`,
      "/server/squeak_relay/account/handoff",
    );
    expect(result.status).toBe(302);
    expect(result.headers.Location).toBe(`${RETURN}#squeak-signin=failed`);
    expect(result.headers["Cache-Control"]).toBe("no-store");
  });

  it("answers busy, not login, when the user lookup failed for a moment (Catalyst 429)", async () => {
    const busy = Object.assign(new Error("Concurrency limit reached for the feature COMPONENT"), { statusCode: 429 });
    for (const suffix of ["", "&n=1"]) {
      const result = await handoff(
        `/account/handoff?return=${encodeURIComponent(RETURN)}${suffix}`,
        "/server/squeak_relay/account/handoff",
        async () => {
          throw busy;
        },
      );
      expect(result.status).toBe(302);
      expect(result.headers.Location).toBe(`${RETURN}#squeak-signin=busy`);
    }
  });
});
