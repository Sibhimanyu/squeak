import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Ctx } from "./context.js";
import { run } from "./run.js";
import { VERSION } from "./version.js";

function world(opts: { latest?: string; offline?: boolean; global?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), "squeak-update-"));
  mkdirSync(join(home, ".config", "squeak"), { recursive: true });
  const w = { t: 1_000_000_000_000, fetches: 0, installs: 0 };
  const ctx = (): Partial<Ctx> => ({
    env: { HOME: home, PATH: process.env["PATH"] ?? "" },
    now: () => w.t,
    selfUpdate: true,
    isGlobalInstall: () => opts.global === true,
    spawnInstall: async () => void (w.installs += 1),
    fetch: (async () => {
      w.fetches += 1;
      if (opts.offline) throw new Error("offline");
      return new Response(JSON.stringify({ latest: opts.latest ?? VERSION }));
    }) as typeof fetch,
  });
  const state = join(home, ".config", "squeak", "update.json");
  return { w, ctx, state, run: (...argv: string[]) => run(argv, ctx()) };
}

describe("self-update", () => {
  it("asks the registry at most once a day", async () => {
    const x = world();
    await x.run("guide");
    await x.run("guide");
    expect(x.w.fetches).toBe(1);
    x.w.t += 25 * 3_600_000;
    await x.run("guide");
    expect(x.w.fetches).toBe(2);
  });

  it("never fails a command when the registry is unreachable", async () => {
    const x = world({ offline: true });
    const r = await x.run("guide");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Next: squeak guide start");
  });

  it("starts the background install for a global copy, once, and tells the person", async () => {
    const x = world({ latest: "99.0.0", global: true });
    const r = await x.run("guide");
    expect(r.stdout).toContain("Updating Squeak to 99.0.0 in the background; it applies from the next command.");
    x.w.t += 25 * 3_600_000;
    await x.run("guide");
    expect(x.w.installs).toBe(1);
  });

  it("tells an npx run that is behind to use @latest, and installs nothing", async () => {
    const x = world({ latest: "99.0.0" });
    const r = await x.run("guide");
    expect(r.stdout).toContain("A newer Squeak (99.0.0) is out. Run commands with `npx -y squeak-cli@latest`.");
    expect(x.w.installs).toBe(0);
  });

  it("prints what's new once, the first time a new version runs, and adds it to --json", async () => {
    const x = world();
    writeFileSync(x.state, JSON.stringify({ seen: "0.0.1", checkedAt: x.w.t, latest: VERSION }));
    const first = await x.run("guide");
    expect(first.stdout).toContain(`Squeak updated to ${VERSION}`);
    expect((await x.run("guide")).stdout).not.toContain("Squeak updated to");
    expect(JSON.parse(readFileSync(x.state, "utf8")).seen).toBe(VERSION);
    writeFileSync(x.state, JSON.stringify({ seen: "0.0.1", checkedAt: x.w.t }));
    const j = JSON.parse((await x.run("guide", "--json")).stdout) as { updated: { from: string; to: string } };
    expect(j.updated).toMatchObject({ from: "0.0.1", to: VERSION });
  });

  it("stays silent with SQUEAK_NO_UPDATE=1", async () => {
    const x = world({ latest: "99.0.0" });
    const r = await run(["guide"], { ...x.ctx(), env: { ...x.ctx().env, SQUEAK_NO_UPDATE: "1" } });
    expect(x.w.fetches).toBe(0);
    expect(r.stdout).not.toContain("Squeak");
  });
});
