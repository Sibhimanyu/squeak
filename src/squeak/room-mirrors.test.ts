import { describe, expect, it, vi } from "vitest";

import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import { memberPort } from "./room-mirrors.js";

describe("memberPort", () => {
  const source = (found: { memberId: string; role: "member" | "viewer" } | null) => ({
    memberFor: vi.fn(async () => (found ? { ...found, policy: DEFAULT_POLICY } : null)),
  });

  it("knows the Owner always, and nobody else until their Membership was read for the message in hand", async () => {
    const s = source({ memberId: "m-sam", role: "member" });
    const { port, prime } = memberPort(s);
    expect(port.memberOf("p", "owner")).toEqual({ memberId: "owner", role: "owner" });
    expect(port.memberOf("p", "u-sam")).toBeNull();
    await prime("p", "u-sam");
    expect(port.memberOf("p", "u-sam")).toEqual({ memberId: "m-sam", role: "member" });
    expect(s.memberFor).toHaveBeenCalledWith("p", "u-sam");
    // Per Pond: the same account is nobody in another.
    expect(port.memberOf("other", "u-sam")).toBeNull();
  });

  it("forgets after a moment, so a removal is not outlived by a stale answer", async () => {
    let t = 0;
    const { port, prime } = memberPort(source({ memberId: "m-sam", role: "viewer" }), () => t);
    await prime("p", "u-sam");
    expect(port.memberOf("p", "u-sam")?.role).toBe("viewer");
    t += 31_000;
    expect(port.memberOf("p", "u-sam")).toBeNull();
  });

  it("reads a non-Member as nobody", async () => {
    const { port, prime } = memberPort(source(null));
    await prime("p", "u-x");
    expect(port.memberOf("p", "u-x")).toBeNull();
    expect(port.policyOf("p")).toEqual(DEFAULT_POLICY);
  });
});
