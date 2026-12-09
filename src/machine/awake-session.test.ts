import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CAFFEINATE_GRACE_MS, Caffeinator } from "./caffeinate.js";
import { HeatGovernor, type HeatSystem, HOT_END_MS, parseProcesses } from "./heat.js";
import type { PowerReading } from "./power-monitor.js";
import {
  applyAwakeAction,
  AwakeSession,
  CLOCK_CHECK_MS,
  MAX_AWAKE_MINUTES,
  RESTORE_RETRY_MS,
} from "./awake-session.js";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(file?: string) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-19T10:00:00Z"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-awake-session-"));
  dirs.push(dir);
  const holds: boolean[] = [];
  const changes = vi.fn();
  const sessionPath = file ?? path.join(dir, "keep-awake.json");
  const make = () => new AwakeSession({ path: sessionPath, hold: (on) => holds.push(on), onChange: changes });
  return { session: make(), make, holds, changes, sessionPath };
}

describe("AwakeSession", () => {
  it("a timed session holds the Mac awake and lets go at its end", () => {
    const t = setup();
    const state = t.session.start(60);
    expect(state.until).toBe("2026-10-19T11:00:00.000Z");
    expect(t.holds).toEqual([true]);
    vi.advanceTimersByTime(59 * 60_000);
    expect(t.session.active).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(t.session.active).toBe(false);
    expect(t.holds).toEqual([true, false]);
    expect(JSON.parse(fs.readFileSync(t.sessionPath, "utf8"))).toEqual({ session: null });
  });

  it("adding time moves the end, and never past a week from now", () => {
    const t = setup();
    t.session.start(30);
    expect(t.session.extend(60)?.until).toBe("2026-10-19T11:30:00.000Z");
    vi.advanceTimersByTime(80 * 60_000);
    expect(t.session.active).toBe(true);
    vi.advanceTimersByTime(10 * 60_000);
    expect(t.session.active).toBe(false);
    t.session.start(60);
    const capped = t.session.extend(MAX_AWAKE_MINUTES)!;
    expect(Date.parse(capped.until!) - Date.now()).toBe(MAX_AWAKE_MINUTES * 60_000);
    expect(setup().session.extend(10)).toBeNull();
  });

  it("a restart resumes the saved session, but not one whose end has passed", () => {
    const t = setup();
    t.session.start(60);
    t.session.stop();
    const resumed = t.make();
    resumed.restore();
    expect(resumed.state?.until).toBe("2026-10-19T11:00:00.000Z");
    resumed.stop();

    vi.setSystemTime(new Date("2026-10-19T12:00:00Z"));
    const late = t.make();
    late.restore();
    expect(late.active).toBe(false);
    expect(JSON.parse(fs.readFileSync(t.sessionPath, "utf8"))).toEqual({ session: null });
  });
});

