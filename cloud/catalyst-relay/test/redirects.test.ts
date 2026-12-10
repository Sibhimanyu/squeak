// The two forwards to Squeak for Web (#133): the Catalyst client page `/app/index.html` and Firebase's squeak-mac.web.app (`/join`
// and every other path). Both serve the one page in cloud/catalyst-relay/client; the script is run here as a browser would run
// it, at each address, and must land on https://squeak.onslate.in with an invite's code kept.
import fs from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const read = (rel: string) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const SCRIPT = read("cloud/catalyst-relay/client/redirect.js");

/** Runs the page's script at `href` the way a browser does; returns where it sent the browser and what the button points at. */
function visit(href: string): { replaced: string; button: string } {
  const u = new URL(href);
  const out = { replaced: "", button: "" };
  const go = { href: "" };
  const sandbox: Record<string, unknown> = {
    URLSearchParams,
    encodeURIComponent,
    document: { getElementById: (id: string) => (id === "go" ? go : null) },
    location: {
      pathname: u.pathname,
      search: u.search,
      hash: u.hash,
      replace: (to: string) => void (out.replaced = to),
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SCRIPT, sandbox);
  out.button = go.href;
  return out;
}

const APP = "https://squeak-60083782173.development.catalystserverless.in/app/index.html";
const JOIN = "https://squeak-mac.web.app/join";

describe("/app/index.html on the relay's Catalyst domain", () => {
  it("forwards a bare visit to the app", () => {
    expect(visit(APP).replaced).toBe("https://squeak.onslate.in/");
  });

  it("keeps an invite code, whichever way the link carries it", () => {
    for (const href of [`${APP}?code=inv_123`, `${APP}#inv_123`, `${APP}#code=inv_123`]) {
      expect(visit(href).replaced).toBe("https://squeak.onslate.in/invite?code=inv_123");
    }
  });
});

describe("squeak-mac.web.app/join", () => {
  it("never lets a code carry anything but its own characters into the address", () => {
    const sent = visit(`${JOIN}?code=${encodeURIComponent("x&y=1#/../evil")}`).replaced;
    // Not a code: it is not made into an invite address; it travels as the inert query it came as.
    expect(sent.startsWith("https://squeak.onslate.in/?code=")).toBe(true);
    expect(sent).not.toContain("/invite");
    expect(visit(`${JOIN}#a<script>`).replaced.startsWith("https://squeak.onslate.in/#")).toBe(true);
  });
});
