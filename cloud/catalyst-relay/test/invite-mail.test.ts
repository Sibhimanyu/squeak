// The invitation email (issue #132, docs/mocks/2026-11-26/invite-landing/email.png): what it says, and what it must never say.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { buildInviteMail } = require(`${fn}mail.js`);

const URL_ = "https://squeak.onslate.in/invite?code=Zm9vYmFy";
const ADDRESS = "asha.lee@gmail.com";
const mail = (over: Record<string, unknown> = {}) =>
  buildInviteMail({
    inviterName: "Sibhi",
    pondName: "greenroom",
    email: ADDRESS,
    url: URL_,
    members: ["Sibhi", "Asha", "Dev"],
    expiresAt: Date.UTC(2026, 11, 3, 12),
    ...over,
  }) as { subject: string; text: string; html: string };

describe("invitation email", () => {
  it("names the masked address and the expiry date, and the full address nowhere", () => {
    const m = mail();
    for (const body of [m.text, m.html, m.subject]) {
      expect(body).not.toContain(ADDRESS);
      expect(body).not.toContain("asha.lee");
    }
    expect(m.text).toContain("This invitation is for a***@g***.com and expires on 3 December 2026.");
    expect(m.html).toContain("This invitation is for a***@g***.com and expires on 3 December 2026.");
  });
});
