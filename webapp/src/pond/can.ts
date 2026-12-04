// What a person may do in a Pond, asked of the same pure `decide` the daemon uses (docs/adr/0006-pond-policy.md). The web has no
// daemon to send `me.can`, so it derives it from its role, its member id and the Owner's signed Pond policy. Each answer is `true`
// or the refusal sentence the daemon would send, which a disabled control shows as its reason.

import { decide, type Action, type Actor, type PondPolicy } from "../../../src/shared/pond-policy.js";
import type { PondRole } from "../../../src/shared/shapes.js";

export type Can = true | string;

export interface PondCan {
  postRoom: Can;
  makeTask: Can;
  messageDuck: Can;
  startDuck: Can;
  answerQuestion: Can;
  invite: Can;
  removeMember: Can;
  changeRole: Can;
  approveStart: Can;
  /** Approve a Duck's pending tool call or plan: the Owner's, never a Member's or a Viewer's. */
  approveEdit: Can;
  setPolicy: Can;
  deletePond: Can;
  stop: Can;
  /** Withdraw, edit or steer a queued message; `mine`: this person sent it. The Owner may on any. */
  changeQueued: (mine: boolean) => Can;
  /** Refused, but a per-request Owner grant could lift it: the actions an Ask button may be drawn for. */
  askable: ReadonlySet<string>;
}

/** `starter`: the member who started the Duck being asked about (a Duck someone else started is the default). */
export function canOf(role: PondRole, memberId: string, policy: PondPolicy, starter = ""): PondCan {
  const actor: Actor = { kind: "human", memberId, role };
  const thread = { starter, private: false };
  const ask = (action: Action) => decide(actor, action, { thread, via: "direct" }, policy);
  const can = (action: Action): Can => {
    const d = ask(action);
    return d.ok ? true : d.reason;
  };
  return {
    postRoom: can("post-room"),
    makeTask: can("make-task"),
    messageDuck: can("message-duck"),
    startDuck: can("start-duck"),
    answerQuestion: can("answer-question"),
    invite: can("invite"),
    removeMember: can("remove-member"),
    changeRole: can("change-role"),
    approveStart: can("approve-start"),
    approveEdit: can("approve-edit"),
    setPolicy: can("set-policy"),
    deletePond: can("delete-pond"),
    stop: can("stop"),
    changeQueued: (mine) => {
      const d = decide(actor, "change-queued", { thread, mine });
      return d.ok ? true : d.reason;
    },
    askable: new Set(
      (["start-duck", "message-duck"] as const).filter((a) => {
        const d = ask(a);
        return !d.ok && d.askable === true;
      }),
    ),
  };
}

/**
 * Whether a person's row in People is the Pond's Owner row, which nobody changes or removes. Asked of the same `decide`: the
 * Owner is the one person who may change roles, so a view compares no role to find out.
 */
export function isFixedRow(role: PondRole, memberId: string, policy: PondPolicy): boolean {
  return canOf(role, memberId, policy).changeRole === true;
}
