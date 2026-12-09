import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { MirrorStore } from "../mirror/mirror-store.js";
import { NativeStore } from "../native/store.js";

import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import {
  cliqThreadsOn,
  manageRoomMirrors,
  memberPort,
  publicHttpsImage,
  squeakNameOf,
  type MirrorLink,
} from "./room-mirrors.js";

describe("memberPort", () => {
  const source = (found: { memberId: string; role: "member" | "viewer" } | null) => ({
    memberFor: vi.fn(async () => (found ? { ...found, policy: DEFAULT_POLICY } : null)),
  });

  it("knows the Owner always, and nobody else until their Membership was read for the message in hand", async () => {
    const s = source({ memberId: "m-sam", role: "member" });
    const { port, prime } = memberPort(s);
    expect(port.memberOf("p", "owner")).toEqual({ memberId: "owner", role: "owner" });
    expect(port.memberOf("p", "u-sam")).toBeNull();
    await prime("p", "u-sam");
    expect(port.memberOf("p", "u-sam")).toEqual({ memberId: "m-sam", role: "member" });
    expect(s.memberFor).toHaveBeenCalledWith("p", "u-sam");
    // Per Pond: the same account is nobody in another.
    expect(port.memberOf("other", "u-sam")).toBeNull();
  });

  it("forgets after a moment, so a removal is not outlived by a stale answer", async () => {
    let t = 0;
    const { port, prime } = memberPort(source({ memberId: "m-sam", role: "viewer" }), () => t);
    await prime("p", "u-sam");
    expect(port.memberOf("p", "u-sam")?.role).toBe("viewer");
    t += 31_000;
    expect(port.memberOf("p", "u-sam")).toBeNull();
  });

  it("reads a non-Member as nobody", async () => {
    const { port, prime } = memberPort(source(null));
    await prime("p", "u-x");
    expect(port.memberOf("p", "u-x")).toBeNull();
    expect(port.policyOf("p")).toEqual(DEFAULT_POLICY);
  });
});

describe("Member identity", () => {
  it("names a linked Member by the Pond's Member documents and the Owner by the Room, never by Cliq", async () => {
    const { prime, nameOf } = memberPort({
      memberFor: async () => ({ memberId: "m1", role: "member" as const, policy: DEFAULT_POLICY, name: "Ann Lee" }),
    });
    await prime("p", "acct");
    expect(nameOf("p", "acct")).toBe("Ann Lee");
    const base = { ownerId: "zo", ownerName: () => "Sibhi" };
    expect(squeakNameOf({ ...base, userId: "zo", memberName: null })).toBe("Sibhi");
    expect(squeakNameOf({ ...base, userId: "zx", memberName: nameOf("p", "acct") })).toBe("Ann Lee");
    expect(squeakNameOf({ ...base, userId: "zy", memberName: null })).toBeNull();
  });

  it("sends a person's picture only when it is a public https address", () => {
    expect(publicHttpsImage("https://img.example.com/a.png")).toBe("https://img.example.com/a.png");
    expect(publicHttpsImage("http://img.example.com/a.png")).toBeUndefined();
    expect(publicHttpsImage("file:///etc/passwd")).toBeUndefined();
    expect(publicHttpsImage(null)).toBeUndefined();
  });
});

