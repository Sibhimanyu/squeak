import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const { adminAppOf } = createRequire(import.meta.url)("../functions/squeak_cli/app-access.js");

// After hosted login the approve request carries the browser's session. The SDK's default app then acts as that user, who has no
// grant on the NoSQL table (live: "/approve Error 401 No privileges"). The store must get the project (admin) app instead.
describe("the app the store runs as", () => {
  it("is the admin app even when the request is a signed-in browser", async () => {
    const zcAuth = {
      init: async (_req: unknown, opts?: { scope?: string }) => ({ scope: opts?.scope ?? "user" }),
    };
    expect(await zcAuth.init({})).toEqual({ scope: "user" });
    expect(await adminAppOf(zcAuth, {})).toEqual({ scope: "admin" });
  });
});
