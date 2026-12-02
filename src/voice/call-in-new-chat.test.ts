import { describe, expect, it } from "vitest";

import { cleanNewChatText } from "./call-in-new-chat.js";

describe("cleanNewChatText", () => {
  it("collapses whitespace and strips control characters", () => {
    expect(cleanNewChatText("  fix\tthe\u0007  parser \n now ")).toBe("fix the parser now");
  });
  it("is empty for anything that is not a string", () => {
    expect(cleanNewChatText(undefined)).toBe("");
    expect(cleanNewChatText(42)).toBe("");
  });
});
