import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { InviteRecord, InviteState } from "./invites-port.js";
import { AnnouncedInvites, buildPeople, owedLines, POND_CAP } from "./pond-people.js";
import type { MemberView } from "./service.js";

const member = (over: Partial<MemberView>): MemberView => ({
  id: "m1",
  name: "Sibhi",
  email: "sibhi@example.com",
  role: "owner",
  nest: null,
  nestName: null,
  client: "mac",
  online: true,
  you: true,
  ...over,
});
const invite = (state: InviteState, over: Partial<InviteRecord> = {}): InviteRecord => ({
  id: `i-${state}`,
  email: `${state}@example.com`,
  role: "member",
  state,
  invitedBy: "u1",
  createdAt: 1000,
  expiresAt: 9000,
  settledAt: state === "pending" ? 0 : 2000,
  ...over,
});

describe("the People view", () => {
  it("never draws an email address as a name, including a member saved with their email as the name", () => {
    const view = buildPeople(
      [member({}), member({ id: "m2", name: "asha.rao@example.com", email: "asha.rao@example.com", you: false })],
      [invite("joined", { email: "bea@example.com", userId: "u2" })],
    );
    expect(view.members.map((m) => m.name)).toEqual(["Sibhi", "Asha", "Bea"]);
    expect(view.members.every((m) => !m.name.includes("@"))).toBe(true);
  });

  it("draws the host's members and passes the relay's invites through untouched", () => {
    const invites = (["pending", "declined", "expired", "withdrawn"] as const).map((s) => invite(s));
    const view = buildPeople(
      [
        member({}),
        member({
          id: "m2",
          name: "Asha",
          email: "asha@example.com",
          role: "viewer",
          online: false,
          you: false,
          lastSeenAt: 5,
        }),
      ],
      invites,
    );
    expect(view.cap).toBe(POND_CAP);
    expect(view.members.map((m) => [m.name, m.role, m.online, m.lastSeenAt, m.you])).toEqual([
      ["Sibhi", "owner", true, null, true],
      ["Asha", "viewer", false, 5, false],
    ]);
    expect(view.invites).toEqual(invites);
  });
});

describe("Room lines for invites", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  it("remembers what it told across restarts, per Pond, in a private file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "invite-lines-"));
    dirs.push(dir);
    const first = new AnnouncedInvites(dir);
    first.mark("p1", "i1", "joined");
    first.mark("p1", "i2", "declined");
    first.mark("p2", "i3", "joined");
    const again = new AnnouncedInvites(dir);
    expect(again.of("p1")).toEqual({ i1: "joined", i2: "declined" });
    expect(again.of("p2")).toEqual({ i3: "joined" });
    expect(owedLines([invite("joined", { id: "i1" })], again.of("p1"))).toEqual([]);
    expect(fs.statSync(path.join(dir, "invite-lines.json")).mode & 0o777).toBe(0o600);
    fs.writeFileSync(path.join(dir, "invite-lines.json"), "not json");
    expect(new AnnouncedInvites(dir).of("p1")).toEqual({});
  });
});
