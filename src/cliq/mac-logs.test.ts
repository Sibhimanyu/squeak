// The Mac app's Cliq code never writes a secret or a Cliq identity to a log: it prints nothing, and its AppLog lines are
// fixed wording (AppLog says so: "Log wording, never message text, titles, paths or ids"). Read as text, so this holds
// without building the app; a new print or an interpolated Cliq log line fails here.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCES = path.resolve(__dirname, "../../macos/Sources");

function swiftFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? swiftFiles(full) : entry.name.endsWith(".swift") ? [full] : [];
  });
}

const all = swiftFiles(SOURCES);
const cliqFiles = all.filter((file) => /cliq/i.test(path.basename(file)));
const LOGGING = /\b(print|debugPrint|dump|NSLog|os_log)\(|\bLogger\(/;

describe("the Mac app's Cliq code and logs", () => {
  it("has Cliq files to check", () => {
    expect(cliqFiles.length).toBeGreaterThanOrEqual(5);
  });

  it("prints and logs nothing from a Cliq file", () => {
    for (const file of cliqFiles) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        expect(LOGGING.test(line), `${path.basename(file)}:${index + 1}`).toBe(false);
      });
    }
  });

  it("writes every AppLog line that mentions Cliq (or its secrets) as fixed wording", () => {
    for (const file of all) {
      fs.readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (!/AppLog\.(info|error|timing)\(/.test(line)) return;
          if (!/cliq|webhook|handler|relay|secret/i.test(line)) return;
          expect(line.includes("\\("), `${path.basename(file)}:${index + 1} interpolates into a Cliq log line`).toBe(
            false,
          );
        });
    }
  });
});
