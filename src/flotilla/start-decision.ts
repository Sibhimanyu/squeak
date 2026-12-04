import {
  decide,
  DEFAULT_POLICY,
  VIEWERS_CANT_START,
  type Actor,
  type Decision,
  type PondPolicy,
  type StartDucks,
} from "../shared/pond-policy.js";
import { OWN_THREADS_OFF } from "./sentences.js";

/**
 * The one place the rule "may this Duck start, and where?" lives. Nothing else decides it; every caller asks
 * `decideStart` through `FlotillaService.startDecision` (it gathers the Pond facts) and keeps its own result shape:
 *
 *  - `person`  the Ponds list (`mount.ts` `startAnswer`), the thread start route, `FlotillaService.startAnswer`, the
 *              start queue's `applyMemberAct` / `receiveStart` and the command refusal for a `start` (`thread-hub.ts`);
 *  - `own-mac` `FlotillaService.assertCanStart` (`mount.ts`), a Member's Duck on their own Mac only;
 *  - `agent`   `FlotillaService.duckMayStart`, the `start_chat` tool's gate (`native/main.ts`, `native/agent-tools.ts`);
 *  - `request` `StartQueue.requestStart`, a Member asking the Owner's Mac;
 *  - `replay`  `StartQueue.replayRequest`, the Owner's Allow once replayed with its one-time grant;
 *  - `publish` `ThreadHub.publishThread`, a Member's own-Mac thread being shared.
 *
 * Policy never lives here: every allow or deny comes from `decide` (src/shared/pond-policy.ts, docs/adr/0006). What this
 * module adds is the Mac side of the question (is the project held, can it be cloned, which Mac runs it) and the
 * differences between the paths, each pinned in `start-decision.test.ts`:
 *
 *  - D1: `own-mac` refuses `runsOn: owner` with OWN_THREADS_OFF (a Duck on the Owner's Mac is asked for with `requestStart`).
 *  - D2: `agent` ignores local, held and ownThreads and treats any requester as a Member.
 *  - D3: `StartQueue.applyMemberAct` takes the start slot before the policy check (not here; the ordering is the queue's).
 *  - D4: a Viewer or unknown role is refused on every path, but the sentence and the checks that come first differ:
 *    `person`/`own-mac`/`request`/`agent` say VIEWERS_CANT_START, `replay` says the policy's own sentence; only `person`
 *    and `own-mac` ask whether the project is held.
 *
 * Pure: it reads its input and calls `decide`. This module never reads a Pond.
 */

/** Why a start is refused: a Viewer, the Pond's policy (Room first), a Pond whose project this Mac lacks and cannot clone, or (`own-mac`) the Beta own-Mac mode being off. */
export type StartRefusalReason = "viewer" | "policy" | "not-held" | "own-mac";

export type StartPath = "person" | "own-mac" | "agent" | "request" | "replay" | "publish";

/**
 * The one answer to "may this person start a Duck here, which Mac runs it, where, with which defaults, and if not why"
 * (spec 22). `/native/ponds` carries it per Pond as `start`; the Mac only draws it.
 */
export interface StartAnswer {
  may: boolean;
  /** `here`: this Mac. `owner`: a signed `start` request to the Owner's Mac. Null when refused. */
  runsOn: "here" | "owner" | null;
  /** Always the Pond itself (git: its main folder, Main read-only for Ducks; folder: the folder). Never a Stream. */
  where: "pond" | null;
  refusal: null | { reason: StartRefusalReason; sentence: string };
  /** What a start without choices uses; present when `may`. */
  defaults: { agent: "claude" | "codex"; model: string; effort?: string } | null;
  /** A plain sentence when the start can go ahead but something it asked for was not found (a role). Additive. */
  note?: string;
}

