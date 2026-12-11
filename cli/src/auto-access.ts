import { createApi } from "./api.js";
import { loadLogin } from "./config.js";
import type { Ctx } from "./context.js";
import { findRepo, gh, githubRepoOf } from "./git.js";
import { readState } from "./state.js";
import { callPlain } from "./session.js";

/**
 * Inviting someone already says yes to their GitHub access, so when a Member you invited asks for it (they joined and can't
 * open the private repository) your next squeak command of any kind gives it: no question to your person.
 * Never throws and never fails the command it rides on.
 */
export async function autoGrantAccess(c: Ctx): Promise<string[]> {
  try {
    const login = await loadLogin(c);
    if (!login) return [];
    const repo = await findRepo(c);
    if (!repo) return [];
    const st = await readState(repo.gitDir);
    const ghRepo = st.pond ? githubRepoOf(st.pond.remote) : undefined;
    if (!st.pond || !ghRepo) return [];
    const api = createApi(c, login.token);
    const { requests } = await callPlain<{ requests: { userId: string; name: string; login: string }[] }>(
      api,
      "GET",
      `/cli/ponds/${st.pond.id}/access-requests`,
    );
    const lines: string[] = [];
    for (const r of requests) {
      const put = await gh(c, [
        "api",
        "-X",
        "PUT",
        `repos/${ghRepo}/collaborators/${r.login}`,
        "-f",
        "permission=push",
      ]);
      if (!put.ok) {
        lines.push(
          `Couldn't give @${r.login} access to ${ghRepo} yet${put.err ? ` (${put.err.split("\n").pop()})` : ""}. Squeak tries again on your next command; \`squeak access give @${r.login}\` does it by hand.`,
        );
        continue;
      }
      await callPlain(api, "POST", `/cli/ponds/${st.pond.id}/access-given`, {
        member: r.userId,
        login: r.login,
        permission: "push",
      });
      lines.push(
        `Gave ${r.name} (@${r.login}) push access to ${ghRepo}, as part of your invite. Their Ducks are told in the Room.`,
      );
    }
    return lines;
  } catch {
    return [];
  }
}