describe("AwakeSession with the lid closed", () => {
  function lidSetup(options: { failDisable?: string; rule?: boolean; userLowPower?: boolean; foreign?: boolean } = {}) {
    const t = setup();
    const calls: string[] = [];
    let restoreWorks = true;
    let bit: boolean | null = true;
    const warnings: string[] = [];
    const lid = {
      ruleInstalled: vi.fn(async () => options.rule ?? true),
      sleepDisabled: vi.fn(async () => bit),
      disableSleep: vi.fn(async () => {
        calls.push("disable");
        if (options.failDisable) throw new Error(options.failDisable);
      }),
      restoreSleep: vi.fn(async () => {
        calls.push(restoreWorks ? "restore" : "restore-failed");
        return restoreWorks;
      }),
      recover: vi.fn(async (owns: boolean) => {
        calls.push(`recover:${owns}`);
        return { foreignDisable: Boolean(options.foreign) };
      }),
      lowPowerOn: vi.fn(async () => {
        calls.push("lowPowerOn");
        return !options.userLowPower;
      }),
      lowPowerOff: vi.fn(async () => {
        calls.push("lowPowerOff");
      }),
      updateUntil: vi.fn((until: number | null) => {
        calls.push(`until:${until}`);
      }),
    };
    const make = () =>
      new AwakeSession({
        path: t.sessionPath,
        hold: () => undefined,
        lid,
        onChange: t.changes,
        onWarning: (text) => warnings.push(text),
      });
    return {
      ...t,
      lid,
      calls,
      warnings,
      session: make(),
      make,
      restoreWorks: (value: boolean) => (restoreWorks = value),
      bit: (value: boolean | null) => (bit = value),
    };
  }

  it("disables sleep for a lid session and restores it at the end", async () => {
    const t = lidSetup();
    await t.session.refreshLidRule();
    const started = applyAwakeAction(t.session, { kind: "start", minutes: 60, lid: true });
    expect(started).toMatchObject({ ok: true });
    await t.session.lidSettled();
    expect(t.session.state).toMatchObject({ lid: true, lidStatus: "on" });
    vi.advanceTimersByTime(60 * 60_000);
    await t.session.lidSettled();
    expect(t.calls).toEqual(["disable", `until:${Date.now()}`, "restore"]);
  });

  it("a timed session ends by the wall clock even when its timer slept through the end", async () => {
    const t = lidSetup();
    await t.session.refreshLidRule();
    t.session.start(10, { lid: true });
    await t.session.lidSettled();
    // The Mac slept 20 minutes: the clock moved, the timer did not.
    vi.setSystemTime(Date.now() + 20 * 60_000);
    expect(t.session.active).toBe(true);
    await vi.advanceTimersByTimeAsync(CLOCK_CHECK_MS);
    await t.session.lidSettled();
    expect(t.session.active).toBe(false);
    expect(t.calls.at(-1)).toBe("restore");
    expect(t.session.lastEnd?.reason).toBe("expired");
  });

  it("a restore that fails is said, warned once, and retried until it works", async () => {
    const t = lidSetup();
    await t.session.refreshLidRule();
    t.session.start(60, { lid: true });
    await t.session.lidSettled();
    t.restoreWorks(false);
    t.session.end();
    await t.session.lidSettled();
    expect(t.session.state).toBeNull();
    expect(t.session.sleepProblem).toMatch(/could not turn sleep back on.*sudo pmset -a disablesleep 0/);
    await vi.advanceTimersByTimeAsync(RESTORE_RETRY_MS);
    await t.session.lidSettled();
    expect(t.calls.filter((call) => call.startsWith("restore"))).toEqual(["restore-failed", "restore-failed"]);
    expect(t.warnings).toHaveLength(1);
    t.restoreWorks(true);
    await vi.advanceTimersByTimeAsync(RESTORE_RETRY_MS);
    await t.session.lidSettled();
    expect(t.session.sleepProblem).toBeNull();
    await vi.advanceTimersByTimeAsync(RESTORE_RETRY_MS * 3);
    expect(t.calls.filter((call) => call.startsWith("restore"))).toHaveLength(3);
  });

  it("sleep turned back on mid-session marks the lid failed and says so", async () => {
    const t = lidSetup();
    await t.session.refreshLidRule();
    t.session.start(60, { lid: true });
    await t.session.lidSettled();
    await t.session.verifyLid();
    expect(t.session.state?.lidStatus).toBe("on");
    t.bit(null);
    await t.session.verifyLid();
    expect(t.session.state?.lidStatus).toBe("on");
    t.bit(false);
    await t.session.verifyLid();
    expect(t.session.state).toMatchObject({
      lidStatus: "failed",
      lidProblem: expect.stringMatching(/turned sleep back on/),
    });
    expect(t.warnings).toEqual([expect.stringMatching(/turned sleep back on/)]);
    // Still restored (and the journal cleared) at the end.
    t.session.end();
    await t.session.lidSettled();
    expect(t.calls.at(-1)).toBe("restore");
  });

  it("refuses a lid session with no end, or before the rule is installed", async () => {
    const t = lidSetup({ rule: false });
    await t.session.refreshLidRule();
    expect(applyAwakeAction(t.session, { kind: "start", minutes: null, lid: true })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/end time/),
    });
    expect(applyAwakeAction(t.session, { kind: "start", minutes: 60, lid: true })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/setting up/),
    });
    expect(t.session.active).toBe(false);
    expect(t.lid.disableSleep).not.toHaveBeenCalled();
  });

  it("a session without the lid replacing a lid session restores sleep", async () => {
    const t = lidSetup();
    await t.session.refreshLidRule();
    t.session.start(60, { lid: true });
    await t.session.lidSettled();
    t.session.start(30);
    await t.session.lidSettled();
    expect(t.calls).toEqual(["disable", `until:${Date.now()}`, "restore"]);
    expect(t.session.state).toMatchObject({ lid: false, lidStatus: "off" });
  });

  it("stopping Squeak restores sleep but keeps the session, and the next start disables it again", async () => {
    const t = lidSetup();
    await t.session.refreshLidRule();
    t.session.start(60, { lid: true });
    await t.session.lidSettled();
    await t.session.stop();
    expect(t.calls).toEqual(["disable", "restore"]);
    const next = t.make();
    await next.restore();
    expect(next.state).toMatchObject({ lid: true, lidStatus: "on" });
    expect(t.calls).toEqual(["disable", "restore", "recover:true", "disable"]);
    await next.stop();
  });
});