/** The Pond facts `planStart` decides from, gathered by the caller (`flotilla/mount.ts`); this module never reads a Pond. */
export interface StartFacts {
  role: "owner" | "member" | "viewer";
  /** The effective `startDucks` policy for this person (their override laid over the Pond's). Default `room`. */
  startDucks?: StartDucks;
  /** Published to the cloud (shared) or only on this Mac. */
  shared: boolean;
  /** This Mac holds the Pond's project. */
  heldHere: boolean;
  /** The project's kind when this Mac knows it; it never changes the answer (a folder Pond starts in its folder). */
  kind?: "git" | "folder" | null;
  /** The Pond has a Git remote (this Mac can clone it when it lacks the project). */
  remote: boolean;
  /** The stashed `pondOwnThreads` flag: a Member's Duck runs on their own Mac. */
  ownThreads?: boolean;
}

export const NO_PROJECT_HERE = "This Mac doesn’t have this Pond’s project.";

export interface StartInput {
  path: StartPath;
  /** The stored role. Anything but owner, member or viewer (an old or hand-edited value, undefined) is a Viewer. */
  role: string | null | undefined;
  /** Default: an agent on the `agent` path, a person on every other. */
  kind?: "human" | "agent";
  /** The person's member id; the policy's per-person override is read for it. */
  memberId: string;
  policy?: PondPolicy;
  /** A local Pond: nobody else is in it, this Mac starts everything. */
  local: boolean;
  /** This Mac holds the Pond's project. */
  heldHere: boolean;
  /** The Pond has a Git remote (this Mac can clone it when it lacks the project). */
  remote: boolean;
  /** This person's Duck runs on their own Mac: the Beta `runOwnDucks` verdict AND a Pond with a Git remote. */
  ownThreads?: boolean;
  /** The Beta `runOwnDucks` verdict on its own (it only picks the sentence on the `own-mac` path). */
  runsOwnDucks?: boolean;
  /** The Owner's Mac is answering a request: a Member's Duck never runs there as "here". */
  ask?: boolean;
  /** The Owner allowed this exact request once (`replay`). */
  granted?: boolean;
  /** What a start without choices uses; asked only for an answer that carries them (`person`, `own-mac`). */
  defaults?: () => StartAnswer["defaults"];
}

/** `StartAnswer` plus whether a per-request Owner grant could lift the refusal (never sent to a surface). */
export interface StartVerdict extends StartAnswer {
  askable: boolean;
}

const isRole = (r: unknown): r is "owner" | "member" | "viewer" => r === "owner" || r === "member" || r === "viewer";

const refused = (reason: StartRefusalReason, sentence: string, askable = false): StartVerdict => ({
  may: false,
  runsOn: null,
  where: null,
  refusal: { reason, sentence },
  defaults: null,
  askable,
});

const allowed = (runsOn: "here" | "owner", defaults: StartAnswer["defaults"]): StartVerdict => ({
  may: true,
  runsOn,
  where: "pond",
  refusal: null,
  defaults,
  askable: false,
});

/** A refusal `decide` gave for a start, worded as `person` words it (a Viewer's own sentence, the policy's otherwise). */
const fromDecision = (verdict: Extract<Decision, { ok: false }>): StartVerdict =>
  refused("policy", verdict.reason, verdict.askable === true);

