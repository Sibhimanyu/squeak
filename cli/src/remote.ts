/** Write a Git remote the way the relay stores it: lower-case host and path, no scheme, user or `.git`;
 * `git@host:a/b` becomes `host/a/b`. A bare `owner/repo` (what a person types to `join`) means GitHub. */
export function normaliseRemote(input: string): string {
  let s = input.trim();
  const scp = /^[^@/\s]+@([^:/\s]+):(?!\/)(.+)$/.exec(s);
  if (scp) s = `${scp[1]}/${scp[2]}`;
  else s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  s = s.replace(/^[^@/]+@/, "");
  const slash = s.indexOf("/");
  if (slash > 0) {
    const host = s.slice(0, slash).replace(/:\d+$/, "");
    s = `${host}${s.slice(slash)}`;
  }
  s = s
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  s = s.toLowerCase();
  const parts = s.split("/");
  if (parts.length === 2 && !(parts[0] as string).includes(".")) s = `github.com/${s}`;
  return s;
}

/** `github.com/acme/payments` → `acme/payments`. */
export function pondNameFor(remote: string): string {
  return remote.split("/").slice(1).join("/") || remote;
}

export function repoDirName(remote: string): string {
  return remote.split("/").pop() || "repo";
}
