import type { CloudStore } from "../cloud/store.js";
import { logger } from "../utils/logger.js";
import type { Quota } from "../utils/quota.js";
import { memberIdOf, randomKey, sealToMember, signedText, signText } from "./crypto.js";
import type { Action, Context } from "./permissions.js";
import type { PondEnding } from "./pond-ending.js";
import { hasRole, isGrantableRole, isOwnerMember, isViewerMember } from "./pond-standing.js";
import type { AnnouncedInvites } from "./pond-people.js";
import type { InviteRecord } from "./invites-port.js";
import type { PondRelay, TokenScope } from "./relay.js";
import { offlineWrite } from "./writes.js";
import type { HeldToken, Identity, LocalPond } from "./service.js";
import {
  FlotillaError,
  MAX_DEVICES_PER_MEMBER,
  devicesOf,
  memberOfDevice,
  readDeviceGone,
  readDeviceRequest,
  readPeopleNote,
  type MemberDevice,
  type MemberDoc,
  type PeopleNote,
  type PondMeta,
  type Role,
  type RippleKind,
} from "./types.js";
import { personName } from "../native/room-voice.js";

// Membership: who is in a Pond and the keys that say so. Removing a member or a device, changing a role, rotating the
// pond key, sealing it (and a relay token) to each device, the Owner's pass over device requests and the web's people
// notes, and a member's leave. Split out of FlotillaService (05.10b): the bodies are the ones that lived there; what they
// reached into `this` for is the `MembershipHost` below. FlotillaService keeps every public name and delegates.

export const LOCAL_ONLY = "This pond is only on this Mac until you invite someone.";
/** A device request the relay wrote is honoured this long (the device's read token lives as long). */
const DEVICE_REQUEST_MAX_MS = 24 * 60 * 60_000;
/** A scoped token lasts as long as the relay allows; the owner's Mac renews it when under 3 days remain. */
const TOKEN_TTL_SEC = 30 * 24 * 3600;
const TOKEN_RENEW_MS = 3 * 24 * 3600_000;

/** A P-256 public point as standard base64 (x963, 65 bytes, starts 0x04), or null: what a device request's keys must be. */
function canonicalPoint(key: string): string | null {
  const raw = Buffer.from(key, "base64");
  if (raw.length !== 65 || raw[0] !== 0x04) return null;
  try {
    sealToMember(raw.toString("base64"), {});
  } catch {
    return null;
  }
  return raw.toString("base64");
}

/** What Membership asks of the service that owns the rest of the Pond. */
export interface MembershipHost {
  /** The relay's token port, if this Mac has one. */
  relay(): PondRelay | null | undefined;
  identity(): Identity & { id: string };
  now(): number;
  emit(event: "changed" | "departed" | "rotated", pondId: string): void;
  endings: PondEnding;
  /** The Owner's device-add rate limit (a stolen account token cannot spray keys). */
  deviceAdds: Quota;
  /** The people the relay's invite record says joined and are no Member yet, per pond. */
  joining(): Map<string, Map<string, InviteRecord>>;
  told(): AnnouncedInvites;
  activePond(pondId: string): LocalPond;
  allow(pond: LocalPond, action: Action, ctx: Context, message?: string): void;
  standing(pond: LocalPond): { owner: boolean };
  members(pond: LocalPond): Promise<Map<string, MemberDoc>>;
  storeOf(pond: LocalPond): CloudStore;
  docPath(pondId: string, kind: string, doc: string): string;
  writeMember(pond: LocalPond, member: MemberDoc): Promise<void>;
  put(pond: LocalPond, kind: string, docId: string, value: unknown): Promise<void>;
  ripple(pondId: string, text: string, onBehalf?: { id: string; name: string }, kind?: RippleKind): Promise<string>;
  save(): void;
  settleIndex(pondId: string): Promise<void>;
  indexAccounts(pond: LocalPond, add: string[], remove: string[]): Promise<void>;
  ownAccountId(): Promise<string | null>;
  deletePond(pondId: string): Promise<void>;
  queueForOwner(pondId: string, act: Record<string, unknown>): Promise<string>;
  forgetPond(pondId: string): void;
}

export class Membership {
  constructor(private readonly host: MembershipHost) {}

