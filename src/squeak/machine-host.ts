// The Mac's awake / heat / hotspot / lid / energy / screen-hold group, moved out of SqueakApp (05.12c). Slice 05.13
// moves it into src/machine/. `app.ts` hands it what it needs and calls start, stopSteps and the apply methods.
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import process from "node:process";
import type { AddonHost } from "../addon-host.js";
import { Caffeinator } from "../machine/caffeinate.js";
import { applyAwakeAction, type AwakeEnd, AwakeSession, readAwakeAction } from "../machine/awake-session.js";
import { LidSleepGuard } from "../machine/lid-sleep.js";
import { ensureBackstop } from "../machine/awake-backstop.js";
import { awakeRules, readPower, type PowerReading } from "../machine/power-monitor.js";
import { LidActions, readOpenSettings, readSettings as readLidActionSettings } from "../machine/lid-actions.js";
import { HOTSPOT_PHONE_RECENT_MS, HotspotFailover, macHotspotSystem, readHotspotRequest } from "../machine/hotspot.js";
import { HEAT_CHECK_MS, HeatGovernor, macHeatSystem } from "../machine/heat.js";
import { MacControls, macControlsSystem } from "../machine/mac-controls.js";
import { macTabsSystem, WindowTabs } from "../fleet/window-tabs.js";
import { PowerMode, powerSystem } from "../machine/power-mode.js";
import type { AwakeView } from "../fleet/runtime.js";
import type { FleetMonitor } from "../fleet/fleet-monitor.js";
import { logger } from "../utils/logger.js";
import type { SqueakConfig } from "./config.js";
import type { StopStep } from "./shutdown.js";
import type { SqueakMachine } from "./machine.js";

/** What the group takes from the app: the config, the add-ons' front apps, and how to reach the surfaces. */
export interface MachineHostDeps {
  config: SqueakConfig;
  /** The Mac-changing calls; production leaves every one at its real default (squeak/machine.ts). */
  effects?: SqueakMachine;
  addons: Pick<AddonHost, "frontApps">;
  /** Something the phone shows changed. */
  changed(): void;
  /** A one-off note to every channel the owner hears from Squeak on. */
  announce(text: string): void;
  /** An agent is working now (the hotspot's reason to want the Mac reachable). */
  workingChat(): boolean;
  phoneSeenWithin(ms: number): boolean;
  /** A phone has the controls page open on the direct path (polled live). */
  phoneLive(): boolean;
  phoneOpen(): boolean;
}

export class MachineHost {
  readonly caffeinator: Caffeinator;
  readonly hotspot: HotspotFailover;
  readonly awake: AwakeSession;
  readonly lidActions: LidActions;
  readonly heat: HeatGovernor;
  readonly controls: MacControls;
  readonly energy: PowerMode;
  private lidRuleTimer: NodeJS.Timeout | null = null;
  private safetyTimer: NodeJS.Timeout | null = null;
  private heatTimer: NodeJS.Timeout | null = null;
  private liveControlsTimer: NodeJS.Timeout | null = null;
  private power: PowerReading | null = null;
  private unwatchCaffeinate: (() => void) | null = null;

