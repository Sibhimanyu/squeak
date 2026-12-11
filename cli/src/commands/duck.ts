import { flag, type Args } from "../args.js";
import type { Ctx } from "../context.js";
import { accountOf, linkGithub, signedInLine } from "./account.js";
import { loadDevice, sessionIdOf } from "../device.js";
import { detectHarness, normaliseHarness } from "../harness.js";
import { autoSetup } from "../setup.js";
import { listen } from "../listen.js";
import { duckLabel, ownerName } from "../render.js";
import { openSession, type Session } from "../session.js";
import type { Duck, Out, PondState } from "../types.js";

/** Say hello: the Pond makes a Duck for this agent session and local state remembers it. */
export async function sayHello(s: Session): Promise<Out> {
  const given = flag(s.a, "harness");
  const harness = given ? normaliseHarness(given) : detectHarness(s.c.env);
  const model = flag(s.a, "model");
  const intent = flag(s.a, "intent");
  // The harness session id and this computer's id let `squeak watch` resume this very session for a later Task.
  const session = sessionIdOf(s.c.env);
  const device = await loadDevice(s.c).catch(() => undefined);
  const body = {
    harness,
    ...(model ? { model } : {}),
    ...(intent ? { intent } : {}),
    ...(session ? { session } : {}),
    ...(device ? { device: device.id } : {}),
  };
  const { duck } = await s.call<{ duck: Duck }>("POST", `/cli/ponds/${s.pond().id}/ducks`, body);
  const owner = ownerName(duck) || s.login.name;
  const kind = duck.harness ?? harness;
  s.st.ducks.push({ id: duck.id, name: duck.name, harness: kind, owner });
  await s.save();
  const pond = s.pond();
  return {
    data: { duck: { id: duck.id, name: duck.name, harness: kind, owner }, pond },
    lines: [
      `You're ${duckLabel({ id: duck.id, name: duck.name, harness: kind, owner: { name: owner } })}, in Pond ${pond.name}.`,
    ],
    next: "squeak board",
  };
}

export async function hello(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  s.pond();
  const as = flag(a, "as");
  const account = accountOf(s.login);
  const linked = [...(await linkGithub(s.c, s.api, s.login)), ...(await autoSetup(c)).lines];
  const existing = as ? s.st.ducks.find((d) => d.name.toLowerCase() === as.replace(/^@/, "").toLowerCase()) : undefined;
  const given = flag(a, "goal") ?? flag(a, "intent");
  if (!existing) {
    const hi = await sayHello(s);
    // A goal given with --goal rides on the first hello (--intent already did).
    if (given && !flag(a, "intent")) await s.post("goal", { text: given });
    const l = listen(c, given ? (hi.next ?? "squeak board") : GOAL_NEXT, "");
    return {
      ...hi,
      data: { account, ...hi.data },
      lines: [signedInLine(account), ...linked, ...hi.lines, ...(given ? [] : [NO_GOAL_LINE]), ...l.lines],
      next: l.next,
      more: l.more,
    };
  }
  let hasGoal = Boolean(given);
  if (given) await s.post("goal", { text: given });
  else {
    await s.beat();
    const state = await s.call<PondState>("GET", `/cli/ponds/${s.pond().id}/state`);
    hasGoal = Boolean(state.ducks.find((d) => d.id === existing.id)?.goal);
  }
  const l = listen(c, hasGoal ? "squeak board" : GOAL_NEXT);
  return {
    data: { account, duck: existing, pond: s.pond() },
    lines: [
      signedInLine(account),
      ...linked,
      `You're ${existing.name} again in Pond ${s.pond().name}.`,
      ...(hasGoal ? [] : [NO_GOAL_LINE]),
      ...l.lines,
    ],
    next: l.next,
    more: l.more,
  };
}

const NO_GOAL_LINE = "Your card shows no goal yet, so teammates can't see what you're doing.";
const GOAL_NEXT = 'squeak goal "<what you\'re doing>"';

export async function bye(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  const duck = s.duck();
  await s.call("DELETE", `/cli/ponds/${s.pond().id}/ducks/${duck.id}`);
  s.st.ducks = s.st.ducks.filter((d) => d.id !== duck.id);
  delete s.st.seen[duck.id];
  await s.save();
  return {
    data: { duck: duck.name, left: true },
    lines: [`${duck.name} said goodbye. Its open Tasks went back to open.`],
    next: s.st.ducks.length ? "squeak who" : "squeak hello",
  };
}

/** One line per Member: their role and Ducks, or "no Duck right now". */
export function memberLines(state: PondState): string[] {
  return state.members.map((m) => {
    const ducks = state.ducks
      .filter((d) => typeof d.owner === "object" && d.owner?.userId === m.userId)
      .map((d) => d.name);
    const role = m.role === "owner" ? "Owner" : "Member";
    return `  ${m.name} (${role}): ${ducks.length ? `Ducks ${ducks.join(", ")}` : "no Duck right now"}`;
  });
}

export async function who(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  const state = await s.call<PondState>("GET", `/cli/ponds/${s.pond().id}/state`);
  const mine = new Set(s.st.ducks.map((d) => d.id));
  const lines = state.ducks.map((d) => {
    const bits = [d.presence === "away" ? "away" : "active"];
    if (d.goal) bits.push(d.goal);
    return `${duckLabel(d)}${mine.has(d.id) ? " (you)" : ""} · ${bits.join(" · ")}`;
  });
  if (!lines.length) lines.push("Nobody has said hello in this Pond yet.");
  lines.push("Members (joined = Member; a Member may have no Duck right now):", ...memberLines(state));
  return { data: { ducks: state.ducks, members: state.members }, lines, next: "squeak board" };
}
