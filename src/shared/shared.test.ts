import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  generateMemberKey,
  openAt,
  openFromMember as nodeOpenFromMember,
  randomKey,
  sealAt,
  sealToMember as nodeSealToMember,
  signedText as nodeSignedText,
  signText as nodeSignText,
  verifyText as nodeVerifyText,
} from "../flotilla/crypto.js";
import { open as nodeOpen, seal as nodeSeal } from "../remote/remote-crypto.js";
import { importChannelKey, open, seal } from "./box.js";
import { fromBase64, toBase64 } from "./encoding.js";
import {
  exportPublic,
  generateDeviceKeys,
  openFromMember,
  sealToMember,
  signedText,
  signText,
  verifyText,
} from "./member-box.js";
import { isAppRoute } from "./shapes.js";

const KEY = toBase64(new Uint8Array(32).map((_, i) => i + 1));

describe("box: the web's WebCrypto path and the daemon's node:crypto path speak the same bytes", () => {
  it("the web opens what the daemon sealed, plain and compressed", async () => {
    const key = await importChannelKey(KEY);
    const value = { kind: "room", text: "hello \u{1F986}", n: [1, 2, 3] };
    expect(await open(key, nodeSeal(KEY, value))).toEqual(value);
    expect(await open(key, nodeSeal(KEY, value, { compress: true }))).toEqual(value);
  });

  it("the daemon opens what the web sealed", async () => {
    const key = await importChannelKey(KEY);
    const value = { kind: "post", text: "from the browser" };
    expect(nodeOpen(KEY, await seal(key, value))).toEqual(value);
  });

  it("refuses another key, a tampered box and a short box", async () => {
    const key = await importChannelKey(KEY);
    const other = await importChannelKey(toBase64(new Uint8Array(32).fill(9)));
    const box = await seal(key, { a: 1 });
    await expect(open(other, box)).rejects.toThrow();
    const raw = fromBase64(box);
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
    await expect(open(key, toBase64(raw))).rejects.toThrow();
    await expect(open(key, toBase64(new Uint8Array(10)))).rejects.toThrow("box too short");
  });
});

describe("shapes", () => {
  it("keeps only in-app paths as a return target", () => {
    expect(isAppRoute("/ponds/p1/ducks/d1")).toBe(true);
    for (const bad of ["https://evil.example/", "//evil.example", "ponds", "/a//b", "/x?y=1", null, 5]) {
      expect(isAppRoute(bad)).toBe(false);
    }
  });
});

describe("box layout: one sealing layout for every sealer", () => {
  const vectors = JSON.parse(readFileSync(new URL("../flotilla/fixtures/web-vectors.json", import.meta.url), "utf8"));

  it("the web-vectors signature verifies on the web path and on the Node path", async () => {
    const { verifyText: webVerify } = await import("./member-box.js");
    const { verifyText: nodeVerify } = await import("../flotilla/crypto.js");
    const { signedText } = await import("./box-layout.js");
    const { signing } = vectors;
    expect(signing.message).toBe(signedText(signing.path, signing.box));
    expect(await webVerify(signing.publicKey, signing.message, signing.signature)).toBe(true);
    expect(nodeVerify(signing.publicKey, signing.message, signing.signature)).toBe(true);
    expect(await webVerify(signing.publicKey, `${signing.message}x`, signing.signature)).toBe(false);
  });

  it("the web-vectors envelope opens on the web path and on the Node path", async () => {
    const { openFromMember: nodeOpenFrom } = await import("../flotilla/crypto.js");
    const { openFromMember: webOpenFrom } = await import("./member-box.js");
    const { ecies } = vectors;
    const priv = await globalThis.crypto.subtle.importKey(
      "pkcs8",
      fromBase64(ecies.privateKey) as Uint8Array<ArrayBuffer>,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    expect(JSON.stringify(await webOpenFrom(priv, ecies.box))).toBe(ecies.plaintext);
    expect(JSON.stringify(nodeOpenFrom(ecies.privateKey, ecies.box))).toBe(ecies.plaintext);
  });
});

describe("a browser device and the daemon's node:crypto speak the same bytes", () => {
  it("the device opens a box the Owner's Mac sealed to it, and the Mac opens the device's", async () => {
    const keys = await generateDeviceKeys();
    const boxKey = await exportPublic(keys.box.publicKey);
    const grant = { version: 2, key: randomKey(), token: { value: "pm.x", expiresAt: 1 } };
    expect(await openFromMember(keys.box.privateKey, nodeSealToMember(boxKey, grant))).toEqual(grant);
    expect(await openFromMember(keys.box.privateKey, await sealToMember(boxKey, grant))).toEqual(grant);

    const node = generateMemberKey();
    expect(nodeOpenFromMember(node.privateKey, await sealToMember(node.publicKey, grant))).toEqual(grant);
  });

  it("refuses a box sealed to another device", async () => {
    const mine = await generateDeviceKeys();
    const other = await generateDeviceKeys();
    const box = nodeSealToMember(await exportPublic(other.box.publicKey), { a: 1 });
    await expect(openFromMember(mine.box.privateKey, box)).rejects.toThrow();
  });

  it("signatures cross: the daemon verifies the device's and the device verifies the daemon's", async () => {
    const keys = await generateDeviceKeys();
    const publicKey = await exportPublic(keys.sign.publicKey);
    const text = signedText("channels/p/tcmds/c1", "1.abcd");
    expect(text).toBe(nodeSignedText("channels/p/tcmds/c1", "1.abcd"));
    expect(nodeVerifyText(publicKey, text, await signText(keys.sign.privateKey, text))).toBe(true);
    expect(nodeVerifyText(publicKey, `${text}x`, await signText(keys.sign.privateKey, text))).toBe(false);

    const node = generateMemberKey();
    expect(await verifyText(node.publicKey, text, nodeSignText(node.privateKey, text))).toBe(true);
    expect(await verifyText(node.publicKey, `${text}x`, nodeSignText(node.privateKey, text))).toBe(false);
    expect(await verifyText("not a key", text, "AAAA")).toBe(false);
  });

  it("a Pond document's box is bound to its path, both ways", async () => {
    const pondKey = randomKey();
    const key = await importChannelKey(pondKey);
    const path = "channels/p1/room/a1";
    const value = { text: "hi" };
    expect(await open(key, sealAt(pondKey, path, value), path)).toEqual(value);
    expect(openAt(pondKey, path, await seal(key, value, path))).toEqual(value);
    await expect(open(key, sealAt(pondKey, path, value), "channels/p1/room/other")).rejects.toThrow();
    await expect(open(key, sealAt(pondKey, path, value))).rejects.toThrow();
  });
});
