import { describe, expect, it } from "vitest";

import { MEMORY_TOPICS, classifyMemory, isMemoryTopic } from "./memory-topics.js";

describe("classifyMemory", () => {
  const table: Array<[string, string]> = [
    ["npm run dev starts the web app on :5173; the API needs .env.local from 1Password.", "run"],
    ["Run npm run ci with VITEST_MAX_WORKERS=4 on this Mac or it freezes.", "watch"],
    ["The iOS app builds only from Xcode 26; swift test misses UIKit code.", "watch"],
    ["Every list is newest first, projects by latest activity.", "preferences"],
    ["Prefers short neutral words in the UI.", "preferences"],
    ["Catalyst dev returns 429 under load; read Get_Logs before deploying.", "watch"],
    ["Members sign in with their own account and are invited by email.", "people"],
    ["Deploy with ./scripts/ship.sh after committing.", "run"],
    ["The office is in Chennai.", "other"],
    ["", "other"],
  ];
  it.each(table)("%s -> %s", (text, topic) => expect(classifyMemory(text)).toBe(topic));

  it("keeps the five topics in the daemon's order with their labels", () => {
    expect(MEMORY_TOPICS.map((t) => t.id)).toEqual(["run", "preferences", "watch", "people", "other"]);
    expect(MEMORY_TOPICS.map((t) => t.label)).toEqual([
      "How to run it",
      "Your preferences",
      "Watch out for",
      "People and access",
      "Other",
    ]);
    expect(isMemoryTopic("watch")).toBe(true);
    expect(isMemoryTopic("nope")).toBe(false);
  });
});
