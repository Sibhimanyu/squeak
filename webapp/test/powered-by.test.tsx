// @vitest-environment jsdom
import { render } from "preact";
import { describe, expect, it } from "vitest";
import type { PondSummary } from "../../src/shared/shapes.js";
import { FLOTILLA_SITE, PoweredByFlotilla } from "../src/views/PoweredByFlotilla.js";
import { PondScreen } from "../src/views/Pond.js";

const pond = (shared: boolean): PondSummary => ({
  pondId: "p1",
  name: "Roadmap",
  ownerName: "Asha",
  ownerKey: "k",
  mine: false,
  role: "member",
  shared,
  lastActivityAt: 0,
  seqHead: 0,
  counts: { members: 2, ducks: 0 },
});

const draw = (shared: boolean): HTMLElement => {
  const root = document.createElement("div");
  render(
    <PondScreen
      route={{ name: "pond", pondId: "p1", tab: "room" }}
      pond={pond(shared)}
      session={null}
      connection="live"
      onSeen={() => {}}
    />,
    root,
  );
  return root;
};

describe("Powered by Flotilla", () => {
  it("is one link to the Flotilla site, with the one-colour mark", () => {
    const root = document.createElement("div");
    render(<PoweredByFlotilla />, root);
    const a = root.querySelector<HTMLAnchorElement>("a.powered-by")!;
    expect(a.getAttribute("href")).toBe("https://sibhimanyu.github.io/flotilla/");
    expect(FLOTILLA_SITE).toBe("https://sibhimanyu.github.io/flotilla/");
    expect(a.rel).toContain("noopener");
    expect(a.target).toBe("_blank");
    expect(a.textContent).toContain("Powered by Flotilla");
    expect(a.querySelector("svg g")!.getAttribute("fill")).toBe("currentColor");
  });

  it("shows in a shared Pond's footer and not in a Pond that is not shared", () => {
    expect(draw(true).querySelector("footer a.powered-by")).not.toBeNull();
    expect(draw(false).querySelector("a.powered-by")).toBeNull();
  });
});
