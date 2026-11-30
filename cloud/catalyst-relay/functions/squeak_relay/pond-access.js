// Every membership transition of a Pond, in one order across the relay's stores, each idempotent (02.8a and 02.8b,
// docs/specs/02-pond-standing.md). Leaving: leave, remove, delete-pond and revoke. Entering: join and decline of an invitation,
// the Mac-driven add (with its role sync), a role change, and a device's add and remove. The order is always: the people tables (`people_memberships`), the account's `acctponds`
// pointer, the refused devices (`revoked/<pond>`), then the one relay-owned `devreqs` note the Owner's Mac applies. A retry leaves
// every store as the first run did: a `revoked` row or a note that is already there is not written again. handler.js only routes:
// it checks who is asking, calls these, and turns the answer into HTTP. The sealed `members` documents are the Owner's Mac's:
// nothing here writes them, the note tells the Mac to. Invite creation and mail stay in people.js and the route: they write no
// membership store.
const { ACCT_PONDS_PK, revokedPk } = require("./relay-keys");

/**
 * `acctponds/<userId>/<pondId>` is a per-account POINTER (02.9b): `{ v: 1, ownerKey, left?, leftAt?, deleted?, deletedAt? }`.
 * A Pond's name, its owner's name and the account's role are read through `describe`: the row's own name, ownerName and
 * ownerUserId first (today's answer), the tables when the row lacks them; the role from the tables first.
 * Rows written before 02.9b are fat (they also carry name, ownerName, ownerUserId, role and at) and read the same way: the
 * pointer fields are taken and the rest is kept apart as `legacy`, used only where the tables cannot answer (below).
 *
 * ROLLBACK SAFETY: a relay rollback does not undo a rewritten row, so for one release `addToIndex` still writes the fat fields
 * BESIDE the pointer fields (the fat row is a superset of the pointer; an old relay reads it unchanged) and nothing reads them
 * except as the fallbacks listed here. `v` stays 1 for that reason: the shape is only ever added to, never changed, and nothing
 * reads `v`.
 * TODO(02.9c, the release after 02.9b has been live): stop writing name, ownerName, ownerUserId and role in `addToIndex` and
 * `indexRole`; keep `at` until the feed head always exists. Old rows then shrink as they are next written.
 *
 * Precedence, field by field (today's answers; the routes must not change):
 * - `name`, `ownerName`, `ownerUserId`: the row's own value first (the Owner's Mac wrote it; the tables hold the account's
 *   sign-in name, which can differ, e.g. "Owen Reyes" against the Mac's "Owen"); the tables only when the row lacks it, and
 *   alone for a Pond that has no row value.
 * - `role`: the tables first (the account's membership), the row only when the tables say nothing (a deleted Pond, one never
 *   entered in the tables).
 * - `at`: the overview's `lastActivityAt` only when the Pond's feed has no row yet.
 * TODO(02.9c): give the tables the Mac's display name for the owner and the Pond before the row fields can go.
 */