describe("AwakeSession safety rules", () => {
  const reading = (fields: Partial<PowerReading>): PowerReading => ({
    onBattery: true,
    percent: 80,
    thermal: 0,
    lowPower: false,
    ...fields,
  });

  function safetySetup(options: { userLowPower?: boolean; rule?: boolean } = {}) {
    const t = setup();
    const calls: string[] = [];
    const lid = {
      ruleInstalled: vi.fn(async () => options.rule ?? true),
      sleepDisabled: vi.fn(async () => true),
      disableSleep: vi.fn(async () => undefined),
      restoreSleep: vi.fn(async () => true),
      recover: vi.fn(async () => undefined),
      lowPowerOn: vi.fn(async () => {
        calls.push("lowPowerOn");
        return !options.userLowPower;
      }),
      lowPowerOff: vi.fn(async () => {
        calls.push("lowPowerOff");
      }),
      updateUntil: vi.fn(),
    };
    const session = new AwakeSession({ path: t.sessionPath, hold: () => undefined, lid, onChange: t.changes });
    return { session, calls };
  }

  it("a low battery turns Low Power Mode on, and it goes off again when the session ends", async () => {
    const t = safetySetup();
    await t.session.refreshLidRule();
    t.session.start(120);
    await t.session.checkSafety(reading({ percent: 38 }));
    expect(t.session.state).toMatchObject({ lowPower: true, safety: "Battery at 38%" });
    t.session.end();
    await t.session.lidSettled();
    expect(t.calls).toEqual(["lowPowerOn", "lowPowerOff"]);
  });

  it("a flat battery ends the session and says why", async () => {
    const t = safetySetup();
    await t.session.refreshLidRule();
    t.session.start(120, { lid: true });
    await t.session.checkSafety(reading({ percent: 9 }));
    expect(t.session.active).toBe(false);
    expect(t.session.lastEnd).toMatchObject({ reason: "battery", why: "Battery at 9%" });
  });

  it("a critically hot Mac ends it; a hot one gets Low Power Mode", async () => {
    const t = safetySetup();
    await t.session.refreshLidRule();
    t.session.start(120);
    await t.session.checkSafety(reading({ onBattery: false, percent: 100, thermal: 2 }));
    expect(t.session.state).toMatchObject({ lowPower: true, safety: "Your Mac is running hot" });
    await t.session.checkSafety(reading({ onBattery: false, percent: 100, thermal: 3 }));
    expect(t.session.lastEnd).toMatchObject({ reason: "heat" });
  });

  it("heat.ts's warm Mac gets Low Power Mode and its line, until it cools or the session ends", async () => {
    const t = safetySetup();
    await t.session.refreshLidRule();
    t.session.start(120);
    await t.session.setHeat(true, "Running warm · battery 41°C");
    expect(t.session.state).toMatchObject({ lowPower: true, safety: "Running warm · battery 41°C" });
    await t.session.setHeat(true, "Running warm · battery 42°C");
    expect(t.session.state?.safety).toBe("Running warm · battery 42°C");
    await t.session.setHeat(false, null);
    expect(t.session.state).toMatchObject({ lowPower: false });
    expect(t.session.state).not.toHaveProperty("safety");
    await t.session.setHeat(true, "Running warm · battery 41°C");
    t.session.end("heat", "Your Mac stayed hot");
    await t.session.lidSettled();
    expect(t.calls).toEqual(["lowPowerOn", "lowPowerOff", "lowPowerOn", "lowPowerOff"]);
    expect(t.session.lastEnd).toMatchObject({ reason: "heat", why: "Your Mac stayed hot" });
  });

  it("never turns off Low Power Mode the user had on", async () => {
    const t = safetySetup({ userLowPower: true });
    await t.session.refreshLidRule();
    t.session.start(120);
    await t.session.checkSafety(reading({ percent: 30 }));
    t.session.end();
    await t.session.lidSettled();
    expect(t.calls).toEqual(["lowPowerOn"]);
  });

  it("without the sudoers rule, still ends on a flat battery but leaves Low Power Mode alone", async () => {
    const t = safetySetup({ rule: false });
    await t.session.refreshLidRule();
    t.session.start(120);
    await t.session.checkSafety(reading({ percent: 30 }));
    expect(t.calls).toEqual([]);
    await t.session.checkSafety(reading({ percent: 5 }));
    expect(t.session.lastEnd?.reason).toBe("battery");
  });

  it("a battery that cannot be read twice in a row on battery ends the session", async () => {
    const t = safetySetup();
    t.session.start(120);
    await t.session.checkSafety(reading({ percent: 70 }));
    await t.session.checkSafety(reading({ percent: null }));
    expect(t.session.active).toBe(true);
    await t.session.checkSafety(reading({ percent: 69 }));
    await t.session.checkSafety(reading({ percent: null, onBattery: null }));
    expect(t.session.active).toBe(true);
    await t.session.checkSafety(reading({ percent: null, onBattery: null }));
    expect(t.session.active).toBe(false);
    expect(t.session.lastEnd).toMatchObject({ reason: "battery", why: expect.stringMatching(/could not be read/) });
  });

  it("an unreadable battery is no reason on AC or on a Mac without one", async () => {
    const plugged = safetySetup();
    plugged.session.start(120);
    await plugged.session.checkSafety(reading({ percent: 70 }));
    for (let i = 0; i < 3; i++) await plugged.session.checkSafety(reading({ percent: null, onBattery: false }));
    expect(plugged.session.active).toBe(true);
    const desktop = safetySetup();
    desktop.session.start(120);
    for (let i = 0; i < 3; i++) {
      await desktop.session.checkSafety(reading({ percent: null, onBattery: null, hasBattery: false }));
    }
    expect(desktop.session.active).toBe(true);
  });
});

