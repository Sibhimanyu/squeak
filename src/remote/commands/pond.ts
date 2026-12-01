// Ponds: the `pond` kind (hide, order, room, duck placement, member threads).
// Bodies are the bridge's own methods moved verbatim (`this` is the bridge, typed as `PhoneHost`); a kind's guards
// and refusal sentences are unchanged. Must not be called except through the registry in remote-bridge.ts.
import { logger } from "../../utils/logger.js";
import { type PhoneDuckPlace, type PhonePond } from "../../fleet/native-phone.js";
import { NativeHostError } from "../../native/client.js";
import { FLOCK_MESSAGE_MAX } from "../flock-thread.js";
import { flag } from "../../squeak/flags.js";
import { ROOM_MESSAGE_MAX } from "../pond-room.js";
import { type PairedDevice } from "../remote-bridge.js";
import type { PhoneHost } from "./host.js";

/** The most pond ids an `order` command may carry. */
const POND_ORDER_MAX = 200;

/**
 * A Room action from the phone: `room-post { pondId, text }`, `room-task { pondId, messageId }` (Make task) or
 * `room-drop { pondId, taskId }`, exactly those keys plus the envelope. The pond must be one this Mac shows; the
 * host enforces who may post, make or drop, and its sentence comes back as the reason.
 */
export async function handleRoomAction(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
  refuse: (reason: string) => { write: boolean; result: Record<string, unknown> },
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const op = command.op as "room-post" | "room-task" | "room-drop";
  const strict: Record<string, readonly string[]> = {
    "room-post": ["v", "kind", "op", "pondId", "text", "nonce", "expiresAt"],
    "room-task": ["v", "kind", "op", "pondId", "messageId", "nonce", "expiresAt"],
    "room-drop": ["v", "kind", "op", "pondId", "taskId", "nonce", "expiresAt"],
  };
  if (Object.keys(command).some((key) => !strict[op]!.includes(key)) || typeof command.pondId !== "string") {
    return refuse("Not a request this Mac understands.");
  }
  const native = this.deps.native;
  const pond = this.pondsCache.value?.find((candidate) => candidate.id === command.pondId);
  if (!pond) return refuse("That pond isn't on your phone any more.");
  const field = (value: unknown, max: number): string | null =>
    typeof value === "string" && value.trim().length > 0 && value.length <= max ? value.trim() : null;
  try {
    if (op === "room-post") {
      const text = field(command.text, ROOM_MESSAGE_MAX);
      if (!text) return refuse(`A message is 1 to ${ROOM_MESSAGE_MAX} characters.`);
      if (!native?.roomPost) return refuse("This Mac can't post to a Room from a phone.");
      const sent = await native.roomPost(pond, text);
      this.log(device.name, "sent", `message to the ${pond.name.slice(0, 24)} Room`);
      this.roomOut = this.roomOut ? { ...this.roomOut, readAt: 0 } : null;
      this.nudgePublish(0);
      return { write: true, result: { id, status: "sent", ...(sent.line ? { reason: sent.line } : {}) } };
    }
    if (op === "room-task") {
      const messageId = field(command.messageId, 200);
      if (!messageId) return refuse("Not a request this Mac understands.");
      if (!native?.roomMakeTask) return refuse("This Mac can't make a Task from a phone.");
      await native.roomMakeTask(pond, messageId);
      this.log(device.name, "sent", `made a Task in the ${pond.name.slice(0, 24)} Room`);
    } else {
      const taskId = field(command.taskId, 200);
      if (!taskId) return refuse("Not a request this Mac understands.");
      if (!native?.roomDropTask) return refuse("This Mac can't drop a Task from a phone.");
      await native.roomDropTask(pond, taskId);
      this.log(device.name, "sent", `dropped a Task in the ${pond.name.slice(0, 24)} Room`);
    }
  } catch (error) {
    logger.debug("could not act in a Room", { error: error instanceof Error ? error.message : String(error) });
    return refuse(
      error instanceof NativeHostError && error.kind === "down"
        ? "Squeak's session host isn't running."
        : error instanceof NativeHostError && (error.status ?? 0) >= 400 && (error.status ?? 0) < 500
          ? error.message
          : "The Mac didn't take that.",
    );
  }
  this.roomOut = this.roomOut ? { ...this.roomOut, readAt: 0 } : null;
  this.nudgePublish(0);
  return { write: true, result: { id, status: "sent" } };
}

