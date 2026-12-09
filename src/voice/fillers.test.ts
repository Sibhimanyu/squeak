import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  FillerPicker,
  FRIENDLY_FILLERS,
  generateFillers,
  personaHash,
  TERSE_FILLERS,
  VoiceFillers,
} from "./fillers.js";

const good = {
  wait: ["Hold on.", "One second.", "Checking now.", "Right away.", "On it."],
  still: ["Still going.", "Nearly there.", "A little longer.", "Almost done."],
};
const tmp = (): string => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fillers-")), "voice-fillers.json");
const later = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe("picking", () => {
  it("never repeats the previous line of the same set, over many calls", () => {
    const picker = new FillerPicker(TERSE_FILLERS);
    let before = "";
    for (let i = 0; i < 200; i += 1) {
      const line = picker.wait();
      expect(line).not.toBe(before);
      expect(TERSE_FILLERS.wait).toContain(line);
      before = line;
    }
    let still = "";
    for (let i = 0; i < 200; i += 1) {
      const line = picker.still();
      expect(line).not.toBe(still);
      still = line;
    }
  });
});

describe("a custom persona's lines", () => {
  const persona = { style: "custom" as const, custom: "A calm ship's captain." };

  it("are made once from the text, kept under its hash, and used from then on", async () => {
    const file = tmp();
    let calls = 0;
    let made = 0;
    const prompts: string[] = [];
    const fillers = new VoiceFillers(
      file,
      async ({ system, user }) => {
        calls += 1;
        prompts.push(`${system}\n${user}`);
        return good;
      },
      () => (made += 1),
    );
    // Until they exist the friendly set stands in; the save never waited.
    expect(fillers.current(persona)).toBe(FRIENDLY_FILLERS);
    fillers.refresh(persona);
    fillers.refresh(persona);
    await later();
    expect(calls).toBe(1);
    expect(made).toBe(1);
    expect(fillers.current(persona)).toEqual(good);
    expect(prompts[0]).toContain("ship's captain");
    expect((fs.statSync(file).mode & 0o777).toString(8)).toBe("600");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).hash).toBe(personaHash(persona.custom));
    // The same text again, and after a restart: not made again.
    fillers.refresh(persona);
    const restarted = new VoiceFillers(file, async () => {
      calls += 1;
      return good;
    });
    restarted.refresh(persona);
    await later();
    expect(calls).toBe(1);
    expect(restarted.current(persona)).toEqual(good);
    // Other text is another hash: the friendly set until its own are made.
    expect(restarted.current({ style: "custom", custom: "A pirate." })).toBe(FRIENDLY_FILLERS);
  });

  it("fall back to the friendly set when the model fails or breaks a rule, and are not retried at once", async () => {
    let calls = 0;
    let now = 1_000;
    const bad = new VoiceFillers(
      tmp(),
      async () => {
        calls += 1;
        return { wait: ["http://x.test now"], still: good.still };
      },
      undefined,
      () => now,
    );
    bad.refresh(persona);
    await later();
    expect(bad.current(persona)).toBe(FRIENDLY_FILLERS);
    bad.refresh(persona);
    await later();
    expect(calls).toBe(1);
    now += 6 * 60_000;
    bad.refresh(persona);
    await later();
    expect(calls).toBe(2);

    const throwing = new VoiceFillers(tmp(), async () => {
      throw new Error("no claude");
    });
    throwing.refresh(persona);
    await later();
    expect(throwing.current(persona)).toBe(FRIENDLY_FILLERS);
    expect(await generateFillers(async () => "not an object", "x")).toBeNull();
  });
});
