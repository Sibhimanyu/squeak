import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { NONCE_BYTES, POND_WRAP_INFO, TAG_BYTES, X963_BYTES, signedText } from "../shared/box-layout.js";
import { verifyDeviceSignature } from "../remote/remote-crypto.js";

/**
 * Ponds' cryptography (docs/ponds.md, "Trust"). The wire formats match the phone channel's where they can:
 * the AES-256-GCM box is CryptoKit's combined layout (nonce, ciphertext, tag), and a member's signature is
 * P-256 `r || s` over the same x963 public key `verifyDeviceSignature` already checks. What differs is the
 * additional authenticated data: a pond document's box is bound to its own path, so the cloud cannot move a
 * sealed document to another path and have it open.
 */

/**
 * Where this module's randomness comes from. Production never changes it (the OS source); the fixture script
 * (`scripts/make-pond-fixtures.ts`) swaps in a seeded one with `useEntropy` so a regenerated file is byte-stable.
 */
export interface Entropy {
  bytes(n: number): Buffer;
  /** A P-256 key pair: PKCS#8 DER private key and the x963 public key. */
  keyPair(): { privateDer: Buffer; x963: Buffer };
}

function x963Of(publicKey: crypto.KeyObject): Buffer {
  const jwk = publicKey.export({ format: "jwk" });
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
}

const osEntropy: Entropy = {
  bytes: (n) => crypto.randomBytes(n),
  keyPair() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    return { privateDer: privateKey.export({ format: "der", type: "pkcs8" }), x963: x963Of(publicKey) };
  },
};
let entropy: Entropy = osEntropy;

/** Swap the randomness (tests and the fixture script only); `null` restores the OS source. */
export function useEntropy(next: Entropy | null): void {
  entropy = next ?? osEntropy;
}

/** Bytes from the current source: the one door every sealed box's nonce and every id comes through. */
export const entropyBytes = (n: number): Buffer => entropy.bytes(n);

/** A seeded source: SHA-256 in counter mode over `seed`, and P-256 keys whose scalar comes from the same stream. */
export function seededEntropy(seed: string): Entropy {
  let counter = 0;
  const bytes = (n: number): Buffer => {
    const out: Buffer[] = [];
    for (let have = 0; have < n; have += 32) {
      out.push(crypto.createHash("sha256").update(`${seed}:${counter++}`).digest());
    }
    return Buffer.concat(out).subarray(0, n);
  };
  return {
    bytes,
    keyPair() {
      const ecdh = crypto.createECDH("prime256v1");
      for (;;) {
        try {
          ecdh.setPrivateKey(bytes(32));
          break;
        } catch {
          // A scalar outside 1..n-1 (about 2^-32): draw again.
        }
      }
      const x963 = ecdh.getPublicKey();
      const privateKey = crypto.createPrivateKey({
        key: {
          kty: "EC",
          crv: "P-256",
          d: ecdh.getPrivateKey().toString("base64url"),
          x: x963.subarray(1, 33).toString("base64url"),
          y: x963.subarray(33, 65).toString("base64url"),
        },
        format: "jwk",
      });
      return { privateDer: privateKey.export({ format: "der", type: "pkcs8" }), x963 };
    },
  };
}

export const randomKey = (): string => entropyBytes(32).toString("base64");
/** A fresh idempotency key (36 chars, inside `IDEMPOTENCY_KEY`). */
export const newKey = (): string => {
  if (entropy === osEntropy) return crypto.randomUUID();
  const b = entropyBytes(16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
export const randomId = (bytes = 16): string => entropyBytes(bytes).toString("base64url");

/** Seal `value` under a pond key; `aad` is the document's path. */
export function sealAt(keyBase64: string, aad: string, value: unknown): string {
  const nonce = entropyBytes(NONCE_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), nonce);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value), "utf8")), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64");
}

