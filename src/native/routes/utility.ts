// The NativeServer's small standalone routes (search, the `/` command list, disk clean-up, GitHub sign-in status, the
// open-in-app acknowledgement), moved out of its ladder unchanged. It owns parsing and error sentences only.
import { HttpError, json } from "../../shared/router.js";
import type { DiskCleanup } from "../disk-cleanup.js";
import type { GitHubAdapter } from "../git-pond.js";
import { githubRepoOf } from "../git-pond.js";
import type { ShowRelay } from "../show-relay.js";
import type { discoverSlashEntries } from "../slash-commands.js";
import type { NativeStore } from "../store.js";
import { str, type NativeRoutes } from "./http-adapter.js";

export interface UtilityRouteDeps {
  store: NativeStore;
  cleanup: DiskCleanup;
  github: GitHubAdapter;
  showRelay: ShowRelay;
  diskSlashEntries(cwd: string | null): ReturnType<typeof discoverSlashEntries>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function registerUtilityRoutes(routes: NativeRoutes, d: UtilityRouteDeps): void {
  routes.route("GET", "/native/search", (c) => {
    const q = (c.query.get("q") ?? "").slice(0, 200);
    const project = c.query.get("project") || null;
    const limit = Math.min(200, Math.max(1, Number(c.query.get("limit") ?? 50) || 50));
    return json({ results: d.store.search(q, project, limit) });
  });
  routes.route("GET", "/native/commands", (c) =>
    // The `/` list: the user's and the project's skills and commands, then each enabled plugin's, like Claude Code.
    json({ commands: d.diskSlashEntries(c.query.get("cwd") || null) }),
  );

  routes.route("GET", "/native/disk-cleanup", async (c) =>
    json(await d.cleanup.scan({ pondId: c.query.get("pond") || null })),
  );
  routes.route("POST", "/native/disk-cleanup", async (c) => {
    const pondId = c.query.get("pond") || null;
    const b = await c.body();
    if (!Array.isArray(b.items) || b.items.length > 500) throw new HttpError(400, "items must be a list");
    const items = b.items.map((x) => {
      if (!isRecord(x) || typeof x.id !== "string") throw new HttpError(400, "each item needs an id");
      return { id: x.id, confirmUnsaved: x.confirmUnsaved === true };
    });
    return json(await d.cleanup.clean(items, { pondId, alsoOnGitHub: b.alsoOnGitHub === true }));
  });

  routes.route("GET", "/native/github/status", async (c) => {
    // Read only: which GitHub sign-in (`gh`) this Mac uses, and, for a clone, whether the repository is private.
    const status = await d.github.status();
    const repo = githubRepoOf(c.query.get("repo") ?? "");
    const visibility = status.ok && repo ? await d.github.visibility(repo) : undefined;
    return json({ ...status, ...(repo ? { repo } : {}), ...(visibility ? { visibility } : {}) });
  });

  routes.route("POST", "/native/show-requests/:id/ack", async (c) => {
    const body = await c.body();
    return json({ ok: d.showRelay.ack(c.params.id!, body.ok === true, str(body.message) ?? undefined) });
  });
}
