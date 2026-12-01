// Builds the HookIngress control route tables, in the order the ingress asks them, and names what the daemon must supply
// for all of them (`ControlDeps`: the union of each file's own narrow dependency type). It owns the order and nothing
// else: a table's routes, sentences and dependencies live in its own file. It must never import an add-on.
import { registerChannelsRoutes, type ChannelsDeps } from "./channels.js";
import { registerChatsRoutes, type ChatsDeps } from "./chats.js";
import { registerCloudRoutes, type CloudDeps } from "./cloud.js";
import { registerFlagsRoutes, type FlagsDeps } from "./flags.js";
import { registerHooksRoutes, type HooksDeps } from "./hooks.js";
import { ControlRoutes, type ControlRoutesIo, type ControlTable } from "./http-adapter.js";
import { registerMachineRoutes, type MachineDeps } from "./machine.js";
import { registerPowerRoutes, type PowerDeps } from "./power.js";
import { registerRemoteRoutes, type RemoteDeps } from "./remote.js";
import { registerSessionRoutes, type SessionDeps } from "./session.js";
import { registerSessionDetailRoutes, type SessionDetailDeps } from "./session-detail.js";
import { registerSettingsRoutes, type SettingsDeps } from "./settings.js";
import { registerUsageRoutes, type UsageDeps } from "./usage.js";
import { registerVoiceRoutes, type VoiceDeps } from "./voice.js";

/** Everything the daemon supplies for the control routes (each member is optional except the chat's own two). */
export type ControlDeps = RemoteDeps &
  CloudDeps &
  ChatsDeps &
  FlagsDeps &
  PowerDeps &
  HooksDeps &
  MachineDeps &
  UsageDeps &
  SettingsDeps &
  VoiceDeps &
  ChannelsDeps &
  SessionDeps &
  SessionDetailDeps;

export interface ControlTables {
  /** Asked first, in this order; an add-on's route may shadow any table in `afterAddons` but none of these. */
  beforeAddons: ControlTable[];
  /** Asked after the add-on routes. */
  afterAddons: ControlTable[];
}

function table<D>(io: ControlRoutesIo<ControlDeps>, register: (routes: ControlRoutes<D>) => void): ControlRoutes<D> {
  const routes = new ControlRoutes<D>(io as ControlRoutesIo<D>);
  register(routes);
  return routes;
}

export function buildControlTables(io: ControlRoutesIo<ControlDeps>): ControlTables {
  return {
    beforeAddons: [
      table(io, registerRemoteRoutes),
      table(io, registerCloudRoutes),
      table(io, registerChatsRoutes),
      table(io, registerFlagsRoutes),
      table(io, registerPowerRoutes),
    ],
    afterAddons: [
      table(io, registerHooksRoutes),
      table(io, registerMachineRoutes),
      table(io, registerUsageRoutes),
      table(io, registerSettingsRoutes),
      table(io, registerVoiceRoutes),
      table(io, registerChannelsRoutes),
      table(io, registerSessionDetailRoutes),
      table(io, registerSessionRoutes),
    ],
  };
}
