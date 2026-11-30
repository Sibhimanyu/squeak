// The LEAVING membership transitions of a Pond, in one order across the relay's stores, each idempotent (02.8a, docs/specs/02-pond-standing.md):
// leave, remove, delete-pond and revoke. The order is always: the people tables (`people_memberships`), the account's `acctponds`
// pointer, the refused devices (`revoked/<pond>`), then the one relay-owned `devreqs` note the Owner's Mac applies. A retry leaves
// every store as the first run did: a `revoked` row or a note that is already there is not written again. handler.js only routes:
// it checks who is asking, calls these, and turns the answer into HTTP. The sealed `members` documents are the Owner's Mac's:
// nothing here writes them, the note tells the Mac to. Entering transitions (invite, join, add, role, devices) are not here yet (02.8b).
const { ACCT_PONDS_PK, revokedPk } = require("./relay-keys");

/**
 * deps: { store, people, scoped (POND, MEMBER), publishNotice(pk, doc) }.
 * The functions return plain results; they never touch HTTP.
 */
function createPondAccess(deps) {
  const { store, people, scoped } = deps;
  const gone = (pk, doc) => store.del(pk, doc).catch(() => undefined);
  const parseOr = (json) => {
    try {
      return json ? JSON.parse(json) : null;
    } catch {
      return null;
    }
  };
  const devreqsPk = (pondId) => `channels/${pondId}/devreqs`;
  const noteId = (act, userId) => `pn-${act}-${userId}`.slice(0, 64);

  /** The devices of an account this Pond knows: the account's registered ones and those that asked to join this Pond. */
  async function accountDeviceIds(pondId, userId) {
    const ids = new Set();
    for (const d of await people.devicesOf(userId).catch(() => [])) ids.add(d.deviceId);
    for (const r of await store.list(devreqsPk(pondId))) {
      const v = parseOr(r.json);
      // A relay note (`act`) carries the account's id too but is not a device: refusing it would add a stray row per retry.
      if (v && v.userId === userId && v.act === undefined && v.gone !== true && v.accountGone !== true) ids.add(r.doc);
    }
    return [...ids].filter((id) => scoped.MEMBER.test(id));
  }

  /** Refuses one device's tokens in a Pond. Once: a second call keeps the first row (and its `at`). */
  async function refuseDevice(pondId, deviceId, at) {
    if ((await store.get(revokedPk(pondId), deviceId)) !== null) return;
    await store.put(revokedPk(pondId), deviceId, JSON.stringify({ at }));
  }

  /**
   * A relay-owned note for the Owner's Mac in the Pond's `devreqs` queue (no client token can write that kind): a change that
   * takes effect in the cloud at once but needs the Mac's keys to finish. { v:1, reqId, userId, act: "remove" | "leave" |
   * "role" | "delete", role?, at }. An identical note already waiting is left as it is (no second write, no second notice).
   */
  async function note(pondId, userId, act, role) {
    const pk = devreqsPk(pondId);
    const reqId = noteId(act, userId);
    const have = parseOr(await store.get(pk, reqId));
    if (have && have.act === act && have.userId === userId && (have.role || "") === (role || "")) return;
    await store.put(pk, reqId, JSON.stringify({ v: 1, reqId, userId, act, ...(role ? { role } : {}), at: Date.now() }));
    await deps.publishNotice(pk, reqId).catch(() => undefined);
  }

  /**
   * Ends the membership and refuses every device of the account that this Pond knows. Returns whether the account was a member
   * in the people tables. The Owner is never ejected (a PeopleError "owner"). Not a member: the tables are left as they are.
   */
  async function eject(pondId, userId, reason) {
    let was = false;
    try {
      await people.removeMember({ pondId, userId, reason });
      was = true;
    } catch (e) {
      if (!(e && e.name === "PeopleError" && e.code === "not-member")) throw e;
    }
    const at = Date.now();
    for (const id of await accountDeviceIds(pondId, userId)) await refuseDevice(pondId, id, at);
    return was;
  }

  /** Ends every device of an account in one Pond at once (tokens refused); the Owner's Mac rotates the key from the note. */
  async function revoke(pondId, userId) {
    const at = Date.now();
    for (const d of await people.devicesOf(userId).catch(() => []))
      if (scoped.MEMBER.test(d.deviceId)) await refuseDevice(pondId, d.deviceId, at);
  }

  /** A new invitation was accepted: the same account's devices are let in again, and the removal note is withdrawn. */
  async function restore(pondId, userId) {
    for (const id of await accountDeviceIds(pondId, userId)) await gone(revokedPk(pondId), id);
    const pk = devreqsPk(pondId);
    for (const act of ["remove", "leave"]) {
      const id = noteId(act, userId);
      if ((await store.get(pk, id)) !== null) {
        await gone(pk, id);
        await deps.publishNotice(pk, id);
      }
    }
  }

  /**
   * The caller's account leaves the Pond, final at once. Its own `acctponds` row stays, flagged `left`, so every device of the
   * account sees it. Answers "ok", "pond" (neither listed nor a member: the route says 403) or "owner" (409). Idempotent.
   */
  async function leave(pondId, userId) {
    const pk = `${ACCT_PONDS_PK}/${userId}`;
    const row = parseOr(await store.get(pk, pondId));
    const listed = !!row && typeof row.ownerKey === "string";
    const member = await people.isMember(pondId, userId).catch(() => false);
    if (!listed && !member) return "pond";
    try {
      if (member || row.left !== true) await eject(pondId, userId, "left");
    } catch (e) {
      if (e && e.name === "PeopleError" && e.code === "owner") return "owner";
      throw e;
    }
    if (listed && row.left !== true)
      await store.put(pk, pondId, JSON.stringify({ ...row, left: true, leftAt: Date.now() }));
    // The note the Owner's Mac applies (key rotation, the Room line); it finds the Member by account, so it is idempotent.
    await note(pondId, userId, "leave");
    return "ok";
  }

  /** The Owner removes a Member (the route has checked the target is one): tables, pointer gone, refused devices, note. */
  async function remove(pondId, userId) {
    await eject(pondId, userId, "removed");
    await gone(`${ACCT_PONDS_PK}/${userId}`, pondId);
    await note(pondId, userId, "remove");
  }

  /**
   * The Owner's Mac took an account off the Pond's index: a removal, final at once (someone who left is no longer in: a no-op
   * for the tables). The Owner is never removed; the pointer goes either way. No note: the Mac that asked already knows.
   */
  async function removeFromIndex(pondId, userId) {
    const before = parseOr(await store.get(`${ACCT_PONDS_PK}/${userId}`, pondId));
    if (!before || before.left !== true)
      await eject(pondId, userId, "removed").catch((e) => {
        if (!(e && e.name === "PeopleError")) throw e;
      });
    await gone(`${ACCT_PONDS_PK}/${userId}`, pondId);
  }

  /** The Owner deletes the Pond: every other Member refused, pointers marked deleted, the tables emptied, one "delete" note. */
  async function deletePond(pondId, ownerUserId) {
    for (const m of await people.membersOf(pondId)) {
      if (m.role === "owner") {
        await gone(`${ACCT_PONDS_PK}/${m.userId}`, pondId);
        continue;
      }
      await revoke(pondId, m.userId);
      // The index row stays a week as "deleted", so a device that missed the Owner's note still reads "<Pond> was deleted".
      const row = parseOr(await store.get(`${ACCT_PONDS_PK}/${m.userId}`, pondId));
      if (row && row.deleted !== true)
        await store.put(
          `${ACCT_PONDS_PK}/${m.userId}`,
          pondId,
          JSON.stringify({ ...row, deleted: true, deletedAt: Date.now() }),
        );
    }
    await people.deletePond(pondId);
    await note(pondId, ownerUserId, "delete");
  }

  return { eject, revoke, restore, leave, remove, removeFromIndex, deletePond, note };
}

module.exports = { createPondAccess };
