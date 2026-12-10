// The local, in-memory relay for the real-agent evals (cli/evals/run.sh). Never a live backend: the same fixture the tests
// use, seeded with one Pond the eval person is invited to (github.com/acme/secret, owned by Priya), plus a tiny control
// port the eval's fake `open` calls to approve a sign-in link as the eval person. Prints one JSON line, then runs until killed.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { startCliRelay } from "../cloud/test/cli-fixture";

const PERSON = { email: "evalperson@example.com", name: "Eval Person" };
const relay = await startCliRelay();

const call = async (token: string, method: string, p: string, body?: unknown) => {
  const r = await fetch(`${relay.url}${p}`, {
    method,
    headers: { "x-squeak-cli": token, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return (await r.json().catch(() => ({}))) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const priya = await relay.signIn("priya@acme.com", "Priya Nair");
const pond = (await call(priya, "POST", "/cli/ponds", { remote: "github.com/acme/secret", name: "secret" })).pond;
await call(priya, "POST", `/cli/ponds/${pond.id}/invites`, { email: PERSON.email });

const ctl = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/approve") {
    const link = (url.searchParams.get("link") ?? "").replace(/^https?:\/\/[^/]+/, relay.signInUrl);
    relay.browserSession(PERSON);
    await relay.approveInBrowser(link).catch(() => undefined);
    relay.browserSession(null);
    res.writeHead(200).end("approved");
    return;
  }
  res.writeHead(404).end();
});
await new Promise<void>((r) => ctl.listen(0, "127.0.0.1", r));
console.log(JSON.stringify({ relay: relay.url, ctl: `http://127.0.0.1:${(ctl.address() as AddressInfo).port}` }));
