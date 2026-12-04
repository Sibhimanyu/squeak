import fs from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

// main.ts is not unit-testable (it starts the daemon); pin the one wiring that spec 29 needs: the Milestone card is
// worded by the same model writers as the finish line.
it("main.ts gives RoomTrace the finish writers", () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, "main.ts"), "utf8");
  const trace = src.slice(src.indexOf("new RoomTrace("));
  expect(trace.slice(0, trace.indexOf(".attach(host)"))).toContain("writers: () => finishWriters");
  expect(src).toMatch(/const finishWriters = createFinishWriters\(/);
});
