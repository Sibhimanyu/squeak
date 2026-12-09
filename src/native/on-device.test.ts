import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocalSimilarity, type DeciderModelInput, type DeciderModelPort } from "./decider.js";
import {
  OnDeviceDecider,
  OnDeviceSimilarity,
  createDecider,
  onDeviceTitleCall,
  resolveDeciderHelper,
  runHelper,
} from "./on-device.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "on-device-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
// Child I/O stays real, but only the timeout test advances the deadline.
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

/** A fake helper: a shell script that logs its stdin and prints `reply` (or sleeps first). */
function fake(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}
const embedHelper = fake("embed-ok", `cat >/dev/null; echo '{"ok":true,"similarities":[0.9,0.1]}'`);
const unavailableHelper = fake(
  "off",
  `cat >/dev/null; echo '{"ok":false,"unavailable":true,"reason":"Apple Intelligence is off"}'`,
);
const decideHelper = fake("decide-ok", `cat >/dev/null; echo '{"ok":true,"choice":"2"}'`);
const garbageHelper = fake("garbage", `cat >/dev/null; echo 'not json'`);
const writeHelper = fake("write-ok", `cat >/dev/null; echo '{"ok":true,"text":"Zoom review fixes"}'`);

function recordRequest(name: string) {
  const request = path.join(dir, `${name}.json`);
  return {
    helper: fake(name, `cat > "${request}"; echo '{"ok":true,"choice":"hatch"}'`),
    read: () => JSON.parse(fs.readFileSync(request, "utf8")) as Record<string, unknown>,
  };
}

const input: DeciderModelInput = {
  task: "fix the toolbar icon",
  ducks: [
    { duckId: "a", name: "Ada", summary: "Did: icons" },
    { duckId: "b", name: "Bo", summary: "Did: toolbar" },
  ],
};

class Recorder implements DeciderModelPort {
  calls = 0;
  constructor(private readonly answer: Awaited<ReturnType<DeciderModelPort["choose"]>> = { kind: "hatch" }) {}
  async choose(): Promise<Awaited<ReturnType<DeciderModelPort["choose"]>>> {
    this.calls++;
    return this.answer;
  }
}

describe("runHelper", () => {
  it("sends the request on stdin and reads one JSON reply", async () => {
    const { helper, read } = recordRequest("run-helper");
    const r = await runHelper(helper, { op: "decide", prompt: "p", allowed: ["hatch"] }, 3000);
    expect(r).toEqual({ kind: "ok", body: { ok: true, choice: "hatch" } });
    expect(read()).toEqual({ op: "decide", prompt: "p", allowed: ["hatch"] });
  });

  it("times out a hung helper at the requested deadline", async () => {
    const slow = fake("slow", `exec sleep 60`);
    const settled = vi.fn();
    const reply = runHelper(slow, { op: "embed" }, 200).then(settled);
    await vi.advanceTimersByTimeAsync(199);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await reply;
    expect(settled).toHaveBeenCalledWith({ kind: "failed", reason: "timed out" });
  });
});

describe("resolveDeciderHelper", () => {
  it("takes SQUEAK_DECIDER_BIN, then the app bundle, then the support folder; undefined when none is executable", () => {
    expect(resolveDeciderHelper({ env: { SQUEAK_DECIDER_BIN: embedHelper }, dirs: [] })).toBe(embedHelper);
    expect(resolveDeciderHelper({ env: {}, dirs: [path.join(dir, "missing"), dir + "/embed-ok"] })).toBe(embedHelper);
    expect(resolveDeciderHelper({ env: {}, dirs: [path.join(dir, "missing")] })).toBeUndefined();
    // a file that is not executable does not count
    const plain = path.join(dir, "plain");
    fs.writeFileSync(plain, "x", { mode: 0o644 });
    expect(resolveDeciderHelper({ env: {}, dirs: [plain] })).toBeUndefined();
  });
});

describe("OnDeviceSimilarity", () => {
  it("uses the helper's embedding similarities", async () => {
    const s = new OnDeviceSimilarity({ helper: () => embedHelper });
    expect(await s.similarities("task", ["a", "b"])).toEqual([0.9, 0.1]);
  });

  it("falls back to TF-IDF when the helper is missing, unavailable, broken or the wrong length", async () => {
    const want = await new LocalSimilarity().similarities("fix toolbar icon", [
      "toolbar icon spacing",
      "database backup",
    ]);
    for (const helper of [undefined, unavailableHelper, garbageHelper, embedHelper.replace("embed-ok", "nope")]) {
      const s = new OnDeviceSimilarity({ helper: () => helper });
      expect(await s.similarities("fix toolbar icon", ["toolbar icon spacing", "database backup"])).toEqual(want);
    }
    // two similarities for three texts is not an answer
    const three = await new OnDeviceSimilarity({ helper: () => embedHelper }).similarities("fix toolbar icon", [
      "a",
      "b",
      "c",
    ]);
    expect(three).toEqual(await new LocalSimilarity().similarities("fix toolbar icon", ["a", "b", "c"]));
  });
});

describe("OnDeviceDecider", () => {
  it("returns the on-device model's choice (a duck by its number, in the order offered)", async () => {
    const fallback = new Recorder();
    const d = new OnDeviceDecider({ helper: () => decideHelper, fallback });
    expect(await d.choose(input)).toEqual({ kind: "duck", duckId: "b" });
    expect(fallback.calls).toBe(0);
  });

  it("falls back to Haiku when the helper is missing, unavailable, broken or switched off", async () => {
    for (const [helper, enabled] of [
      [undefined, true],
      [unavailableHelper, true],
      [garbageHelper, true],
      [decideHelper, false],
    ] as const) {
      const fallback = new Recorder({ kind: "wait" });
      const d = new OnDeviceDecider({ helper: () => helper, enabled: () => enabled, fallback });
      expect(await d.choose(input)).toEqual({ kind: "wait" });
      expect(fallback.calls).toBe(1);
    }
  });
});

describe("createDecider", () => {
  const ducks = [
    {
      id: "d1",
      name: "Ada",
      open: true as const,
      busy: false,
      contextPercent: 10,
      tasks: ["toolbar icon spacing"],
      touched: [],
    },
  ];

  it("on-device: embeds through the helper", async () => {
    // the helper rates the one text 0.9, so the Task goes to the Duck
    const one = fake("embed-one", `cat >/dev/null; echo '{"ok":true,"similarities":[0.9]}'`);
    const decider = createDecider({ setting: () => "on-device", helper: () => one, haiku: new Recorder() });
    expect((await decider.decide("unrelated words here", ducks)).kind).toBe("duck");
  });
});

describe("onDeviceTitleCall", () => {
  it("uses the Mac's own model when available and falls back to Haiku when missing, unavailable, or set to haiku", async () => {
    const req = { prompt: "p", system: "s", signal: new AbortController().signal };
    const haiku = vi.fn(async () => "From Haiku");
    expect(
      await onDeviceTitleCall({ setting: () => "on-device", helper: () => writeHelper, fallback: haiku })(req),
    ).toBe("Zoom review fixes");
    expect(haiku).not.toHaveBeenCalled();

    for (const [setting, helper] of [
      ["on-device", undefined],
      ["on-device", unavailableHelper],
      ["haiku", writeHelper],
    ] as const) {
      const fallback = vi.fn(async () => "From Haiku");
      expect(
        await onDeviceTitleCall({ setting: () => setting, helper: () => helper, fallback })(req),
      ).toBe("From Haiku");
      expect(fallback).toHaveBeenCalledTimes(1);
    }
  });
});
