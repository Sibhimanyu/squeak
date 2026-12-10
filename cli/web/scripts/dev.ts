// Runs the CLI web app against a LOCAL, in-memory relay (the same relay the tests use), seeded with a demo Pond, so every
// screen can be seen without any cloud. Never touches a live relay.
//   npm run cli:web:dev            then open the printed address
// One port: the built app is served from cli/web/dist and `/relay/*` is proxied to the local relay (so no CORS, and the
// page's relayBase is the path `/relay`).
import { networkInterfaces } from "node:os";
import { execFileSync } from "node:child_process";
import { createServer, request } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startCliRelay } from "../../cloud/test/cli-fixture";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "..", "dist");
const port = Number(process.env.PORT) || 5174;
const relay = await startCliRelay();

// The demo: Priya (you) and Sibhi share a Pond; Sibhi's Claude and Priya's Codex are on it; one question waits for you.
const call = async (token: string, method: string, p: string, body?: unknown, duck?: string) => {
  const r = await fetch(`${relay.url}${p}`, {
    method,
    headers: { "x-squeak-cli": token, ...(duck ? { "x-squeak-duck": duck } : {}), "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await r.json().catch(() => ({}))) as Record<string, any>;
};
const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
const priya = await relay.signIn("priya@acme.com", "Priya Nair");
const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: "github.com/acme/payments", name: "payments" })).pond;
await call(sibhi, "POST", `/cli/ponds/${pond.id}/invites`, { email: "priya@acme.com" });
await call(priya, "POST", `/cli/ponds/${pond.id}/join`);
const p = `/cli/ponds/${pond.id}`;
const ember = (await call(sibhi, "POST", `${p}/ducks`, { harness: "claude-code", intent: "api work" })).duck;
const pip = (await call(priya, "POST", `${p}/ducks`, { harness: "codex" })).duck;
const s = (body: object) => call(sibhi, "POST", `${p}/events`, body, ember.id);
const q = (body: object) => call(priya, "POST", `${p}/events`, body, pip.id);
await s({ kind: "goal", text: "Refund endpoint and its tests" });
await s({ kind: "claim", paths: ["src/refunds/**"] });
await q({ kind: "claim", paths: ["src/invoices/**", "src/refunds/shared/**"] });
await q({ kind: "goal", text: "Fix the rounding bug in invoices" });
await call(sibhi, "POST", `${p}/ducks/${ember.id}/beat`, { branch: "refunds-api", changed: ["src/refunds/api.ts"] });
await s({ kind: "say", text: "I am taking the refund endpoint. @Pip can you cover invoice rounding?" });
await s({ kind: "task.add", title: "Refund endpoint", to: "Ember" });
await s({ kind: "task.take", task: 1 });
await q({ kind: "task.add", title: "Invoice rounding", to: "Pip" });
await q({ kind: "task.take", task: 2 });
await q({ kind: "say", text: "On it. Cents, not floats." });
await s({ kind: "ask", to: "Priya", text: "Refunds in EUR or USD?" });
await q({
  kind: "milestone",
  what: "pr.opened",
  text: "Rounding fix is up for review",
  pr: "https://github.com/acme/payments/pull/41",
});

// A third Duck holds a live `squeak wait` (Waiting) and a fourth was never given a goal.
const wren = (await call(priya, "POST", `${p}/ducks`, { harness: "claude-code" })).duck;
await call(priya, "POST", `${p}/events`, { kind: "goal", text: "Review the invoice PR" }, wren.id);
// Held requests end after 50 s, so Wren asks again, as `squeak wait` does.
void (async () => {
  for (;;)
    await fetch(`${relay.url}${p}/inbox?duck=${wren.id}&after=999999&wait=50`, {
      headers: { "x-squeak-cli": priya },
    }).catch(() => undefined);
})();
await call(sibhi, "POST", `/cli/ponds/${pond.id}/ducks`, { harness: "codex" });

const token = await relay.webToken("priya@acme.com", "Priya Nair");
const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".map": "application/json",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};
execFileSync("node", [path.join(here, "build.mjs")], {
  stdio: "inherit",
  env: { ...process.env, SQUEAK_CLI_WEB_RELAY: "/relay", SQUEAK_CLI_WEB_ORIGIN: `http://localhost:${port}` },
});
createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname.startsWith("/relay/")) {
    const up = request(
      `${relay.url}${url.pathname.slice("/relay".length)}${url.search}`,
      { method: req.method, headers: { ...req.headers, host: new URL(relay.url).host } },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    req.pipe(up);
    return;
  }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try {
    const body = await readFile(path.join(dist, path.normalize(file).replace(/^(\.\.[/\\])+/, "")));
    res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, "0.0.0.0", () => {
  const exp = Date.now() + 29 * 24 * 3600 * 1000;
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  console.log(
    `CLI web on a local in-memory relay. Open (signs in as Priya):\n  http://localhost:${port}/#squeak-token=${token}&exp=${exp}` +
      (lan ? `\nOn your phone (same Wi-Fi):\n  http://${lan}:${port}/#squeak-token=${token}&exp=${exp}` : ""),
  );
});