  /** A pond-scoped token for a member of a Catalyst pond, or undefined where there is no relay or the Pond is not on Catalyst. */
  async tokenFor(pond: LocalPond, member: MemberDoc, device?: MemberDevice): Promise<HeldToken | undefined> {
    const relay = this.host.relay();
    if (!relay || (pond.location as { provider?: string } | null)?.provider !== "catalyst") return undefined;
    // A token belongs to one device (so one device can be ended); a member's other devices keep theirs.
    const holder = device?.id ?? member.id;
    const nest = device ? (device.nest ?? null) : member.nest;
    const client = device ? device.client : member.client;
    const scope: TokenScope = nest !== null && client !== "web" && client !== "ios" ? "member" : "guest";
    let issued;
    try {
      issued = await relay.issue(pond.id, holder, scope, TOKEN_TTL_SEC);
    } catch {
      throw new FlotillaError("The relay would not give that member access; try again.", 503);
    }
    (pond.issued ??= {})[holder] = { expiresAt: issued.expiresAt, scope };
    this.host.save();
    return { value: issued.token, expiresAt: issued.expiresAt };
  }

  /** The pond key, sealed to every device of a member (device one by its member id, the others by their own). */
  async sendKeyTo(pond: LocalPond, member: MemberDoc): Promise<void> {
    for (const device of devicesOf(member)) await this.sendKeyToDevice(pond, member, device);
  }

  async sendKeyToDevice(pond: LocalPond, member: MemberDoc, device: MemberDevice): Promise<void> {
    const docPath = this.host.docPath(pond.id, "keys", device.id);
    const primary = device.id === member.id;
    const token = await this.tokenFor(pond, member, primary ? undefined : device);
    // Every version the Pond has had, not only the newest: a new member or device reads the history that came before it.
    const box = sealToMember(device.boxKey, {
      version: pond.current,
      key: pond.keys[String(pond.current)],
      versions: pond.keys,
      ...(token ? { token } : {}),
    });
    const id = this.host.identity();
    await this.host.storeOf(pond).set(docPath, {
      box,
      sig: signText(id.privateKey, signedText(docPath, box)),
      device: id.id,
      at: this.host.now(),
    });
  }

  async sendRemoval(pond: LocalPond, member: MemberDoc, only?: MemberDevice, deleted = false): Promise<void> {
    for (const device of only ? [only] : devicesOf(member)) {
      const docPath = this.host.docPath(pond.id, "keys", device.id);
      const box = sealToMember(device.boxKey, deleted ? { removed: true, deleted: true } : { removed: true });
      const id = this.host.identity();
      await this.host.storeOf(pond).set(docPath, {
        box,
        sig: signText(id.privateKey, signedText(docPath, box)),
        device: id.id,
        at: this.host.now(),
      });
    }
  }

  /** Before a member's token lapses, the owner's Mac issues a new one and writes it into their keys document. */
  async renewTokens(pond: LocalPond): Promise<void> {
    const due = Object.entries(pond.issued ?? {}).filter(([, t]) => t.expiresAt - this.host.now() < TOKEN_RENEW_MS);
    if (due.length === 0) return;
    const members = await this.host.members(pond);
    for (const [holder] of due) {
      const member = memberOfDevice(members, holder);
      const device = member ? devicesOf(member).find((d) => d.id === holder) : undefined;
      if (member && device && holder !== this.host.identity().id) await this.sendKeyToDevice(pond, member, device);
      else delete pond.issued![holder];
    }
    this.host.save();
  }

  /** Removes a member and rotates the pond key: a new key goes only to those who remain. */
  removeMember(pondId: string, memberId: string): Promise<void> {
    return offlineWrite(() => this.removeMemberNow(pondId, memberId));
  }

  private async removeMemberNow(pondId: string, memberId: string): Promise<void> {
    await this.host.endings.removeMember(pondId, memberId);
  }

  /**
   * One device of a member, by the owner (a lost phone or Mac). The device id must name one of the member's devices, so a
   * stale or guessed id removes nobody. A member's last device is the member: that is `removeMember`. Otherwise the device's
   * token ends, it gets a "removed" note, the member document drops it, and the pond key rotates so it opens nothing new.
   */
  removeDevice(pondId: string, memberId: string, deviceKeyId: string): Promise<void> {
    return offlineWrite(() => this.removeDeviceNow(pondId, memberId, deviceKeyId));
  }

