import { describe, expect, it } from "vitest";

import { audienceOf, type AudienceFacts } from "./audience.js";

const base: AudienceFacts = { owner: true, local: false, sharingStarted: false, members: 1, pendingInvites: 0 };

describe("audienceOf", () => {
  it("a local Pond is only on this Mac", () => {
    expect(audienceOf({ ...base, local: true })).toBe("mac");
  });
  it("a share that has not finished is still on this Mac", () => {
    expect(audienceOf({ ...base, sharingStarted: true })).toBe("mac");
  });
  it("a published Pond with only its Owner and no invites is on the Owner's devices", () => {
    expect(audienceOf(base)).toBe("devices");
  });
  it("another member makes it people", () => {
    expect(audienceOf({ ...base, members: 2 })).toBe("people");
  });
  it("a pending invite makes it people even with nobody joined", () => {
    expect(audienceOf({ ...base, pendingInvites: 1 })).toBe("people");
  });
  it("an unread member count is not alone", () => {
    expect(audienceOf({ ...base, members: 0 })).toBe("people");
  });
  it("anyone but the Owner reads people, whatever the counts", () => {
    expect(audienceOf({ ...base, owner: false })).toBe("people");
    expect(audienceOf({ ...base, owner: false, local: true })).toBe("people");
  });
  it("going back: a Pond that is local again reads mac", () => {
    expect(audienceOf({ ...base, local: true, members: 1 })).toBe("mac");
  });
});