/**
 * Hide or show a pond, or set the pond order, through the session host's own routes (the ones the Mac's sidebar
 * uses). Signature, freshness and nonce have already held. Strict shape; a pond id must be one this Mac shows.
 */
export async function handlePond(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `pond: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const allowed = new Set([
    "v",
    "kind",
    "op",
    "pondId",
    "hidden",
    "ids",
    "mode",
    "threadId",
    "text",
    "duckId",
    "place",
    "message",
    "messageId",
    "taskId",
    "nonce",
    "expiresAt",
  ]);
  if (command.v !== 1 || Object.keys(command).some((key) => !allowed.has(key))) {
    return refuse("Not a request this Mac understands.");
  }
  if (command.op === "room-post" || command.op === "room-task" || command.op === "room-drop") {
    return handleRoomAction.call(this, device, id, command, refuse);
  }
  if (command.messageId !== undefined || command.taskId !== undefined) {
    return refuse("Not a request this Mac understands.");
  }
  if (command.op === "message") return handleFlockMessage.call(this, device, id, command, refuse);
  if (command.op === "duck-place") return handleDuckPlace.call(this, device, id, command, refuse);
  if (command.duckId !== undefined || command.place !== undefined || command.message !== undefined) {
    return refuse("Not a request this Mac understands.");
  }
  if (command.threadId !== undefined || command.text !== undefined) {
    return refuse("Not a request this Mac understands.");
  }
  const native = this.deps.native;
  const ponds = this.pondsCache.value;
  if (!native || !ponds) return refuse("This Mac can't change ponds from a phone.");
  // One id space: the directory id (a project's id, or a joined pond's own).
  const key = (pond: PhonePond): string => pond.id;
  try {
    if (command.op === "hide") {
      if (command.ids !== undefined || command.mode !== undefined) return refuse("Not a request this Mac understands.");
      if (typeof command.pondId !== "string" || typeof command.hidden !== "boolean") {
        return refuse("Not a request this Mac understands.");
      }
      const pond = ponds.find((candidate) => candidate.id === command.pondId);
      if (!pond) return refuse("That pond isn't on your phone any more.");
      if (!native.setPondHidden) return refuse("This Mac can't hide a pond from a phone.");
      await native.setPondHidden(key(pond), command.hidden);
      this.log(device.name, "sent", `${command.hidden ? "hid" : "showed"} pond ${pond.name.slice(0, 24)}`);
    } else if (command.op === "order") {
      if (command.pondId !== undefined || command.hidden !== undefined)
        return refuse("Not a request this Mac understands.");
      if (!native.setPondOrder) return refuse("This Mac can't order ponds from a phone.");
      if (command.mode !== undefined) {
        if (command.mode !== "newest" || command.ids !== undefined)
          return refuse("Not a request this Mac understands.");
        await native.setPondOrder({ mode: "newest" });
        this.log(device.name, "sent", "pond order: newest first");
      } else {
        const ids = command.ids;
        if (!Array.isArray(ids) || ids.length > POND_ORDER_MAX || ids.some((entry) => typeof entry !== "string")) {
          return refuse("An order is a list of at most 200 pond ids.");
        }
        const known = new Set(ponds.map(key));
        if (new Set(ids).size !== ids.length) return refuse("An order names each pond once.");
        if ((ids as string[]).some((entry) => !known.has(entry)))
          return refuse("That pond isn't on your phone any more.");
        await native.setPondOrder({ ids: ids as string[] });
        this.log(device.name, "sent", "pond order: manual");
      }
    } else if (command.op === "leave") {
      // Leave someone else's pond: exactly { op, pondId }. A pond this Mac owns is deleted on the Mac, never from a phone.
      if (command.ids !== undefined || command.mode !== undefined || command.hidden !== undefined)
        return refuse("Not a request this Mac understands.");
      if (typeof command.pondId !== "string") return refuse("Not a request this Mac understands.");
      const pond = ponds.find((candidate) => candidate.id === command.pondId);
      if (!pond) return refuse("That pond isn't on your phone any more.");
      if (pond.kind !== "joined" || pond.access === "owner" || !pond.pondId)
        return refuse("Only a pond someone else owns can be left from a phone.");
      if (!native.leavePond) return refuse("This Mac can't leave a pond from a phone.");
      await native.leavePond(pond.pondId);
      this.log(device.name, "sent", `left pond ${pond.name.slice(0, 24)}`);
    } else {
      return refuse("Not a request this Mac understands.");
    }
  } catch (error) {
    logger.debug("could not change a pond", { error: error instanceof Error ? error.message : String(error) });
    return refuse(
      error instanceof NativeHostError && error.kind === "down"
        ? "Squeak's session host isn't running."
        : error instanceof NativeHostError && error.status === 409
          ? error.message
          : "The Mac didn't take that change.",
    );
  }
  // Read the ponds again now, so the phone sees the change at once.
  this.pondsCache.at = 0;
  await this.refreshPonds();
  this.nudgePublish(0);
  return { write: true, result: { id, status: "sent" } };
}

/**
 * Move a duck to a place (flag `ducksOwnBranch`): `{ op: "duck-place", duckId, place, message? }`, exactly those keys
 * plus the envelope. `duckId` must be a duck of a chat in this Mac's own view, in a pond the person owns (never a
 * remote one); the place is the strict host shape (`new` + optional branch, `join` + a duck of the view or a branch
 * name, or `main`). It runs through the same `Placement` as the Mac's menu, in the session host.
 */
export async function handleDuckPlace(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
  refuse: (reason: string) => { write: boolean; result: Record<string, unknown> },
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const bad = () => refuse("Not a request this Mac understands.");
  if (!flag("ducksOwnBranch")) return refuse("Ducks choosing their branch is off on this Mac.");
  if (command.pondId !== undefined || command.hidden !== undefined || command.ids !== undefined) return bad();
  if (command.mode !== undefined || command.threadId !== undefined || command.text !== undefined) return bad();
  const { duckId, place, message } = command;
  if (typeof duckId !== "string" || !duckId || duckId.length > 80) return bad();
  if (message !== undefined && (typeof message !== "string" || message.length > 4_000)) return bad();
  if (typeof place !== "object" || place === null || Array.isArray(place)) return bad();
  const o = place as Record<string, unknown>;
  const allowedKeys: Record<string, string[]> = {
    new: ["kind", "branch"],
    join: ["kind", "duckId", "branch"],
    main: ["kind"],
  };
  const kind = o.kind;
  if (kind !== "new" && kind !== "join" && kind !== "main") return bad();
  if (Object.keys(o).some((key) => !allowedKeys[kind]!.includes(key))) return bad();
  const text = (key: string): string | undefined | null => {
    const value = o[key];
    if (value === undefined) return undefined;
    return typeof value === "string" && value.trim() && value.length <= 120 ? value.trim() : null;
  };
  const branch = text("branch");
  const joinDuck = text("duckId");
  if (branch === null || joinDuck === null) return bad();
  if (kind === "join" && (Boolean(branch) === Boolean(joinDuck) || (branch ?? joinDuck) === undefined)) return bad();
  const sessions = this.deps.snapshot().sessions;
  const mine = sessions.find((candidate) => candidate.duckId === duckId);
  if (!mine) return refuse("That duck isn't on this Mac any more.");
  if (joinDuck && !sessions.some((candidate) => candidate.duckId === joinDuck)) {
    return refuse("That duck isn't on this Mac any more.");
  }
  const pond = this.pondOf(mine);
  if (!pond || pond.kind === "joined" || pond.access === "remote") {
    return refuse("A duck can only be moved in a pond that runs on this Mac.");
  }
  const native = this.deps.native;
  if (!native?.placeDuck) return refuse("This Mac can't move a duck from a phone.");
  const request: PhoneDuckPlace =
    kind === "main"
      ? { kind }
      : kind === "new"
        ? { kind, ...(branch ? { branch } : {}) }
        : { kind, ...(joinDuck ? { duckId: joinDuck } : { branch: branch as string }) };
  try {
    await native.placeDuck(duckId, request, typeof message === "string" && message.trim() ? message.trim() : undefined);
  } catch (error) {
    logger.debug("could not move a duck", { error: error instanceof Error ? error.message : String(error) });
    return refuse(
      error instanceof NativeHostError && error.kind === "down"
        ? "Squeak's session host isn't running."
        : error instanceof NativeHostError && (error.status ?? 0) >= 400 && (error.status ?? 0) < 500
          ? error.message
          : "The Mac didn't move that duck.",
    );
  }
  this.log(
    device.name,
    "sent",
    `moved a duck to ${kind === "main" ? "main" : kind === "new" ? "a new branch" : "a branch"}`,
  );
  this.nudgePublish(0);
  return { write: true, result: { id, status: "sent" } };
}

/**
 * A message from the phone into a pond member's thread: `{ op: "message", pondId, threadId, text }`, exactly those
 * keys. The thread must be one this Mac lists for the pond right now (never a made-up id), and this person's switches
 * are checked before it goes; it then travels Mac to pond to the starter's host, which enforces them again.
 */
export async function handleFlockMessage(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
  refuse: (reason: string) => { write: boolean; result: Record<string, unknown> },
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const native = this.deps.native;
  if (!native?.flockThread || !native.flockMessage) return refuse("This Mac can't message a pond thread from a phone.");
  if (
    typeof command.pondId !== "string" ||
    typeof command.threadId !== "string" ||
    typeof command.text !== "string" ||
    command.hidden !== undefined ||
    command.ids !== undefined ||
    command.mode !== undefined ||
    command.threadId.length === 0 ||
    command.threadId.length > 200
  ) {
    return refuse("Not a request this Mac understands.");
  }
  const text = command.text.trim();
  if (!text || text.length > FLOCK_MESSAGE_MAX) return refuse("A message is 1 to 4000 characters.");
  const pond = this.pondsCache.value?.find((candidate) => candidate.id === command.pondId);
  if (!pond) return refuse("That pond isn't on your phone any more.");
  const hostId = pond.pondId ?? pond.id;
  try {
    const found = await native.flockThread(hostId, command.threadId);
    if (!found) return refuse("That thread isn't in the pond any more.");
    if (!found.access.canMessage) return refuse(found.access.reason ?? "You can read this thread but not message it.");
    const sent = await native.flockMessage(hostId, command.threadId, text);
    if (!sent.ok) return refuse(sent.line);
    this.log(device.name, "sent", `message to ${found.thread.by.slice(0, 24)}'s thread`);
    this.flockOut = this.flockOut ? { ...this.flockOut, readAt: 0 } : null;
    this.nudgePublish(0);
    return { write: true, result: { id, status: "sent", ...(sent.line ? { reason: sent.line } : {}) } };
  } catch (error) {
    logger.debug("could not message a pond thread", {
      error: error instanceof Error ? error.message : String(error),
    });
    return refuse(
      error instanceof NativeHostError && error.kind === "down"
        ? "Squeak's session host isn't running."
        : error instanceof NativeHostError && error.status === 403
          ? error.message
          : "The Mac didn't take that message.",
    );
  }
}
