import { describe, expect, it } from "vitest";
import { setupReadiness, type SetupFacts } from "./setup-readiness.js";

const ok: SetupFacts = {
  mode: "gateway",
  gateway: { state: "ok", updateAvailable: false },
  callee: "101",
  defaultCallee: null,
  pin: "set",
  naturalInstalled: false,
  lastTestStatus: "answered",
};
const states = (f: SetupFacts) => Object.fromEntries(setupReadiness(f).steps.map((s) => [s.id, s.state]));

describe("phone-call readiness (05.25)", () => {
  it("is ready when every required step is done; the realistic voice is optional", () => {
    expect(setupReadiness(ok)).toMatchObject({ ready: true, left: 0 });
    expect(states(ok).realisticVoice).toBe("todo");
  });

  it("a fresh Mac with no gateway leaves the gateway, add-on, extension, PIN and test call", () => {
    const r = setupReadiness({
      mode: "off",
      gateway: { state: "none", updateAvailable: false },
      callee: null,
      defaultCallee: null,
      pin: "none",
      naturalInstalled: false,
    });
    expect(r.left).toBe(5);
    expect(r.steps.map((s) => [s.id, s.state])).toEqual([
      ["gateway", "todo"],
      ["addonUpdate", "blocked"],
      ["extensionToRing", "blocked"],
      ["pin", "blocked"],
      ["realisticVoice", "blocked"],
      ["testCall", "blocked"],
    ]);
  });

  it("an available add-on update is a step left; a PIN turned off on purpose is done", () => {
    const r = setupReadiness({ ...ok, gateway: { state: "ok", updateAvailable: true }, pin: "off" });
    expect(states({ ...ok, gateway: { state: "ok", updateAvailable: true }, pin: "off" })).toMatchObject({
      addonUpdate: "todo",
      pin: "done",
    });
    expect(r).toMatchObject({ ready: false, left: 1 });
  });

  it("direct mode has no gateway steps; a ringing test is working, an unanswered one is still to do", () => {
    const direct = { ...ok, mode: "direct" as const, gateway: null };
    expect(setupReadiness(direct).steps.map((s) => s.id)).not.toContain("gateway");
    expect(states({ ...direct, lastTestStatus: "ringing" }).testCall).toBe("working");
    expect(states({ ...direct, lastTestStatus: "unanswered" }).testCall).toBe("todo");
  });

  it("the test call waits for the gateway and the extension", () => {
    expect(states({ ...ok, gateway: { state: "stale", updateAvailable: false } }).testCall).toBe("blocked");
    expect(states({ ...ok, callee: null }).testCall).toBe("blocked");
  });
});
