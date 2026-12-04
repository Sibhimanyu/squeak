import { describe, expect, it, vi } from "vitest";

import { StateAssembler } from "./state-assembler.js";

const provider = (name: string, slice: Record<string, unknown>) => ({ name, provide: () => slice });

describe("StateAssembler", () => {
  it("merges slices in provider order; a later key overwrites in place", () => {
    const state = StateAssembler.of([provider("a", { x: 1, y: 2 }), provider("b", { z: 3, x: 9 })]).build();
    expect(JSON.stringify(state)).toBe('{"x":9,"y":2,"z":3}');
  });

  it("reuses a body inside the TTL, rebuilds after it, and keeps the ETag of an identical body", () => {
    let now = 0;
    const onBuilt = vi.fn();
    const assembler = StateAssembler.of([provider("same", { n: "same" })], { now: () => now, onBuilt });
    const first = assembler.entry();
    now = 749;
    expect(assembler.entry()).toBe(first);
    expect(onBuilt).toHaveBeenCalledTimes(1);
    now = 750;
    const second = assembler.entry();
    expect(second).not.toBe(first);
    expect(second.etag).toBe(first.etag);
    expect(onBuilt).toHaveBeenCalledTimes(2);
  });

  it("with a safety net, a clean cache is reused past the TTL; invalidate or the net forces a rebuild", () => {
    let now = 0;
    const read = vi.fn(() => ({ v: 1 }));
    const assembler = StateAssembler.fromReader(read, { now: () => now, staleAfterMs: 3000 });
    assembler.entry();
    now = 2999;
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(1);
    assembler.invalidate();
    now = 3500; // dirty: rebuilt as soon as the TTL allows
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(2);
    now = 3500 + 2999;
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(2);
    now = 3500 + 3000;
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("invalidate notifies listeners, and a throwing listener does not stop the signal", () => {
    const assembler = StateAssembler.fromReader(() => ({}));
    const seen = vi.fn();
    assembler.onInvalidated(() => {
      throw new Error("x");
    });
    const off = assembler.onInvalidated(seen);
    assembler.invalidate();
    off();
    assembler.invalidate();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("gives a changed body a new ETag, and ignores a throwing onBuilt", () => {
    let now = 0;
    let value = "a";
    const assembler = StateAssembler.of([{ name: "v", provide: () => ({ value }) }], {
      now: () => now,
      onBuilt: () => {
        throw new Error("warm failed");
      },
    });
    const first = assembler.entry();
    value = "b";
    now = 1000;
    expect(assembler.entry().etag).not.toBe(first.etag);
  });

  it("wraps a bare reader under the same cache", () => {
    const read = vi.fn(() => ({ ok: true }));
    const assembler = StateAssembler.fromReader(read, { ttlMs: 60_000 });
    assembler.entry();
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(1);
  });
});
