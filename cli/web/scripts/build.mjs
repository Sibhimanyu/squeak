// Builds the Squeak CLI's web app to cli/web/dist: one JS bundle (Preact inlined), one CSS file, index.html and the brand
// duck copied from brand/logo/svg (never redrawn). The cloud addresses come from config/<env>.json (SQUEAK_CLI_WEB_ENV,
// default development), each overridable for one build: SQUEAK_CLI_WEB_RELAY, SQUEAK_CLI_WEB_SIGNIN, SQUEAK_CLI_WEB_ORIGIN.
//   node cli/web/scripts/build.mjs [outdir]
import { build } from "esbuild";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const out = path.resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? path.join(root, "dist"));
const env = process.env.SQUEAK_CLI_WEB_ENV ?? "development";
const config = JSON.parse(await readFile(path.join(root, "config", `${env}.json`), "utf8"));
if (process.env.SQUEAK_CLI_WEB_RELAY) {
  config.relayBase = process.env.SQUEAK_CLI_WEB_RELAY;
  config.signInBase = process.env.SQUEAK_CLI_WEB_SIGNIN ?? process.env.SQUEAK_CLI_WEB_RELAY;
} else if (process.env.SQUEAK_CLI_WEB_SIGNIN) config.signInBase = process.env.SQUEAK_CLI_WEB_SIGNIN;
if (process.env.SQUEAK_CLI_WEB_ORIGIN) config.appOrigin = process.env.SQUEAK_CLI_WEB_ORIGIN;

await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, "brand"), { recursive: true });
await build({
  entryPoints: { app: path.join(root, "src/main.tsx") },
  outdir: out,
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: true,
  jsx: "automatic",
  jsxImportSource: "preact",
  define: { __SQUEAK_CLI_WEB_CONFIG__: JSON.stringify(config) },
  logLevel: "warning",
});
await cp(path.join(root, "src/styles.css"), path.join(out, "app.css"));
await cp(path.join(root, "index.html"), path.join(out, "index.html"));
await cp(
  path.join(root, "..", "..", "brand/logo/svg/squeak-duck-full-color.svg"),
  path.join(out, "brand", "squeak-duck-full-color.svg"),
);
const brand = path.join(root, "..", "..", "brand");
for (const f of [
  "squeak-lockup-horizontal-ink.svg",
  "squeak-lockup-horizontal-paper.svg",
  "squeak-duck-silhouette.svg",
])
  await cp(path.join(brand, "logo/svg", f), path.join(out, "brand", f));
await mkdir(path.join(out, "fonts"), { recursive: true });
for (const f of [
  "Figtree/Figtree-400.ttf",
  "Figtree/Figtree-600.ttf",
  "Figtree/Figtree-700.ttf",
  "Inter/Inter-Regular.otf",
  "Inter/Inter-Medium.otf",
  "Inter/Inter-SemiBold.otf",
  "JetBrainsMono/JetBrainsMono-Regular.ttf",
])
  await cp(path.join(brand, "fonts", f), path.join(out, "fonts", path.basename(f)));
console.log(`built ${out} (${env}, relay ${config.relayBase})`);
