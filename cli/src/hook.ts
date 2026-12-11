import type { Ctx } from "./context.js";
import { sessionIdOf } from "./device.js";

/** A hook must never hold up an agent: the work gets 2 s of wall-clock time, and any failure is silence. */
export async function withinCap(work: () => Promise<string>, ms = 2000): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(""), ms);
  });
  try {
    return await Promise.race([work(), timeout]);
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

/** The harness session a hook fires for: the id the harness pipes in, else the environment's. */
export async function hookSession(c: Ctx): Promise<string | undefined> {
  try {
    const piped = JSON.parse((await c.stdin?.()) || "{}") as { session_id?: unknown };
    if (typeof piped.session_id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(piped.session_id))
      return piped.session_id;
  } catch {
    // Nothing usable piped: the environment may still name the session.
  }
  return sessionIdOf(c.env);
}
