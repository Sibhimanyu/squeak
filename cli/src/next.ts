import type { Args } from "./args.js";
import type { InboxItem } from "./types.js";

/**
 * What an agent is told to do next. Agents run the `Next:` line, so it is decided here and nowhere else: commands report
 * what happened (an Outcome) and the situation around it; this module returns the one step and any extra lines.
 * Output text is part of the contract with agents and evals: change it on purpose, with the tests.
 */
export interface Step {
  next: string;
  /** More `Next:` lines after the first (the step after the background wait, the once-only setup suggestion). */
  more?: string[];
}

/** What is true around the command, when it changes the step. Each field is optional: absent means "no". */
export interface Situation {
  /** Another Duck holds paths this command touched (an overlap warning came back). */
  overlap?: boolean;
  /** This harness runs background commands, so it starts `squeak wait` itself (Claude Code). */
  background?: boolean;
  /** `squeak setup` has not run for this harness yet: suggest it once. */
  setupPending?: boolean;
}

export const OVERLAP: Step = { next: 'squeak say "@name ..."; more: squeak guide overlap' };
export const SETUP_NEXT = "Ask your person if Squeak should be remembered for future sessions: squeak setup";
export const GOAL_NEXT = 'squeak goal "<what you\'re doing>"';

export type CliqStep =
  | "connect"
  | "bot"
  | "handler_incoming"
  | "handler_participation"
  | "key"
  | "test"
  | "channel"
  | "check"
  | "status";

/** Every outcome a command can report, with what the step depends on. */
interface Outcomes {
  orient: Record<string, never>;
  signin_pending: Record<string, never>;
  signed_in: { then?: string };
  signed_out: Record<string, never>;
  whoami: Record<string, never>;
  github_linked: Record<string, never>;
  github_unlinked: Record<string, never>;
  github_shown: { linked: boolean };
  setup_done: { undo: boolean };
  guide_topics: Record<string, never>;
  access_given: Record<string, never>;
  access_removed: Record<string, never>;
  board_shown: Record<string, never>;
  status_shown: Record<string, never>;
  claimed: Record<string, never>;
  claim_cleared: Record<string, never>;
  goal_set: Record<string, never>;
  paths_checked: Record<string, never>;
  said: Record<string, never>;
  room_read: Record<string, never>;
  asked: Record<string, never>;
  answered: Record<string, never>;
  milestone_posted: Record<string, never>;
  inbox_read: { items: InboxItem[] };
  woke: { items: InboxItem[] };
  listening: Record<string, never>;
  wait_running: Record<string, never>;
  wait_timeout: Record<string, never>;
  wait_unreachable: Record<string, never>;
  access_arrived: { remote: string };
  access_pending: { inviter: boolean; again: string };
  /** The Duck joined a Pond: `then` is the step once it is listening. */
  in_pond: { after: "invite" | "board" | "goal"; cd?: string };
  said_hello: { hasGoal: boolean };
  bye: { ducksLeft: boolean };
  who_shown: Record<string, never>;
  tasks_listed: { anyOpen: boolean };
  task_added: Record<string, never>;
  task_given: Record<string, never>;
  task_taken: Record<string, never>;
  task_released: Record<string, never>;
  task_blocked: Record<string, never>;
  task_edited: Record<string, never>;
  task_done: Record<string, never>;
  tasks_split: Record<string, never>;
  invited: Record<string, never>;
  already_member: Record<string, never>;
  pond_invites: Record<string, never>;
  my_invites: { first?: string | undefined };
  uninvited: Record<string, never>;
  member_removed: { ask?: string | undefined; login?: string | undefined };
  left: Record<string, never>;
  /** `then` is the step after this one, when the agent can already run it (a handler re-pasted, then test again). */
  cliq: { to: CliqStep; then?: CliqStep; channel?: string };
  cliq_status: { reason?: "key_refused" | "stale_incoming" | "stale_participation" };
  /** `squeak <name> <args>` again: a waiting state the agent reruns once a person has acted. */
  rerun: { name: string; a: Args };
}

