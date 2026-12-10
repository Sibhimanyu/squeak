import { describe, expect, it } from "vitest";
import { normaliseRemote } from "./remote.js";

describe("normaliseRemote", () => {
  it.each([
    ["https://github.com/Acme/Payments.git", "github.com/acme/payments"],
    ["https://ghp_token@github.com/acme/payments", "github.com/acme/payments"],
    ["git@github.com:Acme/Payments.git", "github.com/acme/payments"],
    ["ssh://git@gitlab.example.com:2222/team/app.git/", "gitlab.example.com/team/app"],
    ["github.com/acme/payments", "github.com/acme/payments"],
    ["acme/payments", "github.com/acme/payments"],
  ])("writes %s as %s", (input, expected) => {
    expect(normaliseRemote(input)).toBe(expected);
  });

  it("gives an HTTPS and an SSH clone of one repository the same Pond key", () => {
    expect(normaliseRemote("git@github.com:acme/payments.git")).toBe(
      normaliseRemote("https://github.com/acme/payments"),
    );
  });
});