function caffeinateSetup() {
  const children: Array<EventEmitter & { kill: ReturnType<typeof vi.fn>; pid: number }> = [];
  const spawn = vi.fn<(command: string, args: string[]) => EventEmitter>(() => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn(), pid: 4242 });
    children.push(child);
    return child;
  });
  // A fake child: only `on`, `kill` and `pid` are used.
  const caffeinator = new Caffeinator(spawn as never, 777);
  const snapshot = (...states: string[]) => ({ active: states.map((state) => ({ state })) }) as never;
  return { caffeinator, spawn, children, snapshot };
}

describe("Caffeinator", () => {
  it("lets go only after the grace period, and a new turn inside it keeps the same hold", () => {
    vi.useFakeTimers();
    const t = caffeinateSetup();
    t.caffeinator.update(t.snapshot("working"));
    t.caffeinator.update(t.snapshot("finished"));
    vi.advanceTimersByTime(CAFFEINATE_GRACE_MS - 1_000);
    t.caffeinator.update(t.snapshot("working"));
    vi.advanceTimersByTime(CAFFEINATE_GRACE_MS * 2);
    expect(t.children[0]!.kill).not.toHaveBeenCalled();
    t.caffeinator.update(t.snapshot());
    vi.advanceTimersByTime(CAFFEINATE_GRACE_MS);
    expect(t.children[0]!.kill).toHaveBeenCalledTimes(1);
    expect(t.caffeinator.active).toBe(false);
    expect(t.spawn).toHaveBeenCalledTimes(1);
  });

  it("holds again if caffeinate exits on its own", () => {
    const t = caffeinateSetup();
    t.caffeinator.update(t.snapshot("working"));
    t.children[0]!.emit("exit", 0);
    expect(t.caffeinator.active).toBe(false);
    t.caffeinator.update(t.snapshot("working"));
    expect(t.spawn).toHaveBeenCalledTimes(2);
  });
});

const HEAT_PS = [
  "  100     1 Fri Oct 23 15:22:45 2026     /Applications/Conductor.app/Contents/MacOS/Conductor",
  "  200   100 Fri Oct 23 15:22:46 2026     /Users/me/Library/Application Support/com.conductor.app/agent-binaries/claude/2.1.300/claude",
  "  300   200 Fri Oct 23 15:30:00 2026     /bin/zsh",
  "  301   300 Fri Oct  3 15:30:01 2026     /usr/bin/swift-build",
  "  400     1 Fri Oct 23 06:22:01 2026     /Users/me/.codex/bin/codex",
  "  500     1 Fri Oct 23 06:22:01 2026     /Applications/Safari.app/Contents/MacOS/Safari",
].join("\n");