  constructor(private readonly deps: MachineHostDeps) {
    const { config } = deps;
    const machine = deps.effects ?? {};
    this.caffeinator = new Caffeinator(machine.caffeinateSpawn);
    const lidGuard = new LidSleepGuard({
      journalPath: path.join(config.supportDir, "lid-journal.json"),
      ...(machine.lidSleepRun ? { run: machine.lidSleepRun } : {}),
      // High Power picked on the phone: heat and safety rules go back to it, not to battery's switch.
      powerPick: () => this.energy.pick,
    });
    this.energy = new PowerMode({
      file: path.join(config.supportDir, "power-mode.json"),
      system: machine.power ?? powerSystem(),
      override: lidGuard,
      onChange: () => deps.changed(),
    });
    this.awake = new AwakeSession({
      path: path.join(config.supportDir, "keep-awake.json"),
      hold: (on) => this.caffeinator.setKeepAwake(on),
      lid: lidGuard,
      onChange: () => {
        deps.changed();
        // A session starting or ending changes which mode's actions apply; no need to wait for the poll.
        void this.lidActions?.check();
      },
      onEnd: (end) => this.announceAwakeEnd(end),
      // Sleep left disabled (a failed restore, another tool's disable, a bit put back mid-session).
      onWarning: (text) => deps.announce(text),
    });
    this.hotspot = new HotspotFailover({
      settingsPath: path.join(config.supportDir, "hotspot.json"),
      system: machine.hotspot ?? macHotspotSystem(config.handsAppPath),
      // An awake session, an agent at work, or a phone that looked at this Mac lately: the times a lost connection
      // costs something. A phone that was just here is the one that will want to reach it again.
      wanted: () => this.awake.active || deps.workingChat() || deps.phoneSeenWithin(HOTSPOT_PHONE_RECENT_MS),
      onChange: () => deps.changed(),
      notify: (text) => deps.announce(text),
    });
    this.heat = new HeatGovernor({
      // The Mac app bundles the reader; a hand-built one in the support folder works too.
      system:
        machine.heat ??
        macHeatSystem([
          "/Applications/Squeak.app/Contents/Helpers/squeak-fans",
          path.join(config.supportDir, "squeak-fans"),
        ]),
      journalPath: path.join(config.supportDir, "heat-journal.json"),
      setLowPower: (want, why) => void this.awake.setHeat(want, why),
      end: (why) => this.awake.end("heat", why),
      notify: (text) => deps.announce(text),
      onChange: () => deps.changed(),
    });
    const readers = [
      "/Applications/Squeak.app/Contents/Helpers/squeak-fans",
      path.join(config.supportDir, "squeak-fans"),
    ];
    const appsHelpers = [
      "/Applications/Squeak.app/Contents/Helpers/squeak-apps",
      path.join(config.supportDir, "squeak-apps"),
    ];
    const controlsSystem = machine.controls ?? macControlsSystem(readers, appsHelpers, config.handsAppPath);
    // The front app's tabs: a host app's workspaces and chats from its add-on, any other app's through Squeak Hands.
    const tabs = new WindowTabs(
      macTabsSystem({
        handsAppPath: config.handsAppPath,
        front: async () => {
          const front = (await controlsSystem.running())?.find((app) => app.active);
          return front ? { id: front.id, name: front.name } : null;
        },
        hosts: () => deps.addons.frontApps(),
      }),
    );
    this.controls = new MacControls(controlsSystem, this.heat, () => deps.changed(), this.energy, tabs);
    this.lidActions = new LidActions({
      settingsPath: path.join(config.supportDir, "awake-settings.json"),
      journalPath: path.join(config.supportDir, "lid-actions.json"),
      setLowPowerWanted: (wanted) => void this.awake.setLidLowPower(wanted),
      lidSessionOn: () => this.awake.state?.lidStatus === "on",
      sessionOn: () => this.awake.active,
      holdScreen: (on) => this.holdScreen(on),
      ...(machine.lidActionsRun ? { run: machine.lidActionsRun } : {}),
    });
  }

  /** While the fleet works, a caffeinate hold keeps the Mac from sleeping (`SQUEAK_CAFFEINATE`). */
  watchFleet(monitor: FleetMonitor): void {
    this.unwatchCaffeinate = monitor.onSnapshot((snapshot) => this.caffeinator.update(snapshot));
  }

  /** What /state shows of the group; the app adds the send default it owns. */
  view(sendDefault: NonNullable<AwakeView["sendDefault"]>): AwakeView {
    const { config } = this.deps;
    return {
      state: this.awake.state,
      lidReady: this.awake.lidReady,
      lastEnd: this.awake.lastEnd,
      lidActions: this.lidActions.settings,
      openActions: this.lidActions.openSettings,
      lidClosedNow: this.lidActions.active,
      sleepProblem: this.awake.sleepProblem,
      rules: awakeRules(config.awakeSafety),
      hotspot: this.hotspot.state,
      heat: this.heat.state,
      power: this.energy.state,
      sendDefault,
    };
  }

  /** The phone bridge's awake deps (what it shows of the session and how it changes it). */
  phoneAwake() {
    const { config } = this.deps;
    return {
      state: () => this.awake.state,
      lidReady: () => this.awake.lidReady,
      power: () => (this.power ? phonePower(this.power) : null),
      heat: () => phoneHeat(this.heat, this.awake.active),
      apply: (request: unknown) => this.applyAwake(request),
      lidActions: () => this.lidActions.settings,
      openActions: () => this.lidActions.openSettings,
      rules: () => awakeRules(config.awakeSafety),
      lastEnd: () => this.awake.lastEnd,
      sleepProblem: () => this.awake.sleepProblem,
    };
  }

  /** The phone bridge's Mac controls (volume, brightness, apps, tabs). */
  phoneControls() {
    return {
      state: () => this.controls.state,
      apply: (change: Parameters<MacControls["apply"]>[0]) => this.controls.apply(change),
    };
  }

  /** The phone bridge's hotspot deps. */
  phoneHotspot() {
    return {
      state: () => this.hotspot.state,
      apply: (request: unknown) => this.applyHotspot(request),
    };
  }