/** Throws if the box was altered, moved to another path or sealed with another key. */
export function openAt<T = unknown>(keyBase64: string, aad: string, box: string): T {
  const raw = Buffer.from(box, "base64");
  if (raw.length < NONCE_BYTES + TAG_BYTES) throw new Error("box too short");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    Buffer.from(keyBase64, "base64"),
    raw.subarray(0, NONCE_BYTES),
  );
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
  const plain = Buffer.concat([decipher.update(raw.subarray(NONCE_BYTES, raw.length - TAG_BYTES)), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as T;
}

export interface MemberKeyPair {
  /** PKCS#8 DER, base64. Never leaves the key file. */
  privateKey: string;
  /** x963 (0x04 || X || Y), base64. */
  publicKey: string;
}

export function generateMemberKey(): MemberKeyPair {
  const { privateDer, x963 } = entropy.keyPair();
  return { privateKey: privateDer.toString("base64"), publicKey: x963.toString("base64") };
}

/** A member's id is derived from the key, so a name or a document cannot claim someone else's. */
export const memberIdOf = (publicKey: string): string =>
  crypto.createHash("sha256").update(Buffer.from(publicKey, "base64")).digest().subarray(0, 12).toString("base64url");

const privateObject = (privateKey: string): crypto.KeyObject =>
  crypto.createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" });

export { signedText };

export function signText(privateKey: string, message: string): string {
  return crypto
    .sign("sha256", Buffer.from(message, "utf8"), { key: privateObject(privateKey), dsaEncoding: "ieee-p1363" })
    .toString("base64");
}

export const verifyText = (publicKey: string, message: string, signature: string): boolean =>
  verifyDeviceSignature(publicKey, message, signature);

function x963Public(publicKey: string): crypto.KeyObject {
  const raw = Buffer.from(publicKey, "base64");
  return crypto.createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"),
      y: raw.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  });
}

function wrapKey(shared: Buffer, ephemeral: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", shared, ephemeral, Buffer.from(POND_WRAP_INFO), 32));
}

/** Seals `value` to one member's public key (ephemeral ECDH, HKDF, AES-256-GCM): the rotated pond key's envelope. */
export function sealToMember(publicKey: string, value: unknown): string {
  const eph = entropy.keyPair();
  const ephPub = eph.x963;
  const shared = crypto.diffieHellman({
    privateKey: privateObject(eph.privateDer.toString("base64")),
    publicKey: x963Public(publicKey),
  });
  const key = wrapKey(shared, ephPub);
  const nonce = entropyBytes(NONCE_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value), "utf8")), cipher.final()]);
  return Buffer.concat([ephPub, nonce, body, cipher.getAuthTag()]).toString("base64");
}

export function openFromMember<T = unknown>(privateKey: string, box: string): T {
  const raw = Buffer.from(box, "base64");
  if (raw.length < X963_BYTES + NONCE_BYTES + TAG_BYTES) throw new Error("box too short");
  const ephPub = raw.subarray(0, X963_BYTES);
  const shared = crypto.diffieHellman({
    privateKey: privateObject(privateKey),
    publicKey: x963Public(ephPub.toString("base64")),
  });
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    wrapKey(shared, ephPub),
    raw.subarray(X963_BYTES, X963_BYTES + NONCE_BYTES),
  );
  decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
  const plain = Buffer.concat([
    decipher.update(raw.subarray(X963_BYTES + NONCE_BYTES, raw.length - TAG_BYTES)),
    decipher.final(),
  ]);
  return JSON.parse(plain.toString("utf8")) as T;
}

/** The invite's one-time secret, proved without sending it. */
export const joinProof = (secret: string, requestId: string, publicKey: string): string =>
  crypto.createHmac("sha256", Buffer.from(secret, "base64url")).update(`${requestId}\n${publicKey}`).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** One JSON file, mode 0600, replaced atomically. Its contents (keys) are never logged or put in an error. */
export class SecretFile<T> {
  private value: T;

  constructor(
    private readonly file: string,
    fallback: () => T,
  ) {
    try {
      this.value = JSON.parse(fs.readFileSync(file, "utf8")) as T;
    } catch {
      this.value = fallback();
    }
  }

  get data(): T {
    return this.value;
  }

  save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.value), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    fs.chmodSync(this.file, 0o600);
  }
}