/** A Mac whose temperatures the test sets. */
function fakeHeatMac(options: { fanControl?: boolean; fansWork?: boolean } = {}) {
  const calls: string[] = [];
  let die: number | null = 60;
  let rows = parseProcesses(HEAT_PS);
  const system: HeatSystem = {
    read: async () => ({ die, fans: [{ rpm: 2300, min: 2300, max: 7800, manual: false }] }),
    fanControl: async () => options.fanControl !== false,
    setFans: async (mode) => {
      calls.push(`fans ${mode}`);
      return options.fansWork !== false;
    },
    processes: async () => rows,
    slow: async (pid, on) => {
      calls.push(`${on ? "slow" : "unslow"} ${pid}`);
      return true;
    },
  };
  return {
    system,
    calls,
    setDie: (value: number | null) => {
      die = value;
    },
    setRows: (text: string) => {
      rows = parseProcesses(text);
    },
  };
}

function heatGovernor(mac: ReturnType<typeof fakeHeatMac>, clock = { now: 1_000_000 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heat-"));
  dirs.push(dir);
  const journalPath = path.join(dir, "heat-journal.json");
  const setLowPower = vi.fn();
  const end = vi.fn();
  const notify = vi.fn();
  const heat = new HeatGovernor({
    system: mac.system,
    journalPath,
    setLowPower,
    end,
    notify,
    now: () => clock.now,
    selfPid: 999,
  });
  return { heat, journalPath, setLowPower, end, notify, clock };
}

const heatLooks = async (
  heat: HeatGovernor,
  n: number,
  input: { battery: number | null; lidClosed: boolean | null },
) => {
  for (let i = 0; i < n; i += 1) await heat.check(input, true);
};

describe("HeatGovernor", () => {
  it("makes less heat when warm, journalled, and undoes it all once cool", async () => {
    const mac = fakeHeatMac();
    const { heat, journalPath, setLowPower } = heatGovernor(mac);
    await heatLooks(heat, 1, { battery: 41, lidClosed: true });
    expect(mac.calls).toEqual([]);
    await heatLooks(heat, 1, { battery: 41, lidClosed: true });
    expect(mac.calls).toEqual(["slow 200", "slow 300", "slow 301", "slow 400", "fans max"]);
    expect(setLowPower).toHaveBeenLastCalledWith(
      true,
      "Running warm · chip 60°C, battery 41°C · fans on full · agents slowed",
    );
    expect(JSON.parse(fs.readFileSync(journalPath, "utf8"))).toMatchObject({ fansMax: true });
    expect(heat.state).toMatchObject({ level: "warm", fansMax: true, slowed: 4 });
    // A build started while warm is slowed on the next look.
    mac.setRows(`${HEAT_PS}\n  302   300 Fri Oct 23 15:40:00 2026     /usr/bin/clang`);
    await heatLooks(heat, 1, { battery: 39, lidClosed: true });
    expect(mac.calls.at(-1)).toBe("slow 302");
    // Between the two lines nothing changes; a minute under them, everything is undone.
    await heatLooks(heat, 3, { battery: 36, lidClosed: true });
    expect(heat.state.level).toBe("warm");
    await heatLooks(heat, 1, { battery: 36, lidClosed: true });
    expect(heat.state).toMatchObject({ level: "ok", fansMax: false, slowed: 0 });
    expect(mac.calls.slice(-6)).toEqual([
      "unslow 200",
      "unslow 300",
      "unslow 301",
      "unslow 400",
      "unslow 302",
      "fans auto",
    ]);
    expect(setLowPower).toHaveBeenLastCalledWith(false, null);
    expect(fs.existsSync(journalPath)).toBe(false);
  });

  it("says a hot Mac at once, and lets it sleep after two minutes of it", async () => {
    const mac = fakeHeatMac();
    const { heat, notify, end, clock } = heatGovernor(mac);
    await heatLooks(heat, 2, { battery: 46, lidClosed: true });
    expect(heat.state.level).toBe("hot");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain("battery 46°C");
    clock.now += HOT_END_MS - 1;
    await heatLooks(heat, 1, { battery: 46, lidClosed: true });
    expect(end).not.toHaveBeenCalled();
    clock.now += 1;
    await heatLooks(heat, 1, { battery: 46, lidClosed: true });
    expect(end).toHaveBeenCalledWith("Your Mac stayed hot (chip 60°C, battery 46°C)");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(heat.state).toMatchObject({ level: "ok", fansMax: false, slowed: 0 });
  });
});
