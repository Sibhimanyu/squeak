// Test-only: sets a bridge up with a channel and a pending device, the way the retired QR flow did. Never imported by src code.
import { pairingCode } from "./remote-crypto.js";
import type { RemoteBridge } from "./remote-bridge.js";

interface Internals {
  config: { channelId: string; key: string } | null;
  createChannel(): { channelId: string; key: string };
  pairingPayload(config: unknown): { c: string; k: string; p?: string; n: string; v: number; r?: string };
  pending: Map<string, unknown>;
  now(): number;
  schedule(ms: number): void;
}

/** Makes the channel on first use and returns the key material a phone would hold (`c`, `k`, ...). */
export function openTestChannel(bridge: RemoteBridge) {
  const inner = bridge as unknown as Internals;
  const config = inner.config ?? inner.createChannel();
  inner.schedule(0);
  return inner.pairingPayload(config);
}

/** Puts a device in the Mac's pending list, as a phone's request once did; approve it with `bridge.approve(id)`. */
export function requestTestPairing(bridge: RemoteBridge, id: string, name: string, publicKey: string): void {
  const inner = bridge as unknown as Internals;
  inner.pending.set(id, {
    id,
    name,
    publicKey,
    code: pairingCode(publicKey),
    requestedAt: new Date(inner.now()).toISOString(),
  });
}
