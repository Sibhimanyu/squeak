import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { DEFAULT_HOLD, VoiceSettingsStore } from "./settings.js";
import { VoiceFavoritesStore } from "./favorites.js";

describe("VoiceSettingsStore", () => {
  it("saves privately, reloads, and keeps the old value on a refused change", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-settings-"));
    const file = path.join(dir, "voice-settings.json");
    const store = new VoiceSettingsStore(file);
    expect(store.settings.callee).toBeNull();
    expect(store.apply({ callee: "202" })).toEqual({ ok: true, settings: { callee: "202" } });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(new VoiceSettingsStore(file).settings.callee).toBe("202");
    expect(store.apply({ callee: "9" }).ok).toBe(false);
    expect(store.settings.callee).toBe("202");
    fs.rmSync(dir, { recursive: true });
  });

  it("ignores a hand-edited file with a bad value", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-settings-"));
    const file = path.join(dir, "voice-settings.json");
    fs.writeFileSync(file, '{"callee":"+1555"}');
    expect(new VoiceSettingsStore(file).settings.callee).toBeNull();
    fs.rmSync(dir, { recursive: true });
  });
});

describe("pause calls", () => {
  const at = new Date(2026, 9, 30, 15, 40).getTime();
  const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "voice-pause-")), "voice-settings.json");

  it("persists a pause beside the callee, resumes, and refuses a bad choice", () => {
    const f = file();
    const store = new VoiceSettingsStore(f, () => at);
    store.apply({ callee: "202" });
    expect(store.apply({ pause: "4h" })).toEqual({
      ok: true,
      settings: { callee: "202", pause: { until: at + 4 * 3_600_000 } },
    });
    expect(new VoiceSettingsStore(f, () => at).pause()).toEqual({ until: at + 4 * 3_600_000 });
    expect(store.apply({ callee: "303" })).toMatchObject({
      ok: true,
      settings: { pause: { until: at + 4 * 3_600_000 } },
    });
    expect(store.apply({ pause: "forever" })).toMatchObject({ ok: true });
    expect(store.pause()).toEqual({ until: null });
    expect(store.apply({ pause: "bogus" }).ok).toBe(false);
    expect(store.pause()).toEqual({ until: null });
    expect(store.apply({ pause: "resume" })).toEqual({ ok: true, settings: { callee: "303" } });
    expect(store.pause()).toBeNull();
    expect(JSON.parse(fs.readFileSync(f, "utf8"))).toEqual({ callee: "303" });
  });
});

describe("hold settings", () => {
  it("defaults for an old file, saves a change, merges the next and keeps it across other changes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-settings-"));
    const file = path.join(dir, "voice-settings.json");
    fs.writeFileSync(file, JSON.stringify({ callee: "101" }));
    const store = new VoiceSettingsStore(file);
    expect(store.hold()).toEqual(DEFAULT_HOLD);
    expect(store.apply({ hold: { graceSeconds: 60 } }).ok).toBe(true);
    expect(store.apply({ hold: { sawItAwayAfterSeconds: 300 } }).ok).toBe(true);
    expect(store.apply({ persona: { style: "friendly" } }).ok).toBe(true);
    expect(store.apply({ pause: "1h" }).ok).toBe(true);
    expect(store.apply({ callee: "102" }).ok).toBe(true);
    const wanted = { ...DEFAULT_HOLD, graceSeconds: 60, sawItAwayAfterSeconds: 300 };
    expect(store.hold()).toEqual(wanted);
    expect(new VoiceSettingsStore(file).hold()).toEqual(wanted);
    expect(new VoiceSettingsStore(file).settings.persona).toEqual({ style: "friendly" });
    expect(new VoiceSettingsStore(file).pause()).not.toBeNull();
    const refused = store.apply({ hold: { graceSeconds: 5 } });
    expect(refused.ok).toBe(false);
    expect(store.hold()).toEqual(wanted);
  });
});

describe("call-in flags and favorites persistence", () => {
  it("saves flags, survives other changes and a restart, and refuses a bad request without changing anything", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "voice-settings-")), "voice-settings.json");
    const store = new VoiceSettingsStore(file);
    expect(store.apply({ offerWaitingChat: true }).ok).toBe(true);
    expect(store.apply({ menusByVoice: false }).ok).toBe(true);
    expect(store.apply({ callee: "103" }).ok).toBe(true);
    expect(store.apply({ offerWaitingChat: "yes" }).ok).toBe(false);
    expect(store.apply({ offerWaitingChat: true, menusByVoice: true }).ok).toBe(false);
    const again = new VoiceSettingsStore(file);
    expect(again.offerWaitingChat()).toBe(true);
    expect(again.menusByVoice()).toBe(false);
    expect(again.settings.callee).toBe("103");
  });

  it("persists favorites 0600, sorted, and replaces them on the next apply", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fav-")), "voice-favorites.json");
    const store = new VoiceFavoritesStore(file, (k) => (k === "w2" ? "blume · hub" : null));
    expect(
      store.apply({
        favorites: [
          { n: 3, workspace: "w2" },
          { n: 1, workspace: "/a/b/squeak" },
        ],
      }),
    ).toMatchObject({ ok: true });
    expect(store.list()).toEqual([
      { n: 1, workspace: "/a/b/squeak", label: "squeak" },
      { n: 3, workspace: "w2", label: "blume · hub" },
    ]);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    store.apply({ favorites: [] });
    expect(new VoiceFavoritesStore(file).list()).toEqual([]);
  });
});
