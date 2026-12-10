import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { activeLocation, type CloudConfig } from "./config.js";
import { HostedCloud } from "./hosted.js";
import { relayFetch } from "./client-version.js";
import { CLOUD_OFF_LINE } from "./enabled.js";
import { FLAGS } from "../squeak/flags.js";

const hostedFile: CloudConfig = {
  active: "hosted",
  hosted: { url: "https://x.development.catalystserverless.in/server/squeak_relay", macKey: "k".repeat(32) },
} as CloudConfig;

describe("the cloud switch", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-off-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is off unless the environment says on (the default of the registry)", () => {
    expect(FLAGS.find((f) => f.name === "cloud")?.default).toBe(false);
  });

  it("off: no location, so nothing can be reached; on: the saved cloud comes back", () => {
    vi.stubEnv("SQUEAK_CLOUD", "");
    expect(activeLocation(hostedFile, "https://p.firebaseio.com")).toBeNull();
    vi.stubEnv("SQUEAK_CLOUD", "on");
    expect(activeLocation(hostedFile, null)?.provider).toBe("catalyst");
  });

  it("off: sign-in and provisioning make no request", async () => {
    vi.stubEnv("SQUEAK_CLOUD", "");
    const fetch = vi.fn(async () => new Response("{}"));
    const hosted = new HostedCloud({
      supportDir: dir,
      url: "https://x.development.catalystserverless.in/server/squeak_relay",
      current: () => null,
      legacy: () => null,
      channelId: () => null,
      moveTo: async () => ({ ok: true }),
      restart: () => undefined,
      fetch,
    } as ConstructorParameters<typeof HostedCloud>[0]);
    hosted.start();
    const signed = await hosted.signIn("a".repeat(40));
    expect(signed).toEqual({ ok: false, reason: CLOUD_OFF_LINE });
    expect(hosted.connect()).toBe(false);
    await expect(hosted.setRelay(null)).resolves.toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("off: even the default relay fetch refuses before touching the network", async () => {
    vi.stubEnv("SQUEAK_CLOUD", "");
    const real = vi.spyOn(globalThis, "fetch");
    await expect(relayFetch("https://x.development.catalystserverless.in/ping")).rejects.toThrow(CLOUD_OFF_LINE);
    expect(real).not.toHaveBeenCalled();
    real.mockRestore();
  });
});
