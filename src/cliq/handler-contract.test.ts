import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  cliqHandlerBlocks,
  cliqMirrorHandlerBlocks,
  expectedVersions,
  HANDLER_PIECES,
  HandlerContract,
} from "./handler-contract.js";
import type { CliqInboxRecord } from "./inbox.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function contract(file?: string, onChange?: (piece: string, current: boolean) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handler-contract-"));
  dirs.push(dir);
  return new HandlerContract({ file: file ?? path.join(dir, "contract.json"), ...(onChange ? { onChange } : {}) });
}

const relay = {
  projectId: "p",
  relayId: "r",
  secret: "s",
  catalyst: { relayUrl: "https://relay.example", cliqKey: "k" },
};

describe("the handler contract", () => {
  it("each piece's expected version is a hash of its own template, and the code carries it", () => {
    const v = expectedVersions();
    expect(new Set(Object.values(v)).size).toBe(HANDLER_PIECES.length);
    for (const value of Object.values(v)) expect(value).toMatch(/^[0-9a-f]{12}$/);
    const own = cliqHandlerBlocks(relay);
    const mirror = cliqMirrorHandlerBlocks(relay, { bot: "b", connection: "c", cliqHost: "cliq.zoho.in" });
    expect(own.message).toContain(`record.put("v","${v.message}")`);
    expect(own.squeakbutton).toContain(`record.put("v","${v.button}")`);
    expect(own.squeakreply).toContain(`record.put("v","${v.reply}")`);
    expect(mirror.incoming).toContain(`"${v.incoming}"`);
    expect(mirror.participation).toContain(`record.put("v","${v.participation}")`);
  });

  it("an old integer version or none reads as stale; only the exact expected version is current", () => {
    const c = contract();
    expect(c.isCurrent("incoming")).toBe(false);
    c.observe({ kind: "result", src: "incoming", v: "legacy-5" } as unknown as CliqInboxRecord);
    expect(c.status("incoming")).toMatchObject({ heard: "legacy-5", current: false });
    c.hear("incoming", undefined);
    expect(c.status("incoming")).toMatchObject({ heard: "unversioned", current: false });
    c.hear("incoming", expectedVersions().incoming);
    expect(c.isCurrent("incoming")).toBe(true);
  });

  it("is one memory for two processes: what the daemon hears, the host sees, and a change fires once", () => {
    const calls: Array<[string, boolean]> = [];
    const a = contract(undefined, (p, cur) => calls.push([p, cur]));
    const file = (a as unknown as { o: { file: string } }).o.file;
    const b = contract(file);
    a.hear("incoming", expectedVersions().incoming);
    a.hear("incoming", expectedVersions().incoming);
    expect(b.isCurrent("incoming")).toBe(true);
    expect(calls).toEqual([["incoming", true]]);
    a.hear("incoming", "legacy-4");
    expect(b.isCurrent("incoming")).toBe(false);
    expect(calls.at(-1)).toEqual(["incoming", false]);
  });
});
