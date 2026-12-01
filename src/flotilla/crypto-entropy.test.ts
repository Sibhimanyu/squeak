import { afterEach, describe, expect, it } from "vitest";

import {
  generateMemberKey,
  newKey,
  openFromMember,
  randomId,
  sealToMember,
  seededEntropy,
  signText,
  useEntropy,
  verifyText,
} from "./crypto.js";

afterEach(() => useEntropy(null));

describe("injectable entropy", () => {
  it("by default every draw is fresh", () => {
    expect(randomId()).not.toBe(randomId());
    expect(generateMemberKey().publicKey).not.toBe(generateMemberKey().publicKey);
  });

  it("a seeded source repeats exactly, keys and ids included", () => {
    const draw = () => {
      useEntropy(seededEntropy("s"));
      return [randomId(), newKey(), generateMemberKey()];
    };
    expect(draw()).toEqual(draw());
    useEntropy(seededEntropy("other"));
    expect(randomId()).not.toBe(draw()[0]);
  });

  it("seeded keys are real P-256 keys: they sign, verify and open a sealed envelope", () => {
    useEntropy(seededEntropy("keys"));
    const me = generateMemberKey();
    expect(verifyText(me.publicKey, "hello", signText(me.privateKey, "hello"))).toBe(true);
    expect(openFromMember(me.privateKey, sealToMember(me.publicKey, { k: 1 }))).toEqual({ k: 1 });
  });

  it("a seeded newKey is a version-4 UUID", () => {
    useEntropy(seededEntropy("uuid"));
    expect(newKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