describe("manageRoomMirrors", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const ready = (secret = "s".repeat(64)) => ({
    cliqWebhookUrl: "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=KEY123",
    cliqTwoWay: { relaySecret: secret, ownerId: "9001" },
  });
  type Settings = ReturnType<typeof ready> | { cliqWebhookUrl: null; cliqTwoWay: null };

  function rig() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-mirrors-"));
    dirs.push(dir);
    const store = new NativeStore(path.join(dir, "native.db"));
    const room = new EventEmitter();
    const holder: { current: Settings } = { current: { cliqWebhookUrl: null, cliqTwoWay: null } };
    const link: MirrorLink = { inbound: null };
    const deps = { store, room, link };
    Object.defineProperty(deps, "settings", { get: () => holder.current, enumerable: true });
    const managed = manageRoomMirrors(deps as never);
    return { dir, store, room, holder, link, managed };
  }

  it("starts no mirror while Cliq is not set up, then starts one when the settings appear, without a restart", async () => {
    const t = rig();
    expect(t.room.listenerCount("post")).toBe(0);
    expect(await t.link.inbound!({ kind: "status" })).toBeNull();
    t.holder.current = ready();
    // The daemon asks the host to look again after the wizard saved a token or owner.
    expect(await t.link.inbound!({ kind: "reload" })).toEqual({ ok: true, running: true });
    expect(t.room.listenerCount("post")).toBe(1);
    expect(await t.link.inbound!({ kind: "status" })).toEqual({ ok: true, running: true });
    t.managed.stop();
    expect(t.room.listenerCount("post")).toBe(0);
  });

  it("starts the mirror on a plain status ask too, so the setup screen's own poll is enough", async () => {
    const t = rig();
    t.holder.current = ready();
    expect(await t.link.inbound!({ kind: "status" })).toEqual({ ok: true, running: true });
    t.managed.stop();
  });

  it("restarts the mirror once when the secret changes, and not again while nothing changes", async () => {
    const t = rig();
    t.holder.current = ready("a".repeat(64));
    await t.link.inbound!({ kind: "reload" });
    const first = t.managed.ensure();
    expect(t.managed.ensure()).toBe(first);
    expect(t.room.listenerCount("post")).toBe(1);
    t.holder.current = ready("b".repeat(64));
    await t.link.inbound!({ kind: "reload" });
    const second = t.managed.ensure();
    expect(second).not.toBe(first);
    expect(t.room.listenerCount("post")).toBe(1);
    t.managed.stop();
  });

  it("stops the mirror when the settings go away", async () => {
    const t = rig();
    t.holder.current = ready();
    await t.link.inbound!({ kind: "reload" });
    t.holder.current = { cliqWebhookUrl: null, cliqTwoWay: null };
    expect(await t.link.inbound!({ kind: "reload" })).toEqual({ ok: true, running: false });
    expect(t.room.listenerCount("post")).toBe(0);
  });

  it("hears a Pond bound after the mirror started: the binding is read per message, so no restart is needed", async () => {
    const t = rig();
    t.holder.current = ready();
    await t.link.inbound!({ kind: "reload" });
    const project = t.store.createProject({ name: "p", rootPath: t.dir, defaultBranch: "main", kind: "folder" });
    new MirrorStore(t.store.sharedDb()).setBinding({
      pondId: project.id,
      platform: "cliq",
      target: "squeakp|CT_9",
      enabled: true,
    });
    expect(t.managed.ensure()!.service.pondOfChat("CT_9")).toBe(project.id);
    t.managed.stop();
  });
});

describe("cliqThreadsOn", () => {
  it("reads whether a bound channel has threads on from what setup learned, and counts the unknown as on", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "threads-on-"));
    try {
      const store = new NativeStore(path.join(dir, "native.db"));
      const mirror = new MirrorStore(store.sharedDb());
      mirror.setBinding({ pondId: "p1", platform: "cliq", target: "squeakone|CT_1", enabled: true });
      mirror.setBinding({ pondId: "p2", platform: "cliq", target: "squeaktwo|CT_2", enabled: true });
      mirror.setBinding({ pondId: "p3", platform: "cliq", target: "squeakthree|CT_3", enabled: true });
      const on = cliqThreadsOn(mirror, dir);
      // No state file yet: unknown is on.
      expect(on("p1", "cliq")).toBe(true);
      fs.writeFileSync(
        path.join(dir, "cliq-mirror-state.json"),
        JSON.stringify({ threads: { CT_1: false, CT_2: true } }),
      );
      expect(on("p1", "cliq")).toBe(false);
      expect(on("p2", "cliq")).toBe(true);
      expect(on("p3", "cliq")).toBe(true);
      expect(on("nobody", "cliq")).toBe(true);
      expect(on("p1", "telegram")).toBe(true);
      // A repair that turned them on is seen at the next post, no restart.
      fs.writeFileSync(path.join(dir, "cliq-mirror-state.json"), JSON.stringify({ threads: { CT_1: true } }));
      expect(on("p1", "cliq")).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
