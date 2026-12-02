// Everything SqueakApp does to the Mac itself (power mode, sleep, volume, Wi-Fi, caffeinate, launch agents) goes through
// one of these. Production passes nothing and gets the real implementations; tests pass `inertMachine()` so a route
// that reaches for pmset/launchctl/caffeinate/osascript/networksetup changes nothing (and the test safety guard,
// docs/agents/testing.md, would refuse the real call anyway).
import type { Spawn } from "../machine/caffeinate.js";
import type { HeatSystem } from "../machine/heat.js";
import type { HotspotSystem } from "../machine/hotspot.js";
import type { Run as LidActionsRun } from "../machine/lid-actions.js";
import type { Run as LidSleepRun } from "../machine/lid-sleep.js";
import type { ControlsSystem } from "../machine/mac-controls.js";
import type { PowerSystem } from "../machine/power-mode.js";
import type { PowerReading } from "../machine/power-monitor.js";

export interface SqueakMachine {
  /** `pmset powermode` (PowerMode). */
  power?: PowerSystem;
  /** pmset / sudo / ioreg for the awake guard (LidSleepGuard). */
  lidSleepRun?: LidSleepRun;
  /** pmset displaysleepnow, osascript volume, ps/kill for the lid actions (LidActions). */
  lidActionsRun?: LidActionsRun;
  /** Volume, brightness, display, apps (MacControls). */
  controls?: ControlsSystem;
  /** Fans and heat helpers (HeatGovernor). */
  heat?: HeatSystem;
  /** networksetup / security (HotspotFailover). */
  hotspot?: HotspotSystem;
  /** `caffeinate` children (Caffeinator). */
  caffeinateSpawn?: Spawn;
  /** The minute power reading (pmset -g batt, ioreg, notifyutil). */
  readPower?: () => Promise<PowerReading>;
  /** The awake backstop's launchctl calls; resolves true when the call worked. */
  launchctl?: (args: string[]) => Promise<boolean>;
  /** The lid-open display hold (`caffeinate -d -w <pid>`). */
  holdScreen?: (on: boolean) => void;
}

const noChild = (): ReturnType<Spawn> => ({
  kill: () => true,
  on() {
    return this as never;
  },
  pid: undefined,
});

/** Every machine effect replaced with one that does nothing and reads "unavailable". */
export function inertMachine(): Required<SqueakMachine> {
  return {
    power: {
      read: async () => null,
      ruleInstalled: async () => false,
      set: async () => ({ ok: false, stderr: "inert" }),
    },
    lidSleepRun: async () => ({ ok: false, stdout: "", stderr: "inert" }),
    lidActionsRun: async () => ({ ok: false, stdout: "" }),
    controls: {
      volume: async () => ({ volume: null, muted: null }),
      setVolume: async () => false,
      setMuted: async () => false,
      brightness: async () => null,
      setBrightness: async () => false,
      displaySleep: async () => false,
      wakeScreen: async () => false,
      holdScreen: () => false,
      mediaPlaying: async () => null,
      running: async () => null,
      installed: async () => [],
      icons: async () => ({}),
      openApp: async () => false,
      quitApp: async () => false,
      systemKey: async () => "inert",
    },
    heat: {
      read: async () => null,
      fanControl: async () => false,
      setFans: async () => false,
      processes: async () => [],
      slow: async () => false,
    },
    hotspot: {
      wifiDevice: async () => null,
      address: async () => null,
      online: async () => true,
      join: async () => "inert",
      cycle: async () => undefined,
      readPassword: async () => null,
      storePassword: async () => undefined,
    },
    caffeinateSpawn: noChild,
    readPower: async () => ({
      onBattery: null,
      percent: null,
      thermal: null,
      lowPower: null,
      watts: null,
      lidClosed: null,
      hasBattery: null,
      batteryTemp: null,
    }),
    launchctl: async () => true,
    holdScreen: () => undefined,
  };
}
