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
  it.each(["zoho", "google", "email"])("returns %s login to the public function route", async (provider) => {
    const query = `return=${encodeURIComponent(RETURN)}&provider=${provider}`;
    const first = await handoff(`/account/handoff?${query}`, "/server/squeak_relay/account/handoff");
    expect(first.status).toBe(302);
    expect(retryPath(first.headers.Location!)).toBe(`/server/squeak_relay/account/handoff?${query}&n=1`);

    // The gateway strips the public prefix on the callback too. A recognised session reaches the app.
    const callback = await handoff(`/account/handoff?${query}&n=1`, "/server/squeak_relay/account/handoff", true);
    expect(callback.status).toBe(302);
    expect(callback.headers.Location).toMatch(/^https:\/\/squeak\.onslate\.in\/#squeak-token=at\.u1\./);
    expect(callback.headers["Cache-Control"]).toBe("no-store");
  });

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

  it("keeps the bare callback on AppSail", async () => {
    const result = await handoff(`/account/handoff?return=${encodeURIComponent(RETURN)}`, "/account/handoff");
    expect(retryPath(result.headers.Location!)).toBe(`/account/handoff?return=${encodeURIComponent(RETURN)}&n=1`);
  });

  it("still refuses untrusted return origins", async () => {
    const result = await handoff(
      "/account/handoff?return=https%3A%2F%2Fevil.example%2F",
      "/server/squeak_relay/account/handoff",
      true,
    );
    expect(result.status).toBe(400);
    expect(result.headers.Location).toBeUndefined();
  });
});
