// Scans the per-family route tables (04.9): every route appears once, every entry is well formed, no family file reads a
// raw header (the principal only), and the routes the characterisation pins each land in exactly one family.
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const dir = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const files = readdirSync(dir)
  .filter((f) => /^routes-.*\.js$/.test(f))
  .sort();
const tables = files.map((f) => ({ file: f, routes: require(`${dir}${f}`).ROUTES as any[] }));
const STAGES = ["open", "account", "scoped", "keyed"];

describe("route tables", () => {
  it("has the ten families, each with a non-empty table", () => {
    expect(files).toEqual([
      "routes-account.js",
      "routes-avatar.js",
      "routes-blobs.js",
      "routes-cliq.js",
      "routes-devices.js",
      "routes-invites.js",
      "routes-people.js",
      "routes-pond-store.js",
      "routes-stream.js",
      "routes-zoho.js",
    ]);
    for (const t of tables) expect(t.routes.length, t.file).toBeGreaterThan(0);
  });

  it("lists every route once, with a known stage and a match and a run", () => {
    const ids = tables.flatMap((t) => t.routes.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of tables.flatMap((t) => t.routes)) {
      expect(typeof r.id).toBe("string");
      expect(STAGES).toContain(r.stage);
      expect(typeof r.match).toBe("function");
      expect(typeof r.run).toBe("function");
    }
  });

  it("never reads a raw header in a family file", () => {
    for (const f of files) {
      const text = readFileSync(`${dir}${f}`, "utf8");
      expect(text, f).not.toMatch(/\.headers\b|headers\[|x-squeak-/);
    }
  });

  it("matches a probe of every pinned route in exactly one family", () => {
    const probe = (method: string, url: string) => {
      const u = new URL(url, "http://relay");
      const c = { route: u.pathname, method, url: u, who: { operator: true }, mac: null };
      return tables.filter((t) => t.routes.some((r) => r.match(c))).map((t) => t.file);
    };
    const POND = "P".repeat(30);
    const cases: Array<[string, string, string]> = [
      ["GET", "/invites/preview?code=x", "routes-invites.js"],
      ["GET", "/me", "routes-account.js"],
      ["GET", "/account/handoff", "routes-account.js"],
      ["GET", "/account/zoho-photo/start", "routes-zoho.js"],
      ["GET", "/account/overview", "routes-people.js"],
      ["POST", "/account/invitations/abc/join", "routes-invites.js"],
      ["GET", "/account/ponds", "routes-people.js"],
      ["POST", "/account/pond-leaves", "routes-people.js"],
      ["POST", "/account/pond-devices", "routes-people.js"],
      ["GET", "/invites", "routes-invites.js"],
      ["GET", `/ponds/${POND}/read`, "routes-people.js"],
      ["POST", `/ponds/${POND}/share`, "routes-invites.js"],
      ["POST", `/ponds/${POND}/invites/abc/resend`, "routes-invites.js"],
      ["GET", `/ponds/${POND}/people`, "routes-people.js"],
      ["DELETE", `/ponds/${POND}`, "routes-people.js"],
      ["POST", `/ponds/${POND}/members/accounts`, "routes-people.js"],
      ["GET", "/account/devices/d1", "routes-devices.js"],
      ["PUT", "/account/avatar", "routes-avatar.js"],
      ["POST", "/account/macs/ask", "routes-account.js"],
      ["DELETE", "/account/macs/abc", "routes-account.js"],
      ["GET", "/cliq/connect?t=x", "routes-cliq.js"],
      ["POST", "/cliq/connect", "routes-cliq.js"],
      ["POST", "/account/cliq/ticket", "routes-cliq.js"],
      ["POST", "/account/cliq/status", "routes-cliq.js"],
      ["POST", "/account/cliq/confirm", "routes-cliq.js"],
      ["POST", "/account/cliq/lookup", "routes-cliq.js"],
      ["POST", "/account/cliq/unlink-cliq", "routes-cliq.js"],
      ["GET", "/account/cliq/links", "routes-cliq.js"],
      ["DELETE", `/account/cliq/links/${"L".repeat(43)}`, "routes-cliq.js"],
      ["GET", "/blob?pond=x&id=y", "routes-blobs.js"],
      ["GET", "/changes?pond=x", "routes-pond-store.js"],
      ["POST", "/account/names", "routes-account.js"],
      ["POST", "/pond-token", "routes-pond-store.js"],
      ["GET", "/ping", "routes-stream.js"],
      ["POST", "/live/token", "routes-stream.js"],
      ["POST", "/token", "routes-stream.js"],
      ["GET", "/doc?path=x", "routes-pond-store.js"],
      ["GET", "/list?prefix=x", "routes-pond-store.js"],
    ];
    for (const [method, url, family] of cases) expect(probe(method, url), `${method} ${url}`).toEqual([family]);
    expect(probe("GET", "/nowhere")).toEqual([]);
  });
});