  /** Undoes what a previous run left behind and starts the timers (the start sequence's machine half). */
  async start(): Promise<void> {
    // The user's own switch is honoured even with SQUEAK_CAFFEINATE=off: they asked.
    // Undoes what a previous run left behind (sleep disabled, muted, apps paused) before anything else.
    // The session first, so the lid actions can tell a resumed lid session
    // with the lid still shut, and keep what they did rather than undo and redo it.
    await this.awake.restore();
    await this.lidActions.recover();
    await this.heat.recover();
    void this.controls.refresh();
  }

  /** Reads the energy mode, starts the hotspot and lid actions and the timers (after the usage scan is queued). */
  async startWatching(): Promise<void> {
    const { config } = this.deps;
    void this.energy.refresh(true);
    await this.hotspot.start().catch((error: unknown) =>
      logger.warn("hotspot failover failed to start", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    this.lidActions.start();
    void this.refreshLidRule();
    this.lidRuleTimer = setInterval(() => void this.refreshLidRule(), 10 * 60_000);
    this.lidRuleTimer.unref?.();
    // The safety rules read the battery and heat once a minute while a session runs.
    this.safetyTimer = setInterval(() => void this.checkAwakeSafety(), 60_000);
    this.safetyTimer.unref?.();
    // Heat is looked at every 15 s, but acted on only during an awake session.
    this.heatTimer = setInterval(() => void this.checkHeat(), HEAT_CHECK_MS);
    this.heatTimer.unref?.();
    this.liveControlsTimer = setInterval(() => {
      if (this.deps.phoneLive()) void this.controls.refresh();
    }, 2_000);
    this.liveControlsTimer.unref?.();
    if (config.caffeinateOnPower) {
      this.caffeinator.holdOnPower();
    }
  }

  /** Stops the timers and the snapshot hold; the undo steps follow in `stopSteps`. */
  stopTimers(): void {
    this.unwatchCaffeinate?.();
    if (this.lidRuleTimer) clearInterval(this.lidRuleTimer);
    if (this.safetyTimer) clearInterval(this.safetyTimer);
    if (this.heatTimer) clearInterval(this.heatTimer);
    if (this.liveControlsTimer) clearInterval(this.liveControlsTimer);
  }

  /** The undo steps (the Mac's sleep, fans and frozen apps go back), in the order they must run. */
  stopSteps(): StopStep[] {
    return [
      { name: "controls", run: () => this.controls.stop() },
      { name: "heat", run: () => this.heat.stop() },
      { name: "lid-actions", run: () => this.lidActions.stop() },
      { name: "awake", run: () => this.awake.stop() },
      { name: "hotspot", run: () => this.hotspot.stop() },
      { name: "caffeinate", run: () => this.caffeinator.stop() },
    ];
  }

  /** Hotspot failover's one entry: the phone's signed command and the Mac app's control route both end here. */
  async applyHotspot(request: unknown) {
    const parsed = readHotspotRequest(request);
    return parsed
      ? this.hotspot.apply(parsed)
      : { ok: false as const, reason: "Not a hotspot request this Mac understands." };
  }

  /** The lid-open mode's display hold: a `caffeinate -d` child that dies with the daemon, so it cannot outlive it. */
  private screenHold: ChildProcess | null = null;
  private holdScreen(on: boolean): void {
    if (this.deps.effects?.holdScreen) {
      this.deps.effects.holdScreen(on);
      return;
    }
    if (!on) {
      this.screenHold?.kill();
      this.screenHold = null;
      return;
    }
    if (this.screenHold && this.screenHold.exitCode === null) return;
    const child = spawn("/usr/bin/caffeinate", ["-d", "-w", String(process.pid)], { stdio: "ignore" });
    child.on("error", () => {
      if (this.screenHold === child) this.screenHold = null;
    });
    child.unref();
    this.screenHold = child;
  }

  async applyAwake(request: unknown) {
    // What a closed lid does: { action: "lid-actions", settings: { mute: false, ... } }.
    // Lid open's: { action: "lid-actions", mode: "open", settings: { screenOn: true } }.
    if ((request as { action?: unknown } | null)?.action === "lid-actions") {
      const { settings, mode } = request as { settings?: unknown; mode?: unknown };
      if (typeof settings !== "object" || settings === null) {
        return { ok: false as const, reason: "Expected settings." };
      }
      if (mode !== undefined && mode !== "open" && mode !== "closed") {
        return { ok: false as const, reason: "Mode must be open or closed." };
      }
      if (mode === "open") {
        this.lidActions.updateOpenSettings(readOpenSettings({ ...this.lidActions.openSettings, ...settings }));
      } else {
        this.lidActions.updateSettings(readLidActionSettings({ ...this.lidActions.settings, ...settings }));
      }
      return { ok: true as const, state: this.awake.state };
    }
    // The Mac app asks after installing fan control.
    if ((request as { action?: unknown } | null)?.action === "recheck-fans") {
      this.heat.recheckFanControl();
      await this.checkHeat(true);
      return { ok: true as const, state: this.awake.state };
    }
    // The Mac app asks after installing the energy mode rule.
    if ((request as { action?: unknown } | null)?.action === "recheck-power") {
      await this.energy.refresh(true);
      return { ok: true as const, state: this.awake.state };
    }
    // The Mac app asks after installing or removing the lid rule.
    if ((request as { action?: unknown } | null)?.action === "recheck-lid") {
      await this.refreshLidRule();
      return { ok: true as const, state: this.awake.state };
    }
    const action = readAwakeAction(request);
    if (!action) {
      return { ok: false as const, reason: "Not a request to change the awake session." };
    }
    if (action.kind === "start" && action.lid) {
      await this.refreshLidRule();
    }
    const outcome = applyAwakeAction(this.awake, action);
    // A session started on 8% battery should end now, not in a minute.
    if (outcome.ok && action.kind === "start") {
      await this.checkAwakeSafety();
      return { ok: true as const, state: this.awake.state };
    }
    return outcome;
  }

  /** Re-checks the sudoers rule; with it in, makes sure the backstop agent is there too. */
  private async refreshLidRule(): Promise<void> {
    if (!(await this.awake.refreshLidRule())) {
      return;
    }
    const { supportDir } = this.deps.config;
    await ensureBackstop({
      supportDir,
      journalPath: path.join(supportDir, "lid-journal.json"),
      actionsPath: path.join(supportDir, "lid-actions.json"),
      ...(this.deps.effects?.launchctl ? { launchctl: this.deps.effects.launchctl } : {}),
    }).catch((error: unknown) => {
      logger.warn("awake backstop failed", { error: error instanceof Error ? error.message : String(error) });
    });
  }

  /** A session's look at heat; outside one, a look a minute only so surfaces have a reading. */
  private heatLooks = 0;
  private async checkHeat(now = false): Promise<void> {
    // The controls page shows volume and brightness live while a phone looks.
    if (this.deps.phoneOpen()) void this.controls.refresh();
    const active = this.awake.active;
    if (!active && !now && this.heatLooks++ % 4 !== 0) return;
    const power = active ? await (this.deps.effects?.readPower ?? readPower)() : this.power;
    await this.heat.check({ battery: power?.batteryTemp ?? null, lidClosed: power?.lidClosed ?? null }, active);
  }

  private async checkAwakeSafety(): Promise<void> {
    // Home's Mac status strip shows the current energy mode from `/state`.
    // Refresh it with the existing minute power check so a change made in
    // macOS (outside Squeak) does not leave the strip showing an old mode.
    void this.energy.refresh();
    const before = JSON.stringify(this.power && phonePower(this.power));
    this.power = await (this.deps.effects?.readPower ?? readPower)();
    if (JSON.stringify(phonePower(this.power)) !== before) this.deps.changed();
    if (!this.awake.active) {
      return;
    }
    await this.awake.checkSafety(this.power, this.deps.config.awakeSafety);
  }

  /** A safety rule ended a session: say so wherever the owner hears from Squeak. */
  private announceAwakeEnd(end: AwakeEnd): void {
    if (end.reason !== "battery" && end.reason !== "heat") {
      return;
    }
    this.deps.announce(
      `Squeak let your Mac sleep again: ${end.why ?? (end.reason === "heat" ? "it was too hot" : "the battery was low")}.`,
    );
  }
}

/** What the phone shows of the Mac's power: whole percent and watts, so a reading does not republish every minute. */
function phonePower(reading: PowerReading) {
  return {
    percent: reading.percent,
    onBattery: reading.onBattery,
    watts: reading.watts == null ? null : Math.round(reading.watts),
    lidClosed: reading.lidClosed ?? null,
  };
}

/** Heat as the phone shows it, while a session runs: whole degrees, rounded fan speeds. */
function phoneHeat(heat: HeatGovernor, active: boolean) {
  const state = heat.state;
  if (!active || (state.die === null && state.battery === null)) return null;
  return {
    level: state.level,
    chip: state.die,
    battery: state.battery,
    fansRpm: state.fansRpm,
    fansMax: state.fansMax,
    fanControl: state.fanControl,
  };
}
