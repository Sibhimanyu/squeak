// @vitest-environment jsdom
// The header's avatar menu and the sign-in screen: what a person can open, close and press.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "preact/test-utils";
import { render } from "preact";
import { ProfileMenu } from "../src/profile-menu";
import { App } from "../src/app";
import { logoutUrl } from "../src/session";

const me = { userId: "u1", name: "Sibhi Raj", email: "sibhi@x.com" };
let host: HTMLElement | null = null;
afterEach(() => {
  if (host) render(null, host);
  host?.remove();
  host = null;
});
const mount = async (ui: preact.VNode) => {
  host = document.createElement("div");
  document.body.append(host);
  await act(() => render(ui, host!));
  return host;
};
const trigger = () => host!.querySelector<HTMLButtonElement>(".profile-trigger")!;

describe("the profile menu", () => {
  it("opens from the avatar with name, email and Sign out, and closes on Escape and on an outside press", async () => {
    const out = vi.fn();
    await mount(<ProfileMenu me={me} onSignOut={out} />);
    expect(host!.querySelector(".profile-card")).toBeNull();
    await act(() => trigger().click());
    const card = host!.querySelector(".profile-card")!;
    expect(card.textContent).toContain("Sibhi Raj");
    expect(card.textContent).toContain("sibhi@x.com");
    await act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(host!.querySelector(".profile-card")).toBeNull();
    await act(() => trigger().click());
    await act(() => void document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(host!.querySelector(".profile-card")).toBeNull();
    await act(() => trigger().click());
    await act(() => host!.querySelector<HTMLButtonElement>(".profile-card button")!.click());
    expect(out).toHaveBeenCalledOnce();
  });
});

describe("the sign-in screen", () => {
  it("offers Zoho and email only", async () => {
    const config = {
      env: "t",
      appOrigin: "https://app.test",
      relayBase: "https://api.test",
      signInBase: "https://login.test",
    };
    const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    await mount(<App config={config} storage={storage} />);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    const labels = [...host!.querySelectorAll(".providers button")].map((b) => b.textContent);
    expect(labels).toEqual(["Continue with Zoho", "Continue with email"]);
  });

  it("signs out through the login origin, which ends the hosted session and returns to the app", () => {
    const url = new URL(
      logoutUrl({
        env: "t",
        appOrigin: "https://app.test",
        relayBase: "https://api.test",
        signInBase: "https://login.test/server/x",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://login.test/server/x/account/logout");
    expect(url.searchParams.get("return")).toBe("https://app.test/");
  });
});
