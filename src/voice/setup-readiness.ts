/**
 * Phone-call readiness (05.25): which setup steps are done, still to do, or waiting on an earlier one, and whether calls are
 * ready. The daemon decides here and `GET /control/voice` carries it as `setup`; the Mac's checklist words each step and
 * draws its button, and adds only what it alone knows (a test call being placed, an add-on update it is watching).
 */

export type SetupStepId = "gateway" | "addonUpdate" | "extensionToRing" | "pin" | "realisticVoice" | "testCall";
export type SetupStepState = "done" | "todo" | "blocked" | "working";

export interface SetupStep {
  id: SetupStepId;
  state: SetupStepState;
  /** The Realistic voice only: calls use the plain voice without it, so it never keeps calls from being ready. */
  optional?: true;
}

export interface SetupReadiness {
  /** Every required step is done. */
  ready: boolean;
  /** Required steps not done. */
  left: number;
  steps: SetupStep[];
}

export interface SetupFacts {
  mode: "gateway" | "direct" | "off";
  /** The add-on's status; null when the phone channel has no database to read it from. */
  gateway: { state: "none" | "stale" | "ok" | "sipDown"; updateAvailable: boolean } | null;
  callee: string | null;
  defaultCallee: string | null;
  pin: "set" | "off" | "none" | "unknown";
  naturalInstalled: boolean | null;
  lastTestStatus?: string;
}

export function setupReadiness(f: SetupFacts): SetupReadiness {
  const on = f.mode !== "off";
  const steps: SetupStep[] = [];
  let gatewayDone = true;
  if (f.mode !== "direct" && f.gateway) {
    gatewayDone = f.gateway.state === "ok";
    steps.push({ id: "gateway", state: gatewayDone ? "done" : "todo" });
    steps.push({
      id: "addonUpdate",
      state: f.gateway.state === "none" ? "blocked" : f.gateway.updateAvailable ? "todo" : "done",
    });
  }
  const extensionDone = f.callee !== null || f.defaultCallee !== null;
  steps.push({ id: "extensionToRing", state: extensionDone ? "done" : on ? "todo" : "blocked" });
  if (f.pin === "unknown") steps.push({ id: "pin", state: "working" });
  else steps.push({ id: "pin", state: f.pin !== "none" ? "done" : on ? "todo" : "blocked" });
  if (f.naturalInstalled !== null) {
    steps.push({
      id: "realisticVoice",
      state: f.naturalInstalled ? "done" : on ? "todo" : "blocked",
      optional: true,
    });
  }
  steps.push({
    id: "testCall",
    state:
      !on || !extensionDone || !gatewayDone
        ? "blocked"
        : f.lastTestStatus === "ringing"
          ? "working"
          : f.lastTestStatus === "answered"
            ? "done"
            : "todo",
  });
  const left = steps.filter((s) => s.state !== "done" && !s.optional).length;
  return { ready: left === 0, left, steps };
}
