// The text `/hooks` and Cliq's hooks command answer with: whether the agents' hooks are installed. Reads, never installs.
import { defaultHookInstallPaths, fleetHooksInstalled } from "../fleet/hook-install.js";
import type { SqueakConfig } from "./config.js";

export function hookStatus(config: Pick<SqueakConfig, "supportDir" | "hookPort" | "pollIntervalMs">): string {
  const installed = fleetHooksInstalled(defaultHookInstallPaths(config.supportDir));
  if (installed) {
    return [
      "**Hooks: installed**",
      `Ingress: 127.0.0.1:${config.hookPort}`,
      "",
      "Agents report state as it happens, and permission prompts reach you within a second.",
    ].join("\n");
  }
  return [
    "**Hooks: not installed**",
    `Ingress: 127.0.0.1:${config.hookPort}`,
    "",
    `Without them I poll every ${Math.round(config.pollIntervalMs / 1000)}s and **cannot see permission prompts at all**.`,
    "",
    "Install with `squeakd install-hooks` on this Mac.",
  ].join("\n");
}
