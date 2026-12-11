import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { CliqBridge } from "./cliq-bridge.js";
import { runCliqProbe } from "./cliq-mirror-cli.js";
import { CliqProbe } from "./probe.js";
import { HANDLER_PIECES, type HandlerStatus } from "./handler-contract.js";
import type { CliqInboxRecord } from "./inbox.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const status = (current: boolean): HandlerStatus[] =>
  HANDLER_PIECES.map((piece) => ({
    piece,
    expected: "x",
    heard: current ? "x" : "legacy-5",
    heardAt: null,
    current,
  }));

function rig(opts: { current?: boolean; ran?: number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-probe-"));
  dirs.push(dir);
  const batches: number[] = [];
  const bridge = {
    run: vi.fn(async (op: string) => {
      if (op === "create-channel") return { ok: true, chatId: "CT_1", uniqueName: "squeakprobe" };
      return { ok: true, history: [{ id: "1700_card", hasButtons: true }] };
    }),
    batch: vi.fn(async (ops: unknown[]) => {
      batches.push(ops.length);
      const ran = opts.ran ?? 3;
      return {
        items: ops.map((_o, i) => ({ ok: i < ran, messageId: i === 1 ? "1700_card" : `1700_${i}` })),
      };
    }),
  } as unknown as CliqBridge;
  const probe = new CliqProbe({
    supportDir: dir,
    bridge: () => bridge,
    contract: { view: () => status(opts.current ?? true) },
    ownerEmail: () => "me@example.com",
    tapWaitMs: 2000,
  });
  const tapRecord = () =>
    ({ kind: "button", arg: `probe:${(probe as unknown as { token: string }).token}` }) as CliqInboxRecord;
  return { probe, bridge, batches, tapRecord };
}

const finished = async (probe: CliqProbe) => {
  for (let i = 0; i < 100 && !probe.view().done; i++) await new Promise((r) => setTimeout(r, 20));
  return probe.view();
};

describe("the live probe", () => {
  it("stops at a stale Incoming handler and says to paste it again, without touching Cliq", async () => {
    const t = rig({ current: false });
    t.probe.start();
    const view = await finished(t.probe);
    expect(view.pass).toBe(false);
    expect(view.lines.join("\n")).toContain("not the current one");
    expect(t.bridge.batch).not.toHaveBeenCalled();
  });

  it("passes when the 3-op batch ran and the tap came back", async () => {
    const t = rig();
    t.probe.start();
    for (let i = 0; i < 100 && !t.probe.view().lines.some((l) => l.startsWith("Waiting")); i++)
      await new Promise((r) => setTimeout(r, 20));
    expect(t.probe.observe(t.tapRecord())).toBe(true);
    const view = await finished(t.probe);
    expect(t.batches).toEqual([3]);
    expect(view.pass).toBe(true);
    expect(view.lines.join("\n")).toContain("3 of 3 ran");
  });

  it("fails when Cliq refused part of the batch", async () => {
    const t = rig({ ran: 1 });
    t.probe.start();
    const view = await finished(t.probe);
    expect(view.pass).toBe(false);
    expect(view.lines.join("\n")).toContain("1 of 3 ran");
  });
});

describe("squeakd cliq probe", () => {
  it("prints the daemon's report as it grows and returns whether it passed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-probe-cli-"));
    dirs.push(dir);
    const tokenPath = path.join(dir, "hook-token");
    fs.writeFileSync(tokenPath, "tok\n");
    const views = [
      { lines: ["a"], done: false, pass: null },
      { lines: ["a", "b", "PASS"], done: true, pass: true },
    ];
    const seen: string[] = [];
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchFake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, json: async () => views.shift()! } as Response;
    }) as unknown as typeof fetch;
    const ok = await runCliqProbe({
      port: 1,
      tokenPath,
      print: (l) => seen.push(l),
      fetch: fetchFake,
      pollMs: 1,
    });
    expect(ok).toBe(true);
    expect(seen).toEqual(["a", "b", "PASS"]);
    expect(calls[0]!.init).toMatchObject({ method: "POST", headers: { "x-squeak-token": "tok" } });
  });

  it("says so when Squeak is not running", async () => {
    const seen: string[] = [];
    const ok = await runCliqProbe({ port: 1, tokenPath: "/nonexistent/hook-token", print: (l) => seen.push(l) });
    expect(ok).toBe(false);
    expect(seen[0]).toContain("not running");
  });
});
