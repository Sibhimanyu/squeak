import type { SourceRules } from "./types.js";

/** What a test host that behaves like Conductor declares (the add-on's observer declares the real one). */
const CONDUCTOR_RULES: SourceRules = {
  label: "Conductor",
  authoritative: { precedence: 10, graceMs: 30_000 },
  hostManagedLiveness: true,
  actionable: true,
};

interface HostLike {
  hostId?: string;
  hostSessionId?: string | null;
  hostWorkspaceId?: string | null;
  origin?: string;
  source?: string;
  rules?: SourceRules;
}

/** Test support: what the Conductor observer adds, derived from the host* fields of a fixture. */
export function withHost<T extends HostLike>(fixture: T): T {
  if (fixture.hostId) return fixture;
  if (!fixture.hostSessionId && fixture.origin !== "conductor" && fixture.source !== "conductor") return fixture;
  return {
    ...fixture,
    hostId: "conductor",
    hostSessionId: fixture.hostSessionId ?? null,
    hostWorkspaceId: fixture.hostWorkspaceId ?? null,
    rules: CONDUCTOR_RULES,
  };
}
