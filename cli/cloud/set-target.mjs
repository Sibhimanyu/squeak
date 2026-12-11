// Points the whole CLI at one Catalyst target: cli/cloud/target.json (read by deploy.sh), the CLI's default base URL
// (cli/src/context.ts) and the web app's configs (cli/web/config/*.json). Two origins: the API server on AppSail (what the CLI and
// the web app call) and the login function (hosted login: /approve and /account/handoff). Run after a deploy, with the URLs it printed:
//   node cli/cloud/set-target.mjs <projectId> <loginFunctionUrl> <apiUrl> [projectName]
// e.g. loginFunctionUrl = https://<project>-<zaid>.development.catalystserverless.in/server/squeak_cli
//      apiUrl           = https://<service>-<zaid>.development.catalystappsail.in
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [projectId, publicUrl, apiUrl, projectName] = process.argv.slice(2);
if (
  !projectId ||
  !/^https:\/\/\S+\/server\/squeak_cli$/.test(publicUrl ?? "") ||
  !/^https:\/\/[^/\s]+$/.test(apiUrl ?? "")
) {
  console.error("usage: set-target.mjs <projectId> <https://.../server/squeak_cli> <https://api-origin> [projectName]");
  process.exit(1);
}
const targetPath = path.join(here, "target.json");
const target = JSON.parse(readFileSync(targetPath, "utf8"));
const old = target.apiUrl ?? target.publicUrl;
Object.assign(target, { projectId, publicUrl, apiUrl, ...(projectName ? { projectName } : {}) });
writeFileSync(targetPath, JSON.stringify(target, null, 2) + "\n");
const ctx = path.join(here, "../src/context.ts");
writeFileSync(ctx, readFileSync(ctx, "utf8").replaceAll(old, apiUrl));
for (const env of ["development", "production"]) {
  const p = path.join(here, "../web/config", `${env}.json`);
  const c = JSON.parse(readFileSync(p, "utf8"));
  Object.assign(c, { relayBase: apiUrl, signInBase: publicUrl });
  writeFileSync(p, JSON.stringify(c, null, 2) + "\n");
}
console.log(`target: project ${projectId}, API ${apiUrl}, login ${publicUrl}`);
