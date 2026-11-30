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

  it("core fleet code and the daemon speak of a host, not of Conductor, outside named compatibility spots", () => {
    const files = [
      ...walk(path.join(SRC, "fleet")).filter((file) => !file.endsWith(".test.ts")),
      ...["squeak/app.ts", "squeak/uninstall.ts", "voice/favorites.ts", "voice/fixtures.ts"].map((file) =>
        path.join(SRC, file),
      ),
    ];
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC, file);
      const allowed = CONDUCTOR_ALLOWLIST.filter((entry) => entry.file === rel);
      fs.readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (!/conductor/i.test(line)) return;
          if (allowed.some((entry) => entry.line.test(line))) return;
          offenders.push(`${rel}:${index + 1}: ${line.trim()}`);
        });
    }
    expect(
      offenders,
      "Core says 'host' or 'a chat'; a host's name reaches people through the add-on's rules.label. " +
        "Keep a compatibility spot only by adding it to CONDUCTOR_ALLOWLIST with its reason.",
    ).toEqual([]);
    for (const entry of CONDUCTOR_ALLOWLIST) {
      const text = fs.readFileSync(path.join(SRC, entry.file), "utf8");
      expect(
        text.split("\n").some((line) => entry.line.test(line)),
        `stale allowlist entry: ${entry.file} ${entry.line} (${entry.reason})`,
      ).toBe(true);
    }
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
  "src/fleet/last-agent-message",
  "src/fleet/merge",
  "src/fleet/model-labels",
  "src/fleet/new-chat",
  "src/fleet/observers/claude-transcript",
  "src/fleet/observers/codex-rollout",
  "src/fleet/observers/process-liveness",
  "src/fleet/observers/tail",
  "src/fleet/pending-question",
  "src/fleet/question",
  "src/fleet/reply-types",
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

// Lines in core that may still say "conductor": each is a stored value, a wire key, a script name or a file moving
// out in another slice. A new one needs a reason a reader can check.
const CONDUCTOR_ALLOWLIST: Array<{ file: string; line: RegExp; reason: string }> = [
  {
    file: "fleet/types.ts",
    line: /SessionOrigin = /,
    reason: "stored and wire origin value `conductor` (aliases until the iPhone's next release)",
  },
  { file: "fleet/notice-log.ts", line: /origin === "conductor"/, reason: "compares the stored origin value" },
  { file: "fleet/radar.ts", line: /case "conductor":/, reason: "switch over the stored origin value" },
  {
    file: "fleet/reply-types.ts",
    line: /via: "conductor"/,
    reason: "wire value of ReplyOutcome.via the phone and the add-on replier send",
  },
  { file: "fleet/answer.ts", line: /via: "host" \| "conductor"/, reason: "wire value of AnswerResult.via" },
  {
    file: "fleet/fleet-controller.ts",
    line: /via === "conductor"/,
    reason: "compares the wire value of ReplyOutcome.via",
  },
  {
    file: "fleet/notify-settings.ts",
    line: /conductor/,
    reason: "old settings files and phones still send `conductor` for `replyable`",
  },
  {
    file: "fleet/pending-question.ts",
    line: /mcp__conductor__AskUserQuestion/,
    reason: "the tool name the other host's agents call",
  },
  { file: "fleet/fleet-store.ts", line: /conductor_session_id/, reason: "existing DB column, kept (no migration)" },
  { file: "fleet/reply-router.ts", line: /conductor_session_id/, reason: "comment naming the existing DB column" },
  {
    file: "fleet/runtime.ts",
    line: /conductor(Waiting|SessionId|WorkspaceId|\*)/,
    reason: "/state wire keys kept as aliases until the iPhone's next release (06.1a)",
  },
  {
    file: "fleet/window-tabs.ts",
    line: /result\.conductor/,
    reason: "key Squeak Hands (the Swift helper) reports its route under",
  },
  {
    file: "fleet/host-fixtures.ts",
    line: /onductor|CONDUCTOR/,
    reason: "test support standing in for the add-on's own declaration",
  },
  { file: "voice/fixtures.ts", line: /"conductor/, reason: "fixture session carries the stored origin and key prefix" },
  { file: "squeak/uninstall.ts", line: /restartConductor/, reason: "event key the Mac app decodes" },
  {
    file: "squeak/app.ts",
    line: /Conductor/,
    reason: "agent help text kept as is (brief 06.1b); also edited in 06.3b near line 75",
  },
  { file: "fleet/terminal-process.ts", line: /Conductor/, reason: "moving in 06.3b" },
];
