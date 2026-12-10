// Points the whole CLI at one Catalyst target: cli/cloud/target.json (read by deploy.sh), the CLI's default base URL
// (cli/src/context.ts) and the web app's configs (cli/web/config/*.json). Run after the owner names the new project:
//   node cli/cloud/set-target.mjs <projectId> <publicUrl> [projectName]
// e.g. publicUrl = https://<project>-<org>.development.catalystserverless.in/server/squeak_cli
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [projectId, publicUrl, projectName] = process.argv.slice(2);
if (!projectId || !/^https:\/\/\S+\/server\/squeak_cli$/.test(publicUrl ?? "")) {
  console.error("usage: set-target.mjs <projectId> <https://.../server/squeak_cli> [projectName]");
  process.exit(1);
}
const targetPath = path.join(here, "target.json");
const target = JSON.parse(readFileSync(targetPath, "utf8"));
const old = target.publicUrl;
Object.assign(target, { projectId, publicUrl, ...(projectName ? { projectName } : {}) });
writeFileSync(targetPath, JSON.stringify(target, null, 2) + "\n");
const ctx = path.join(here, "../src/context.ts");
writeFileSync(ctx, readFileSync(ctx, "utf8").replaceAll(old, publicUrl));
for (const env of ["development", "production"]) {
  const p = path.join(here, "../web/config", `${env}.json`);
  const c = JSON.parse(readFileSync(p, "utf8"));
  Object.assign(c, { relayBase: publicUrl, signInBase: publicUrl });
  writeFileSync(p, JSON.stringify(c, null, 2) + "\n");
}
console.log(`target: project ${projectId}, ${publicUrl}`);
