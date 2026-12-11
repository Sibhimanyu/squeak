import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Ctx } from "./context.js";
import { localGhPath } from "./git.js";

/** The only code that installs `gh`: tests pass fakes, so no test runs brew or downloads anything. */
export interface InstallDeps {
  hasBrew(c: Ctx): Promise<boolean>;
  brewInstall(c: Ctx): Promise<boolean>;
  download(c: Ctx): Promise<{ ok: boolean; err?: string }>;
}

export type Installed = { how: "brew" | "download"; path?: string } | { how: "failed"; err: string };

/** `brew install gh` when Homebrew is here (it needs no admin rights), else GitHub's own release archive. */
export async function installGh(c: Ctx, deps: InstallDeps = realDeps): Promise<Installed> {
  let brewErr = "";
  if (await deps.hasBrew(c)) {
    if (await deps.brewInstall(c)) return { how: "brew" };
    brewErr = "brew install gh failed; ";
  }
  const d = await deps.download(c);
  if (d.ok) return { how: "download", path: localGhPath(c) };
  return { how: "failed", err: brewErr + (d.err ?? "the download failed") };
}

function run(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { env, timeout, maxBuffer: 16 << 20 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout) + String(stderr) }),
    );
  });
}

const brewBin = (c: Ctx) => c.env["SQUEAK_BREW"] ?? "brew";
const envOf = (c: Ctx): NodeJS.ProcessEnv => ({
  PATH: process.env["PATH"],
  ...c.env,
  HOMEBREW_NO_AUTO_UPDATE: "1",
  HOMEBREW_NO_ENV_HINTS: "1",
});

const realDeps: InstallDeps = {
  hasBrew: async (c) => (await run(brewBin(c), ["--version"], envOf(c), 15_000)).ok,
  brewInstall: async (c) => (await run(brewBin(c), ["install", "gh"], envOf(c), 600_000)).ok,
  download: downloadGh,
};

const OS: Record<string, string> = { darwin: "macOS", linux: "linux" };
const ARCH: Record<string, string> = { arm64: "arm64", x64: "amd64" };

interface Release {
  tag_name: string;
  assets: { name: string; browser_download_url: string }[];
}

/** GitHub's official `gh` release for this OS and CPU, checked against the release's checksums file, into Squeak's folder. */
export async function downloadGh(c: Ctx): Promise<{ ok: boolean; err?: string }> {
  const platform = c.platform ?? process.platform;
  const os = OS[platform];
  const arch = ARCH[process.arch];
  if (!os || !arch) return { ok: false, err: `no GitHub CLI download for ${platform}/${process.arch}` };
  const work = await mkdtemp(join(tmpdir(), "squeak-gh-"));
  try {
    const api = c.env["SQUEAK_GH_RELEASE_URL"] ?? "https://api.github.com/repos/cli/cli/releases/latest";
    const rel = (await (await c.fetch(api, { headers: { accept: "application/vnd.github+json" } })).json()) as Release;
    const version = rel.tag_name.replace(/^v/, "");
    const archive = `gh_${version}_${os}_${arch}.${os === "macOS" ? "zip" : "tar.gz"}`;
    const asset = rel.assets.find((a) => a.name === archive);
    const sums = rel.assets.find((a) => a.name === `gh_${version}_checksums.txt`);
    if (!asset || !sums) return { ok: false, err: `release ${rel.tag_name} has no ${archive}` };
    const checksums = await (await c.fetch(sums.browser_download_url)).text();
    const want = checksums
      .split("\n")
      .map((l) => l.trim().split(/\s+/))
      .find((p) => p[1] === archive)?.[0];
    if (!want) return { ok: false, err: `no checksum listed for ${archive}` };
    const bytes = Buffer.from(await (await c.fetch(asset.browser_download_url)).arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== want) {
      return { ok: false, err: `the downloaded ${archive} did not match its checksum, so it was thrown away` };
    }
    const file = join(work, archive);
    await writeFile(file, bytes);
    const out = join(work, "x");
    await mkdir(out);
    const x =
      os === "macOS"
        ? await run("unzip", ["-q", file, "-d", out], process.env, 120_000)
        : await run("tar", ["-xzf", file, "-C", out], process.env, 120_000);
    if (!x.ok) return { ok: false, err: `couldn't unpack ${archive}` };
    const folder = (await readdir(out))[0];
    const to = localGhPath(c);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(join(out, folder ?? "", "bin", "gh"), to);
    await chmod(to, 0o755);
    return { ok: true };
  } catch (e) {
    return { ok: false, err: e instanceof Error ? e.message : String(e) };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