  private async removeDeviceNow(pondId: string, memberId: string, deviceKeyId: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "remove-member", {}, "Only an owner can remove a member.");
    const member = (await this.host.members(pond)).get(memberId);
    const device = member ? devicesOf(member).find((d) => d.id === deviceKeyId) : undefined;
    if (!member || !device) throw new FlotillaError("No such device.", 404);
    if (devicesOf(member).length === 1) {
      await this.removeAndRotate(pondId, memberId, (gone) => `removed ${gone.name}'s Mac`);
      return;
    }
    await this.removeOneDevice(pondId, memberId, deviceKeyId);
  }

  private async removeOneDevice(pondId: string, memberId: string, deviceId: string): Promise<void> {
    const key = `${pondId}/${memberId}/${deviceId}`;
    const running = this.removing.get(key);
    if (running) return running;
    const run = this.removeOneDeviceOnce(pondId, memberId, deviceId).finally(() => this.removing.delete(key));
    this.removing.set(key, run);
    return run;
  }

  private async removeOneDeviceOnce(pondId: string, memberId: string, deviceId: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "remove-member", {}, "Only an owner can remove a member.");
    const members = await this.host.members(pond);
    const member = members.get(memberId);
    const device = member ? devicesOf(member).find((d) => d.id === deviceId) : undefined;
    if (!member || !device) throw new FlotillaError("No such device.", 404);
    await this.revokeToken(pond, device.id, "Squeak couldn't end that device's access. Try again.");
    await this.sendRemoval(pond, member, device).catch(() => undefined);
    await this.dropDeviceRequest(pond, device.id);
    const left: MemberDoc =
      device.id === member.id
        ? { ...member, primaryRetired: true }
        : { ...member, devices: (member.devices ?? []).filter((d) => d.id !== device.id) };
    if (left.devices?.length === 0) delete left.devices;
    await this.host.writeMember(pond, left);
    members.set(left.id, left);
    pond.rotationPending = true;
    this.host.save();
    await this.rotate(pond, members);
    delete pond.rotationPending;
    this.host.save();
  }

  /** A member removes one of their own devices (any of them, this one included): the owner's Mac does it when it reads this. */
  async removeOwnDevice(pondId: string, deviceId: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    if (this.host.standing(pond).owner)
      throw new FlotillaError("An owner has one Mac here: delete the pond instead.", 409);
    const members = await this.host.members(pond);
    const me = memberOfDevice(members, this.host.identity().id);
    if (!me || !devicesOf(me).some((d) => d.id === deviceId)) throw new FlotillaError("No such device.", 404);
    if (devicesOf(me).length === 1)
      throw new FlotillaError("That is your only device here: leave the pond instead.", 409);
    await this.host.queueForOwner(pondId, { removeDevice: deviceId });
    if (deviceId === this.host.identity().id) this.host.forgetPond(pondId);
  }

  /**
   * An owner's Mac adds a device the relay says belongs to a member's account. The relay wrote the request (no client
   * token can write that kind), so its `userId` is the verified account; it is added only when a member document of this
   * pond carries that same `accountId`, as the relay's own record is checked. The pond key reaches the
   * device sealed to its own key before the member document lists it. A member with no `accountId` cannot attach devices.
   */
  async adoptDeviceRequests(pond: LocalPond): Promise<void> {
    const store = this.host.storeOf(pond) as CloudStore & {
      listRaw?: (collection: string) => Promise<Array<{ id: string; doc: unknown }>>;
    };
    if ((pond.location as { provider?: string } | null)?.provider !== "catalyst" || typeof store.listRaw !== "function")
      return;
    const rows = await store.listRaw(`channels/${pond.id}/devreqs`);
    if (rows.length === 0) return;
    const members = await this.host.members(pond);
    const byAccount = new Map<string, MemberDoc>();
    for (const m of members.values()) if (m.accountId && !isOwnerMember(m)) byAccount.set(m.accountId, m);
    // The Owner's own devices (their browser, another Mac) are adopted too, by the same rule: the relay says which account
    // asked, and that account is this Mac's own (relay-attested). The signing key stays on this one Mac.
    const ownerMember = this.host.standing(pond).owner ? members.get(this.host.identity().id) : undefined;
    const ownAccount = ownerMember ? await this.host.ownAccountId() : null;
    if (ownerMember && ownAccount) byAccount.set(ownAccount, ownerMember);
    const now = this.host.now();
    for (const row of rows) {
      const note = readPeopleNote(row.doc);
      if (note && note.reqId === row.id) {
        await this.applyPeopleNote(pond, members, note);
        for (const [id, m] of [...members])
          if (m.accountId === note.userId && !isOwnerMember(m) && note.act !== "role") members.delete(id);
        if (note.act !== "role") byAccount.delete(note.userId);
        await this.dropDeviceRequest(pond, row.id);
        continue;
      }
      const gone = readDeviceGone(row.doc);
      if (gone && gone.deviceId === row.id) {
        await this.dropAccountDevice(pond, members, gone.deviceId);
        await this.dropDeviceRequest(pond, row.id);
        continue;
      }
      const req = readDeviceRequest(row.doc);
      if (!req || req.reqId !== row.id) {
        await this.dropDeviceRequest(pond, row.id);
        continue;
      }
      const publicKey = canonicalPoint(req.publicKey);
      const boxKey = canonicalPoint(req.boxKey);
      const member = byAccount.get(req.userId);
      // A person who joined in the cloud (the relay's invite record says so) and is no Member here yet: this is their first device.
      const invite = member
        ? undefined
        : [...(this.host.joining().get(pond.id)?.values() ?? [])].find((i) => i.userId === req.userId);
      if (
        !publicKey ||
        !boxKey ||
        (!member && !invite) ||
        memberIdOf(publicKey) !== req.reqId ||
        now - req.at > DEVICE_REQUEST_MAX_MS
      ) {
        await this.dropDeviceRequest(pond, row.id);
        continue;
      }
      if (!member && invite) {
        if (boxKey !== publicKey) {
          await this.dropDeviceRequest(pond, row.id);
          continue;
        }
        if (this.host.deviceAdds.full(pond.id, now)) break;
        const doc: MemberDoc = {
          id: req.reqId,
          name: personName(invite.name || req.name, invite.email),
          email: invite.email,
          accountId: invite.userId!,
          publicKey,
          role: invite.role,
          nest: req.nest,
          ...(req.client === "mac" ? {} : { client: "web" as const }),
          addedAt: now,
        };
        try {
          await this.sendKeyToDevice(pond, doc, devicesOf(doc)[0]!);
          await this.host.writeMember(pond, doc);
          this.host.told().markAdmitted(pond.id, invite.id);
        } catch (error) {
          logger.warn("could not make a joined person a member", { pond: pond.id, error: String(error) });
          continue;
        }
        this.host.deviceAdds.record(pond.id, now);
        members.set(doc.id, doc);
        byAccount.set(invite.userId!, doc);
        this.host.joining().get(pond.id)?.delete(invite.id);
        await this.dropDeviceRequest(pond, row.id);
        this.host.emit("changed", pond.id);
        continue;
      }
      if (!member) continue;
      const have = devicesOf(member).find((d) => d.id === req.reqId);
      if (have) {
        // Asked again (it lost its state): the key is sent again, nothing else changes.
        await this.sendKeyToDevice(pond, member, have).catch(() => undefined);
        await this.dropDeviceRequest(pond, row.id);
        continue;
      }
      if (devicesOf(member).length >= MAX_DEVICES_PER_MEMBER) {
        await this.dropDeviceRequest(pond, row.id);
        continue;
      }
      if (this.host.deviceAdds.full(pond.id, now)) break;
      const device: MemberDevice = {
        id: req.reqId,
        publicKey,
        boxKey,
        client: req.client,
        nest: req.nest,
        addedAt: now,
      };
      const next: MemberDoc = { ...member, devices: [...(member.devices ?? []), device] };
      try {
        await this.sendKeyToDevice(pond, next, device);
        await this.host.writeMember(pond, next);
      } catch (error) {
        logger.warn("could not add a member's device", { pond: pond.id, error: String(error) });
        continue;
      }
      this.host.deviceAdds.record(pond.id, now);
      members.set(next.id, next);
      byAccount.set(req.userId, next);
      await this.dropDeviceRequest(pond, row.id);
      this.host.emit("changed", pond.id);
    }
  }

  /**
   * A Pond's People were changed from the web (Owner: remove, role, delete; Member: leave). The relay already ended the cloud
   * side (membership, index row, tokens); this Mac finishes what needs its keys: the member document, the key rotation, the
   * Room line, and for a delete the sealed documents. The note's account says which member, by `accountId`.
   */
  private async applyPeopleNote(pond: LocalPond, members: Map<string, MemberDoc>, note: PeopleNote): Promise<void> {
    if (note.act === "delete") {
      await this.host
        .deletePond(pond.id)
        .catch((error) =>
          logger.warn("could not delete a pond the web ended", { pond: pond.id, error: String(error) }),
        );
      return;
    }
    const target = [...members.values()].find((m) => m.accountId === note.userId && !isOwnerMember(m));
    if (!target) return;
    if (note.act === "role") {
      await this.changeRole(pond.id, target.id, note.role!).catch(() => undefined);
      return;
    }
    // Final at once in the relay already; this Mac drops the Member, rotates the key, says it in the Room and remembers them.
    await this.applyAccountGone(pond.id, note.userId, note.act === "leave" ? "left" : "removed").catch((error) =>
      logger.warn("could not finish a removal the web ended", { pond: pond.id, error: String(error) }),
    );
  }

  /**
   * The account removed a device (Settings > Your devices): the relay already refuses its tokens and left a note here. The
   * Owner's Mac drops the device from its member, seals it a removal and rotates the key, so it can read nothing new. A
   * rotation that did not finish is finished by the next pass. Nothing is said in the Pond.
   */
  private async dropAccountDevice(pond: LocalPond, members: Map<string, MemberDoc>, deviceId: string): Promise<void> {
    const member = memberOfDevice(members, deviceId);
    const device = member ? devicesOf(member).find((d) => d.id === deviceId) : undefined;
    // The Owner's own signing Mac is never dropped by a note about it: the Pond lives there. Only a device they added.
    if (member && device && !(isOwnerMember(member) && device.id === member.id)) {
      await this.revokeToken(pond, device.id, "Squeak couldn't end that device's access. Try again.");
      await this.sendRemoval(pond, member, device).catch(() => undefined);
      const left: MemberDoc =
        device.id === member.id
          ? { ...member, primaryRetired: true }
          : { ...member, devices: (member.devices ?? []).filter((d) => d.id !== device.id) };
      if (left.devices?.length === 0) delete left.devices;
      await this.host.writeMember(pond, left);
      members.set(left.id, left);
      pond.rotationPending = true;
      this.host.save();
    }
    if (!pond.rotationPending) return;
    await this.rotate(pond, members);
    delete pond.rotationPending;
    this.host.save();
    this.host.emit("changed", pond.id);
  }

  async dropDeviceRequest(pond: LocalPond, deviceId: string): Promise<void> {
    if ((pond.location as { provider?: string } | null)?.provider !== "catalyst") return;
    await this.host
      .storeOf(pond)
      .delete(this.host.docPath(pond.id, "devreqs", deviceId))
      .catch(() => undefined);
  }

  /**
   * The cloud already cut an account off (it left, or the Owner removed it from the web: issue #128). The Owner's Mac drops
   * that account's Member document, ends its tokens, says it in the Room and rotates the key. Nothing is rewritten: every
   * remaining Member holds every key version. A person already dropped, or never listed here, is a no-op.
   */
  async applyAccountGone(pondId: string, accountId: string, reason: "left" | "removed" | "deleted"): Promise<void> {
    const pond = this.host.activePond(pondId);
    if (!this.host.standing(pond).owner || pond.local) return;
    const member = [...(await this.host.members(pond)).values()].find(
      (m) => m.accountId === accountId && !isOwnerMember(m),
    );
    if (!member) return;
    await this.removeAndRotate(
      pondId,
      member.id,
      reason === "removed" ? (gone) => `removed ${gone.name}` : () => "left",
      reason !== "removed",
      reason === "deleted",
    ).catch((error) => {
      if (!(error instanceof FlotillaError && error.status === 404)) throw error;
    });
  }

  /** One removal per member at a time: a second press while the first runs joins it instead of rotating the key twice. */
  private readonly removing = new Map<string, Promise<void>>();

  removeAndRotate(
    pondId: string,
    memberId: string,
    say: (gone: MemberDoc) => string,
    leaver = false,
    former = false,
  ): Promise<void> {
    const key = `${pondId}/${memberId}`;
    const running = this.removing.get(key);
    if (running) return running;
    const run = this.removeAndRotateOnce(pondId, memberId, say, leaver, former).finally(() =>
      this.removing.delete(key),
    );
    this.removing.set(key, run);
    return run;
  }

  /** Whether a removal of this member is running now (the pond view says "Removing..."). */
  isRemoving(pondId: string, memberId: string): boolean {
    return this.removing.has(`${pondId}/${memberId}`);
  }

  private async removeAndRotateOnce(
    pondId: string,
    memberId: string,
    say: (gone: MemberDoc) => string,
    leaver: boolean,
    former: boolean,
  ): Promise<void> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "remove-member", {}, "Only an owner can remove a member.");
    if (memberId === this.host.identity().id) throw new FlotillaError("An owner cannot remove themselves.");
    const members = await this.host.members(pond);
    const gone = members.get(memberId);
    if (!gone) {
      // Removed already, but its rotation never finished: a retry finishes it instead of answering 404.
      if (pond.rotationPending) {
        await this.rotate(pond, members);
        delete pond.rotationPending;
        this.host.save();
        return;
      }
      throw new FlotillaError("No such member.", 404);
    }
    const store = this.host.storeOf(pond);
    // Their token ends first: if the relay will not revoke it, the removal stops here and can be retried.
    await this.revokeMemberTokens(pond, gone, "Squeak couldn't end that member's access. Try again.");
    // Their keys document becomes a note sealed to their key, signed by this owner: "removed". A member whose token still
    // reads learns it from that; the revoked token says the same by refusing them.
    await this.sendRemoval(pond, gone).catch(() => undefined);
    await store.delete(this.host.docPath(pond.id, "members", memberId));
    // Their account no longer lists this pond, and no waiting device request of theirs may bring a device back. A failed
    // index call is recorded, not dropped: PondEnding.removeMember settles it (and says so when it cannot), and so does the start.
    if (gone.accountId) {
      pond.unindexed = [...new Set([...(pond.unindexed ?? []), gone.accountId])];
      this.host.save();
      await this.host
        .settleIndex(pond.id)
        .catch((error) =>
          logger.warn("the account index still lists a removed member", { pond: pond.id, error: String(error) }),
        );
    }
    for (const d of devicesOf(gone)) await this.dropDeviceRequest(pond, d.id);
    // Whatever they still held (a question being answered) goes with them: a hold by a key that is no member reads as nothing.
    await this.dropHoldsOf(pond, memberId).catch(() => undefined);
    members.delete(memberId);
    // Their posts stay, marked "(left)" (or "Former member"): remembered here, and the Room is written again with the mark.
    (pond.departed ??= {})[gone.id] = {
      name: gone.name,
      at: this.host.now(),
      ids: [gone.id, ...devicesOf(gone).map((d) => d.id)],
      ...(former ? { former: true } : {}),
    };
    pond.rotationPending = true;
    this.host.save();
    this.host.emit("departed", pond.id);
    // Said as soon as they are out: the rotation below is many relay calls, and a failure there must not leave the
    // removal unrecorded.
    const sentence = say(gone);
    // A person who left is the one saying it ("Asha left"); a removal is the Owner's ("Sibhi removed Asha").
    if (sentence)
      await this.host
        .ripple(pondId, sentence, leaver ? { id: gone.id, name: gone.name } : undefined, "left")
        .catch(() => undefined);
    await this.rotate(pond, members);
    delete pond.rotationPending;
    this.host.save();
  }

  private async dropHoldsOf(pond: LocalPond, memberId: string): Promise<void> {
    const store = this.host.storeOf(pond);
    for (const { id, doc } of await store.list(`channels/${pond.id}/holds`)) {
      if (doc.device === memberId) await store.delete(this.host.docPath(pond.id, "holds", id)).catch(() => undefined);
    }
  }

  /** Owner: a member becomes a viewer or a member. Their member document is signed again; the key does not change. */
  changeRole(pondId: string, memberId: string, role: Role): Promise<void> {
    return offlineWrite(() => this.changeRoleNow(pondId, memberId, role));
  }

  private async changeRoleNow(pondId: string, memberId: string, role: Role): Promise<void> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "change-role", {}, "Only an owner can change a role.");
    if (!isGrantableRole(role)) throw new FlotillaError("A role is member or viewer.");
    if (memberId === this.host.identity().id) throw new FlotillaError("An owner's role can't be changed.");
    if (pond.local) throw new FlotillaError(LOCAL_ONLY, 409);
    const found = (await this.host.members(pond)).get(memberId);
    if (!found) throw new FlotillaError("No such member.", 404);
    if (hasRole(found, role)) return;
    const changed: MemberDoc = { ...found, role };
    await this.host.writeMember(pond, changed);
    // The account index carries each account's role (the web's overview draws it): say the new one.
    if (found.accountId) await this.host.indexAccounts(pond, [found.accountId], []).catch(() => undefined);
    await this.host
      .ripple(pondId, `made ${found.name} ${isViewerMember({ role }) ? "a viewer" : "a member"}`)
      .catch(() => undefined);
    this.host.emit("changed", pondId);
  }

  /** A Member leaves; safe from any surface (a Pond already gone is a plain 404, an Owner is refused with a sentence). */
  leave(pondId: string): Promise<void> {
    return offlineWrite(() => this.leaveNow(pondId));
  }

  private async leaveNow(pondId: string): Promise<void> {
    await this.host.endings.end(pondId, "leave");
  }

  /** Owner only: a new pond key sealed to every current member, whose old tokens are ended and issued again. */
  rotateKey(pondId: string): Promise<void> {
    return offlineWrite(() => this.rotateKeyNow(pondId));
  }

  private async rotateKeyNow(pondId: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    if (!this.host.standing(pond).owner) throw new FlotillaError("Only an owner can change the pond key.", 403);
    if (pond.local) throw new FlotillaError(LOCAL_ONLY, 409);
    const members = await this.host.members(pond);
    // Every other member's old token ends first; if the relay refuses, nothing has changed and it can be retried.
    for (const member of members.values()) {
      if (member.id !== this.host.identity().id) {
        await this.revokeMemberTokens(pond, member, "Squeak couldn't end a member's old access. Try again.");
      }
    }
    await this.rotate(pond, members);
    await this.host.ripple(pondId, "changed the pond key");
  }

  /** Every device's token of a member ends (a removal, or a changed key). */
  private async revokeMemberTokens(pond: LocalPond, member: MemberDoc, failure: string): Promise<void> {
    for (const d of devicesOf(member)) await this.revokeToken(pond, d.id, failure);
  }

  async revokeToken(pond: LocalPond, memberId: string, failure: string): Promise<void> {
    const relay = this.host.relay();
    if (!relay || (pond.location as { provider?: string } | null)?.provider !== "catalyst") return;
    try {
      await relay.revoke(pond.id, memberId);
    } catch {
      throw new FlotillaError(failure, 503);
    }
    delete pond.issued?.[memberId];
    this.host.save();
  }

  /** A new key, sealed to each remaining member (a fresh token with it on Catalyst), then the meta and threads on it. */
  async rotate(pond: LocalPond, remaining: Map<string, MemberDoc>): Promise<void> {
    pond.current += 1;
    pond.keys[String(pond.current)] = randomKey();
    this.host.save();
    for (const member of remaining.values()) {
      // The Owner's other devices (their browser, another Mac) get the new key too; this Mac already holds it.
      for (const device of devicesOf(member)) {
        if (device.id !== this.host.identity().id) await this.sendKeyToDevice(pond, member, device);
      }
      await this.host.writeMember(pond, member);
    }
    const me = this.host.identity();
    await this.host.put(pond, "pond", "meta", {
      id: pond.id,
      name: pond.name,
      owner: me.id,
      ownerKey: me.publicKey,
      created: this.host.now(),
      ...(pond.gitRemote ? { gitRemote: pond.gitRemote } : {}),
      ...(pond.policy ? { policy: pond.policy } : {}),
    } satisfies PondMeta);
    // Nothing already in the cloud is rewritten: each document keeps the key version in its box tag, every member holds
    // every version (`sendKeyToDevice`), and only new writes use the new key.
    this.host.emit("rotated", pond.id);
  }
}