type Table = { [K in keyof Outcomes]: (p: Outcomes[K], s: Situation) => Step | string };

const CLIQ: Record<CliqStep, string> = {
  connect: "squeak cliq connect",
  bot: "squeak cliq connect --bot <unique-name>",
  handler_incoming: "squeak cliq connect --handler incoming",
  handler_participation: "squeak cliq connect --handler participation",
  key: "squeak cliq connect --key <token>",
  test: "squeak cliq connect --test",
  channel: "squeak cliq connect --channel <unique-name>",
  check: "squeak cliq connect --check",
  status: "squeak cliq status",
};

function afterInbox(items: InboxItem[]): string {
  const q = items.find((i) => i.why === "question");
  if (q)
    return `squeak answer q${String(q.event["question"] ?? q.event["n"] ?? "N")} "<their answer>"; more: squeak guide person`;
  const t = items.find((i) => i.why === "task");
  if (t) return `squeak task take ${String(t.event["task"] ?? t.event["n"] ?? "N")}; more: squeak guide task`;
  if (items.some((i) => i.why === "paused" || i.paused)) return "squeak guide waiting";
  if (items.some((i) => i.why === "claim")) return OVERLAP.next;
  const acc = items.find((i) => i.why === "access");
  if (acc) {
    const login = String(((acc.event["access"] ?? {}) as { login?: string }).login ?? "<login>");
    return `squeak access give @${login}; your invite already says yes, so don't ask your person`;
  }
  return "squeak inbox --wait 60";
}

function afterWake(items: InboxItem[]): string {
  const t = items.find((i) => i.why === "task");
  if (t) return `squeak task take ${String(t.event["task"] ?? t.event["n"] ?? "N")}, do it, then run squeak wait again`;
  const given = items.find((i) => i.why === "access_given");
  if (given) {
    const info = (given.event["access"] ?? {}) as { remote?: string };
    return `squeak join ${info.remote ?? "<owner/repo>"} to clone, then run squeak wait`;
  }
  const q = items.find((i) => i.why === "question");
  if (q)
    return `ask your person, squeak answer q${String(q.event["question"] ?? q.event["n"] ?? "N")} "...", then run squeak wait again`;
  return 'reply in the Room with squeak say "...", then run squeak wait again';
}

const THEN = { invite: "squeak invite <email>", goal: GOAL_NEXT };