function pointerOf(json) {
  let v;
  try {
    v = typeof json === "string" ? JSON.parse(json) : json;
  } catch {
    return null;
  }
  if (!v || typeof v.ownerKey !== "string") return null;
  return {
    ownerKey: v.ownerKey,
    left: v.left === true,
    deleted: v.deleted === true,
    deletedAt: Number(v.deletedAt || 0),
    legacy: {
      name: typeof v.name === "string" ? v.name : "",
      ownerName: typeof v.ownerName === "string" ? v.ownerName : "",
      ownerUserId: typeof v.ownerUserId === "string" ? v.ownerUserId : "",
      role: v.role === "owner" || v.role === "member" || v.role === "viewer" ? v.role : "",
      at: typeof v.at === "number" ? v.at : 0,
    },
  };
}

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
   * What a pointer says about its Pond. PRECEDENCE is today's, field by field (the routes' answers must not change):
   * name, ownerName, ownerUserId: the row's own value first (the Owner's Mac wrote it), the tables only when the row has none;
   * role: the tables first (the caller's `people.pondsOf` entry or its membership), the row only when the tables say nothing.
   * `known` is the account's `people.pondsOf` entry for this Pond when the caller already has it ({ name, ownerUserId, role }).
   * Answers { name, ownerName, ownerUserId, role }, each "" when nothing has it.
   */
  async function describe(pondId, userId, pointer, known) {
    const pond = known || (await people.getPond(pondId).catch(() => null));
    let ownerName = pointer.legacy.ownerName;
    if (!ownerName && pond && pond.ownerUserId) {
      const owner = await people.getAccount(pond.ownerUserId).catch(() => null);
      ownerName = (owner && owner.name) || "";
    }
    let role = known ? known.role : "";
    if (!role && pond) {
      const m = await people.membershipOf(pondId, userId).catch(() => null);
      role = m && m.leftAt === 0 && m.slot >= 0 ? m.role : "";
    }
    return {
      name: pointer.legacy.name || (pond && pond.name) || "",
      ownerName,
      ownerUserId: pointer.legacy.ownerUserId || (pond && pond.ownerUserId) || "",
      role: role || pointer.legacy.role,
    };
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

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const withoutAt = (v) => {
    const { at, ...rest } = v || {};
    return rest;
  };

  /**
   * Accepts an invitation (people.js `join`: membership first, then the invite settles; a retry answers the same) and lets the
   * account's devices back in, withdrawing an earlier removal note. Refusals are the PeopleErrors of `join`, the route maps them.
   */
  async function join(user, inviteId) {
    const done = await people.join(user, inviteId);
    await restore(done.pond.pondId, user.userId);
    return done;
  }

  /** Declines an invitation (people.js `decline`, idempotent). It touches no membership store. */
  const decline = (user, inviteId) => people.decline(user, inviteId);

  /**
   * The Owner's Mac says these accounts are members now: the people tables follow a changed role (so the Viewer refusal is
   * current), then each account's `acctponds` row is written (without any `left` marker). info: { ownerKey, name, ownerName,
   * ownerUserId, roles: { userId: role } }. A row that already says the same (apart from `at`) is not written again.
   */
  async function addToIndex(pondId, userIds, info) {
    const at = Date.now();
    for (const userId of new Set(userIds)) {
      const role = info.roles[userId];
      if (role === "member" || role === "viewer") {
        const had = await people.membershipOf(pondId, userId).catch(() => null);
        if (had && had.leftAt === 0 && had.slot >= 0 && had.role !== role)
          await people.setRole({ pondId, userId, role }).catch(() => undefined);
      }
      const row = {
        v: 1,
        ownerKey: info.ownerKey,
        ...(info.name ? { name: info.name } : {}),
        ...(info.ownerName ? { ownerName: info.ownerName } : {}),
        ...(info.ownerUserId ? { ownerUserId: info.ownerUserId } : {}),
        ...(role === "owner" || role === "member" || role === "viewer" ? { role } : {}),
      };
      const pk = `${ACCT_PONDS_PK}/${userId}`;
      const have = parseOr(await store.get(pk, pondId));
      if (have && same(withoutAt(have), row)) continue;
      await store.put(pk, pondId, JSON.stringify({ ...row, at }));
    }
  }

  /** The account's `acctponds` row for a Pond says its role now (what the overview draws). Written only when it changes. */
  async function indexRole(pondId, userId, role) {
    const pk = `${ACCT_PONDS_PK}/${userId}`;
    const row = parseOr(await store.get(pk, pondId));
    if (row && row.role !== role) await store.put(pk, pondId, JSON.stringify({ ...row, role }));
  }

  /**
   * The Owner changes a Member's role (member or viewer; the route has checked who is asking and that the target is a Member):
   * tables, the pointer, then the one "role" note. Setting the role a Member already has changes nothing and notes nothing new.
   */
  async function setRole(pondId, userId, role) {
    await people.setRole({ pondId, userId, role });
    await indexRole(pondId, userId, role);
    await note(pondId, userId, "role", role);
  }

  /** Writes (or refreshes) one of the account's devices in the people tables. Throws PeopleError "device-taken" for another account's. */
  const addDevice = (device) => people.addDevice(device);

  /**
   * A device asks to be added to a Pond: the relay-owned request in `devreqs/<deviceId>` the Owner's Mac answers. The same
   * request again (apart from `at`) is not written, and wakes nobody a second time.
   */
  async function requestDevice(pondId, deviceId, value) {
    const pk = devreqsPk(pondId);
    const have = parseOr(await store.get(pk, deviceId));
    if (have && same(withoutAt(have), withoutAt(value))) return;
    await store.put(pk, deviceId, JSON.stringify(value));
    await deps.publishNotice(pk, deviceId);
  }

  /**
   * Removes one device of the account everywhere: out of the account's list, its tokens refused in every Pond at once
   * (`revoked/`), and a relay-owned "gone" note in each Pond's `devreqs` the Owner's Mac reads to drop the device and rotate the
   * key. Removing it again changes nothing: the refusals and the notes are already there.
   */
  async function removeDevice(userId, deviceId) {
    await people.removeDevice(deviceId);
    const ponds = new Set();
    for (const r of await store.list(`${ACCT_PONDS_PK}/${userId}`)) if (scoped.POND.test(r.doc)) ponds.add(r.doc);
    for (const p of await people.pondsOf(userId))
      if (p.role !== "owner" && scoped.POND.test(p.pondId)) ponds.add(p.pondId);
    const at = Date.now();
    for (const pondId of ponds) {
      if (scoped.MEMBER.test(deviceId)) await refuseDevice(pondId, deviceId, at);
      const pk = devreqsPk(pondId);
      const have = parseOr(await store.get(pk, deviceId));
      if (have && have.gone === true && have.userId === userId) continue;
      await store.put(pk, deviceId, JSON.stringify({ v: 1, reqId: deviceId, userId, gone: true, at }));
      await deps.publishNotice(pk, deviceId);
    }
  }

  /** The Mac refuses one device's tokens in a Pond (`/pond-revoke`). Once. */
  const refuseMember = (pondId, deviceId) => refuseDevice(pondId, deviceId, Date.now());
  /** A new token for a device lifts an earlier refusal (a removed guest who is invited again). */
  const admitMember = (pondId, deviceId) => gone(revokedPk(pondId), deviceId);

  return {
    describe,
    eject,
    revoke,
    restore,
    leave,
    remove,
    removeFromIndex,
    deletePond,
    note,
    join,
    decline,
    addToIndex,
    setRole,
    addDevice,
    requestDevice,
    removeDevice,
    refuseMember,
    admitMember,
  };
}

module.exports = { createPondAccess, pointerOf };
