// Where this app and its relay live. `scripts/build.mjs` inlines config/<env>.json as `__SQUEAK_CLI_WEB_CONFIG__`, so a
// build differs from another only by its config file (SQUEAK_CLI_WEB_ENV, default development) or SQUEAK_CLI_WEB_RELAY.

export interface AppConfig {
  env: string;
  /** The origin this app is served from; the hosted-login handoff may only return here (the relay pins it). */
  appOrigin: string;
  /** The relay's base URL, no trailing slash. https, or a path like `/relay` for the local dev server that proxies it. */
  relayBase: string;
  /** Where hosted login and the handoff run (the account origin's base URL). Defaults to `relayBase`; the CLI's own cloud may split them. */
  signInBase: string;
}

declare const __SQUEAK_CLI_WEB_CONFIG__: AppConfig | undefined;

const baseOf = (value: unknown): string => {
  const base = String(value ?? "");
  if (base.startsWith("/")) return base.replace(/\/+$/, "");
  const url = new URL(base);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("config: https URLs only");
  return url.href.replace(/\/+$/, "");
};

/** The one place the cloud addresses live: config/<env>.json (relayBase, signInBase, appOrigin). */
export function parseConfig(value: unknown): AppConfig {
  const v = (value ?? {}) as Record<string, unknown>;
  const relayBase = baseOf(v["relayBase"]);
  return {
    env: String(v["env"] ?? "development"),
    appOrigin: new URL(String(v["appOrigin"])).origin,
    relayBase,
    signInBase: v["signInBase"] ? baseOf(v["signInBase"]) : relayBase,
  };
}

export const loadConfig = (): AppConfig =>
  parseConfig(typeof __SQUEAK_CLI_WEB_CONFIG__ === "undefined" ? undefined : __SQUEAK_CLI_WEB_CONFIG__);