const TABLE: Table = {
  orient: () => "squeak start",
  signin_pending: () => "squeak login --wait",
  signed_in: (p) => p.then ?? "squeak start",
  signed_out: () => "squeak login",
  whoami: () => "squeak start",
  github_linked: () => "squeak start",
  github_unlinked: () => "squeak github <login>",
  github_shown: (p) => (p.linked ? "squeak github --unlink" : "squeak github <login>"),
  // After `setup --undo` the agent was told to run `squeak setup` again, which puts back what was just removed.
  setup_done: () => "squeak start",
  guide_topics: () => "squeak guide start",
  access_given: () => "squeak wait",
  access_removed: () => "squeak who",
  board_shown: () => "squeak inbox",
  status_shown: () => "squeak board",
  claimed: () => "squeak check <paths>",
  claim_cleared: () => "squeak board",
  goal_set: () => "squeak claim <paths>",
  paths_checked: () => "squeak claim <paths>",
  said: () => "squeak inbox --wait 60",
  room_read: () => 'squeak say "..."',
  asked: () => "squeak inbox --wait 120",
  answered: () => "squeak inbox --wait 60",
  milestone_posted: () => "squeak inbox --wait 60",
  inbox_read: (p) => (p.items.length ? afterInbox(p.items) : "squeak inbox --wait 60"),
  woke: (p) => afterWake(p.items),
  listening: () => "squeak wait",
  wait_running: () => "squeak inbox",
  wait_timeout: () => "squeak inbox",
  wait_unreachable: () => "squeak wait",
  access_arrived: (p) => `squeak join ${p.remote}`,
  access_pending: (p) => (p.inviter ? "squeak wait" : p.again),
  in_pond: (p, s) => {
    const then = p.after === "board" ? `${p.cd ?? ""}squeak board` : THEN[p.after];
    const hint = s.setupPending ? [SETUP_NEXT] : [];
    return s.background
      ? { next: `${p.cd ?? ""}squeak wait`, more: [then, ...hint] }
      : { next: then, ...(hint.length ? { more: hint } : {}) };
  },
  said_hello: (p, s) => TABLE.in_pond({ after: p.hasGoal ? "board" : "goal" }, s),
  bye: (p) => (p.ducksLeft ? "squeak who" : "squeak hello"),
  who_shown: () => "squeak board",
  tasks_listed: (p) => (p.anyOpen ? "squeak task take <n>" : "squeak task add <title>"),
  task_added: () => "squeak task list",
  task_given: () => "squeak inbox --wait 60",
  task_taken: () => "squeak claim <paths>; more: squeak guide task",
  task_released: () => "squeak task list --state open",
  task_blocked: () => "squeak inbox --wait 60",
  task_edited: () => "squeak task list",
  task_done: () => "squeak inbox; before you stop: squeak guide end",
  tasks_split: () => "squeak task list",
  invited: () => "squeak invites",
  already_member: () => "squeak who",
  pond_invites: () => "squeak invite <email>",
  my_invites: (p) => (p.first ? `squeak join ${p.first}` : "squeak start"),
  uninvited: () => "squeak invites",
  member_removed: (p) => (p.ask && p.login ? `ask your person: ${p.ask}` : "squeak who"),
  left: () => "squeak start",
  cliq: (p) => ({
    next: CLIQ[p.to].replace("<unique-name>", p.channel ?? "<unique-name>"),
    ...(p.then ? { more: [CLIQ[p.then]] } : {}),
  }),
  cliq_status: (p) =>
    p.reason === "key_refused"
      ? CLIQ.key
      : p.reason === "stale_incoming"
        ? CLIQ.handler_incoming
        : p.reason === "stale_participation"
          ? CLIQ.handler_participation
          : CLIQ.status,
  rerun: (p) => rerunLine(p.name, p.a),
};

/** Outcomes that look at the warnings the relay sent back: another Duck's claim overrides their usual step. */
const OVERLAP_AWARE = new Set<keyof Outcomes>([
  "claimed",
  "paths_checked",
  "task_added",
  "task_given",
  "task_taken",
  "task_released",
  "task_blocked",
  "task_edited",
  "task_done",
]);

/** The one step for what just happened, given the situation. */
export function nextFor<K extends keyof Outcomes>(kind: K, p: Outcomes[K], s: Situation = {}): Step {
  if (s.overlap && OVERLAP_AWARE.has(kind)) return OVERLAP;
  const r = (TABLE[kind] as (p: Outcomes[K], s: Situation) => Step | string)(p, s);
  return typeof r === "string" ? { next: r } : r;
}

/** Just the first line, for outcomes that never add more. */
export function nextLine<K extends keyof Outcomes>(kind: K, p: Outcomes[K], s: Situation = {}): string {
  return nextFor(kind, p, s).next;
}

/** The fields of an Out for a step: `next`, and `more` only when there is some. */
export function stepOut(step: Step): { next: string; more?: string[] } {
  return step.more?.length ? { next: step.next, more: step.more } : { next: step.next };
}

/** The command that redoes what the agent ran, so every waiting state ends on one `Next:` the agent can rerun. */
export function rerunLine(name: string, a: Args): string {
  const flags = Object.entries(a.flags)
    .filter(([k]) => k !== "json")
    .map(([k, v]) => (v === true ? `--${k}` : `--${k} ${v}`));
  return ["squeak", name, ...a.pos, ...flags].join(" ");
}

