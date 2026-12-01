import type { FleetMonitor } from "./fleet-monitor.js";
import { StateAssembler } from "./state-assembler.js";
import { fleetStateProviders, type FleetStateSources } from "./state-providers.js";

/** Test helper: the `/state` payload for a monitor stub, built by the real providers (uncached). Tests only. */
export function buildState(monitor: FleetMonitor, sources: Partial<Omit<FleetStateSources, "monitor">> = {}): unknown {
  return StateAssembler.of(
    fleetStateProviders({ monitor, canReply: () => null, claudeLimits: () => null, awake: () => null, ...sources }),
  ).build();
}
