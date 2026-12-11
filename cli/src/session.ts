import { type Api, ApiError, createApi, explain } from "./api.js";
import { flag, type Args } from "./args.js";
import { type Stored, requireLogin } from "./config.js";
import type { Ctx } from "./context.js";
import { loadDevice, rememberClone, sessionIdOf } from "./device.js";
import { CliError, RemovedFromPond } from "./errors.js";
import { type Repo, requireRepo, snapshot } from "./git.js";
import { type LocalDuck, type LocalState, pickDuck, readState, writeState } from "./state.js";
import type { EventRec, Warning } from "./types.js";

/** What a command needs: who is signed in, which folder, which Pond, which Duck. Built per command. */
export interface Session {
  c: Ctx;
  a: Args;
  login: Stored;
  api: Api;
  /** A relay call with errors turned into plain sentences. */
  call: <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => Promise<T>;
  repo: Repo;
  st: LocalState;
  save: () => Promise<void>;
  pond: () => { id: string; name: string; remote: string };
  duck: () => LocalDuck;
  /** A call that acts as the Duck (its heartbeat). A Duck the relay no longer knows is dropped from local state. */
  asDuck: <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => Promise<T>;
  beat: () => Promise<void>;
  post: (
    kind: string,
    fields?: Record<string, unknown>,
  ) => Promise<{ event: EventRec; warnings: Warning[]; routed?: { to: { name: string }; why: string } }>;
}

export async function openSession(c: Ctx, a: Args, login?: Stored): Promise<Session> {
  const stored = login ?? (await requireLogin(c));
  const repo = await requireRepo(c);
  const st = await readState(repo.gitDir);
  const api = createApi(c, stored.token);
  /** Removed from the Pond: this folder forgets it (the Pond and every Duck here) before the agent is told. */
  const forgetIfRemoved = async (err: unknown): Promise<unknown> => {
    if (err instanceof RemovedFromPond) {
      delete st.pond;
      st.ducks = [];
      st.seen = {};
      await writeState(repo.gitDir, st);
    }
    return err;
  };
  const s: Session = {
    c,
    a,
    login: stored,
    api,
    call: async (method, path, body) => {
      try {
        return (await callPlain(api, method, path, body)) as never;
      } catch (err) {
        throw await forgetIfRemoved(err);
      }
    },
    repo,
    st,
    save: async () => {
      await writeState(repo.gitDir, st);
      // The folder of a Pond's clone, for `squeak watch` to start an agent in.
      if (st.pond) await rememberClone(c, st.pond.remote, repo.root).catch(() => {});
    },
    pond() {
      if (!st.pond) {
        throw new CliError(
          "This folder has no Pond yet.",
          "Run `squeak start` (or `squeak join <owner/repo>` if someone invited you).",
          "no_pond",
          true,
        );
      }
      return st.pond;
    },
    duck: () => pickDuck(st, flag(a, "as") ?? c.env["SQUEAK_DUCK"], sessionIdOf(c.env)),
    async asDuck<T>(method: string, path: string, body?: unknown) {
      const duck = s.duck();
      try {
        const r = await api.call<T>(method, path, { duck: duck.id, ...(body === undefined ? {} : { body }) });
        return r.body;
      } catch (err) {
        if (err instanceof ApiError && err.code === "duck_gone") {
          st.ducks = st.ducks.filter((d) => d.id !== duck.id);
          await s.save();
          throw new CliError(
            `${duck.name} has left the Pond.`,
            "Run `squeak hello` to come back as a new Duck.",
            "duck_gone",
            true,
          );
        }
        throw await forgetIfRemoved(explain(err));
      }
    },
    async beat() {
      const duck = s.duck();
      const snap = await snapshot(c);
      const session = sessionIdOf(c.env);
      const device = await loadDevice(c).catch(() => undefined);
      try {
        await s.asDuck("POST", `/cli/ponds/${s.pond().id}/ducks/${duck.id}/beat`, {
          ...snap,
          ...(session ? { session } : {}),
          ...(device ? { device: device.id } : {}),
        });
      } catch (err) {
        if (err instanceof RemovedFromPond || (err instanceof CliError && err.code === "duck_gone")) throw err;
        // A missed heartbeat must not fail the command.
      }
    },
    async post(kind, fields = {}) {
      const person = a.flags["person"] === true;
      const body = { kind, ...(person ? { person: true } : {}), ...fields };
      return s.asDuck(`POST`, `/cli/ponds/${s.pond().id}/events`, body);
    },
  };
  return s;
}

export async function callPlain<T>(api: Api, method: string, path: string, body?: unknown): Promise<T> {
  try {
    return (await api.call<T>(method, path, body === undefined ? {} : { body })).body;
  } catch (err) {
    throw explain(err);
  }
}