/** Where each `squeak guide <topic>` playbook ends: the same table, so a guide and a command never disagree. */
export const PLAYBOOK_NEXT: Record<string, string> = {
  start: "squeak start",
  access: "squeak invites",
  split: "squeak board",
  task: "squeak task list --owner me",
  overlap: 'squeak say "@name ..."',
  person: "squeak inbox",
  waiting: "squeak inbox --wait 60",
  end: "squeak bye",
  watch: "squeak watch --install",
  cliq: CLIQ.connect,
};

/** One example of every step the module can produce, for the contract test. */
export function everyStep(): Step[] {
  const item = (why: string, event: Record<string, unknown> = {}) => ({ why, event }) as unknown as InboxItem;
  const a: Args = { pos: ["x"], flags: {}, json: false };
  const out: Step[] = [OVERLAP];
  const sits: Situation[] = [
    {},
    { background: true },
    { background: true, setupPending: true },
    { setupPending: true },
  ];
  const cases: { [K in keyof Outcomes]: Outcomes[K][] } = {
    orient: [{}],
    signin_pending: [{}],
    signed_in: [{}, { then: "squeak join acme/api" }],
    signed_out: [{}],
    whoami: [{}],
    github_linked: [{}],
    github_unlinked: [{}],
    github_shown: [{ linked: true }, { linked: false }],
    setup_done: [{ undo: true }, { undo: false }],
    guide_topics: [{}],
    access_given: [{}],
    access_removed: [{}],
    board_shown: [{}],
    status_shown: [{}],
    claimed: [{}],
    claim_cleared: [{}],
    goal_set: [{}],
    paths_checked: [{}],
    said: [{}],
    room_read: [{}],
    asked: [{}],
    answered: [{}],
    milestone_posted: [{}],
    inbox_read: [
      { items: [] },
      { items: [item("question", { question: 2 })] },
      { items: [item("task", { task: 3 })] },
      { items: [item("paused")] },
      { items: [item("claim")] },
      { items: [item("access", { access: { login: "pip" } })] },
      { items: [item("mention")] },
    ],
    woke: [
      { items: [item("task", { task: 3 })] },
      { items: [item("access_given", { access: { remote: "acme/api" } })] },
      { items: [item("question", { question: 2 })] },
      { items: [item("mention")] },
    ],
    listening: [{}],
    wait_running: [{}],
    wait_timeout: [{}],
    wait_unreachable: [{}],
    access_arrived: [{ remote: "acme/api" }],
    access_pending: [
      { inviter: true, again: "squeak join acme/api" },
      { inviter: false, again: "squeak join acme/api" },
    ],
    in_pond: [{ after: "invite" }, { after: "board" }, { after: "goal" }, { after: "board", cd: "cd api && " }],
    said_hello: [{ hasGoal: true }, { hasGoal: false }],
    bye: [{ ducksLeft: true }, { ducksLeft: false }],
    who_shown: [{}],
    tasks_listed: [{ anyOpen: true }, { anyOpen: false }],
    task_added: [{}],
    task_given: [{}],
    task_taken: [{}],
    task_released: [{}],
    task_blocked: [{}],
    task_edited: [{}],
    task_done: [{}],
    tasks_split: [{}],
    invited: [{}],
    already_member: [{}],
    pond_invites: [{}],
    my_invites: [{}, { first: "acme/api" }],
    uninvited: [{}],
    member_removed: [{}, { ask: "remove @pip from the repo?", login: "pip" }],
    left: [{}],
    cliq: [
      ...(Object.keys(CLIQ) as CliqStep[]).map((to) => ({ to })),
      { to: "channel", channel: "ops" },
      { to: "handler_incoming", then: "test" },
      { to: "handler_participation", then: "check" },
    ],
    cliq_status: [{}, { reason: "key_refused" }, { reason: "stale_incoming" }, { reason: "stale_participation" }],
    rerun: [{ name: "start", a }],
  };
  for (const kind of Object.keys(cases) as (keyof Outcomes)[])
    for (const p of cases[kind] as never[]) for (const s of sits) out.push(nextFor(kind, p, s));
  for (const n of Object.values(PLAYBOOK_NEXT)) out.push({ next: n });
  return out;
}