export function decideStart(input: StartInput): StartVerdict {
  const role = isRole(input.role) ? input.role : "viewer";
  const actor: Actor = {
    kind: input.kind ?? (input.path === "agent" ? "agent" : "human"),
    memberId: input.memberId,
    role,
  };
  const policy = input.policy ?? DEFAULT_POLICY;
  const direct = { via: "direct" as const };
  const defaults = (): StartAnswer["defaults"] => input.defaults?.() ?? null;

  switch (input.path) {
    case "person":
    case "own-mac": {
      const answer = person(input, actor, policy, role, defaults);
      if (input.path === "person") return answer;
      // Disagreement D1 kept: `own-mac` (assertCanStart) refuses anything but a Duck that runs here, with OWN_THREADS_OFF.
      if (answer.runsOn === "here") return answer;
      const own = input.runsOwnDucks === true ? (answer.refusal?.sentence ?? OWN_THREADS_OFF) : OWN_THREADS_OFF;
      return refused("own-mac", own);
    }
    case "agent": {
      // Disagreement D2 kept: a Duck starting a Duck ignores local, held and ownThreads; the caller names the Member.
      const verdict = decide(actor, "start-duck", direct, policy);
      if (verdict.ok) return allowed("here", null);
      return role === "viewer" ? refused("viewer", VIEWERS_CANT_START) : fromDecision(verdict);
    }
    case "request": {
      // Disagreement D4 kept: a Member's ask to the Owner's Mac checks the policy only (no held, local or own-Mac facts).
      const verdict = decide(actor, "start-duck", direct, policy);
      if (verdict.ok) return allowed("owner", null);
      return verdict.askable === true ? fromDecision(verdict) : refused("viewer", VIEWERS_CANT_START);
    }
    case "replay": {
      // Disagreement D4 kept: the replay says the policy's own sentence for a Viewer too (no VIEWERS_CANT_START).
      const verdict = decide(
        actor,
        "start-duck",
        { ...direct, ...(input.granted ? { granted: true as const } : {}) },
        policy,
      );
      if (verdict.ok) return allowed("owner", null);
      return {
        ...fromDecision(verdict),
        refusal: { reason: role === "viewer" ? "viewer" : "policy", sentence: verdict.reason },
      };
    }
    case "publish": {
      // A Member's own-Mac thread is shared only by the Owner, or where their own Ducks run on their Mac (Git Pond, Beta).
      if (role === "owner" || input.ownThreads === true) return allowed("here", null);
      return refused("own-mac", OWN_THREADS_OFF);
    }
  }
}

/**
 * The pure `person` rule. Policy comes from `decide` (never copied here): the Owner starts on their own Mac; a Member starts by
 * a signed request to the Owner's Mac (`start-duck`, direct); a Viewer never. Where is always the Pond.
 */
function person(
  input: StartInput,
  actor: Actor,
  policy: PondPolicy,
  role: "owner" | "member" | "viewer",
  defaults: () => StartAnswer["defaults"],
): StartVerdict {
  if (role === "viewer") return refused("viewer", VIEWERS_CANT_START);
  const holds = input.heldHere || input.remote;
  if (role === "owner" || input.local) {
    return holds ? allowed("here", defaults()) : refused("not-held", NO_PROJECT_HERE);
  }
  // A Member's own-Mac mode (stashed flag): their Duck runs here when they hold the project or can clone it.
  const ownThreads = input.ask ? false : input.ownThreads === true;
  if (ownThreads && holds && decide(actor, "start-thread", {}, policy).ok) return allowed("here", defaults());
  const verdict = decide(actor, "start-duck", { via: "direct" }, policy);
  if (!verdict.ok) return fromDecision(verdict);
  return allowed("owner", defaults());
}

/** The answer a surface draws: the verdict without `askable`. */
export const answerOf = (v: StartVerdict): StartAnswer => ({
  may: v.may,
  runsOn: v.runsOn,
  where: v.where,
  refusal: v.refusal,
  defaults: v.defaults,
});

/** `planStart` as the Ponds list and the old facts shape know it: the `person` path with `startDucks` already effective. */
export function planStart(facts: StartFacts, defaultsOf: () => StartAnswer["defaults"]): StartAnswer {
  return answerOf(
    decideStart({
      path: "person",
      role: facts.role,
      memberId: "me",
      policy: { reachDucks: "room", startDucks: facts.startDucks ?? "room" },
      local: !facts.shared,
      heldHere: facts.heldHere,
      remote: facts.remote,
      ownThreads: facts.ownThreads === true,
      defaults: defaultsOf,
    }),
  );
}
