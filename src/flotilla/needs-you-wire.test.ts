import fs from "node:fs";
import from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { openAt } from "./crypto.js";
import { readNeedsYouOrder } from "./types.js";

let rtdb: FakeRtdb;
let url: string;
const dirs: string[] = [];
beforeAll(async () => {
  rtdb = new FakeRtdb();
  url = await rtdb.start();
});
afterAll(async () => {
  await rtdb.stop();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("a question request's event (13.7c)", () => {
  it("carries format, urgency and the recommended index, leaving the labels as the agent wrote them", async () => {
    const { Normalizer } = await import("./normalize.js");
    const payload = {
      toolName: "AskUserQuestion",
      input: { questions: [{ question: "Which?", options: [{ label: "A one" }, { label: "B two (recommended)" }] }] },
    };
    expect(new Normalizer().request("r1", "question", payload)).toEqual({
      type: "question",
      requestId: "r1",
      text: "Which?",
      options: ["A one", "B two (recommended)"],
      format: "choices",
      urgency: "now",
      recommended: 1,
    });
    const free = new Normalizer().request("r2", "question", { input: { questions: [{ question: "Why?" }] } });
    expect(free).toMatchObject({ format: "text", urgency: "now", options: [] });
    expect(free).not.toHaveProperty("recommended");
  });
});
