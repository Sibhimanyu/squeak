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
