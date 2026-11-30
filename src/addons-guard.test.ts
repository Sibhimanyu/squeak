import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.dirname(fileURLToPath(import.meta.url));
const ADDONS = path.resolve(SRC, "..", "addons");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("core and add-ons", () => {
  it("nothing under src/ imports from addons/ (core builds and runs with the folder deleted)", () => {
    const offenders = walk(SRC)
      .filter((file) => path.basename(file) !== "addons-guard.test.ts")
      .filter((file) => /(?:from|import)\s*\(?\s*["'][^"']*addons\/[^"']+["']/.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  it("no core file imports a Conductor-only module that moved into the add-on", () => {
    const moved =
      /["'][^"']*(conductor-registry|conductor-mirror|conductor-ui|conductor-link|relay-retire|session-reply)\.js["']/;
    const offenders = walk(SRC)
      .filter((file) => path.basename(file) !== "addons-guard.test.ts")
      .filter((file) => moved.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  it("no core file imports RasanAI code that moved into the add-on", () => {
    const moved = /["'][^"']*(workflows\/rasanai|phone-media)(\/[^"']*)?(\.js)?["']/;
    const offenders = walk(SRC)
      .filter((file) => path.basename(file) !== "addons-guard.test.ts")
      .filter((file) => moved.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  it("add-ons import only these src modules", () => {
    const found = new Set<string>();
    const specifier = /(?:from|import)\s*\(?\s*["'](\.[^"']*)["']/g;
    for (const file of walk(ADDONS)) {
      for (const match of fs.readFileSync(file, "utf8").matchAll(specifier)) {
        const resolved = path.resolve(path.dirname(file), match[1]!);
        if (!resolved.startsWith(SRC + path.sep)) continue;
        found.add("src/" + path.relative(SRC, resolved).replace(/\.(js|ts)$/, ""));
      }
    }
    expect(
      [...found].sort(),
      "An add-on imports a src module that is not on this list. Core must keep building without addons/: " +
        "update the list deliberately (add or remove the module) only if the new dependency is intended.",
    ).toEqual(ADDON_SRC_IMPORTS);
  });

  it("Conductor-only helpers live in the add-on, not in core", () => {
    for (const gone of ["utils/branch-name.ts", "utils/workspace-priority.ts", "adapters/claude-code.ts"]) {
      expect(fs.existsSync(path.join(SRC, gone)), gone).toBe(false);
    }
  });
});

// Every src module under addons/ imports, sorted. Keep deliberate: see the test above.
const ADDON_SRC_IMPORTS: string[] = [
  "src/adapters/codex-app-server",
  "src/addon-host",
  "src/addons",
  "src/fleet/activity",
  "src/fleet/answer",
  "src/fleet/answer-command",
  "src/fleet/ask-format",
  "src/fleet/background-work",
  "src/fleet/chat-models",
  "src/fleet/chat-setup",
  "src/fleet/chat-starter",
  "src/fleet/external-hooks",
  "src/fleet/file-mention",
  "src/fleet/fleet-monitor",
  "src/fleet/hands",
  "src/fleet/hook-ingress",
  "src/fleet/hook-install",
  "src/fleet/host-fixtures",
  "src/fleet/merge",
  "src/fleet/model-labels",
  "src/fleet/new-chat",
  "src/fleet/observers/claude-cowork",
  "src/fleet/observers/claude-transcript",
  "src/fleet/observers/codex-rollout",
  "src/fleet/observers/process-liveness",
  "src/fleet/pending-question",
  "src/fleet/question",
  "src/fleet/reply-types",
  "src/fleet/terminal-addon-replier",
  "src/fleet/terminal-process",
  "src/fleet/transcript",
  "src/fleet/types",
  "src/fleet/window-tabs",
  "src/fleet/work-steps",
  "src/native/claude-model",
  "src/native/model-catalog",
  "src/native/store",
  "src/native/types",
  "src/remote/phone-image",
  "src/remote/remote-bridge",
  "src/squeak/system-proxy",
  "src/squeak/uninstall",
  "src/types",
  "src/utils/logger",
  "src/workflows/types",
];
