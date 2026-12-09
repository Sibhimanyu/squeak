import { describe, expect, it } from "vitest";

import { audienceOf, type AudienceFacts } from "./audience.js";

const base: AudienceFacts = { owner: true, local: false, sharingStarted: false, members: 1, pendingInvites: 0 };

describe("audienceOf", () => {
  it("a local Pond is only on this Mac", () => {
    expect(audienceOf({ ...base, local: true })).toBe("mac");
  });
  it("another member makes it people", () => {
    expect(audienceOf({ ...base, members: 2 })).toBe("people");
  });
  it("anyone but the Owner reads people, whatever the counts", () => {
    expect(audienceOf({ ...base, owner: false })).toBe("people");
    expect(audienceOf({ ...base, owner: false, local: true })).toBe("people");
  });
});
