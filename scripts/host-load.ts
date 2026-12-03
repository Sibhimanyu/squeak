// Profile the session host under the Mac's poll mix, on a fixture shaped like the owner's store. Never touches the live
// host, ports or home: everything is in a temp dir.
//   npx tsx scripts/host-load.ts [--seconds 60] [--speed 4] [--macs 1] [--mix push|poll] [--profile] [--small] [--keep dir]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { driveMacs, formatReport, startHost } from "../src/native/host-load-driver.test-fixture.js";
import { buildLoadFixture, LIVE_SIZE, TEST_SIZE } from "../src/native/host-load.test-fixture.js";

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
};
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

const dir = flag("keep") ? arg("keep", "") : fs.mkdtempSync(path.join(os.tmpdir(), "host-load-"));
const marker = path.join(dir, "fixture.json");
const t0 = Date.now();
let fixture;
if (fs.existsSync(marker)) fixture = JSON.parse(fs.readFileSync(marker, "utf8"));
else {
  fixture = buildLoadFixture(dir, flag("small") ? TEST_SIZE : LIVE_SIZE);
  fs.writeFileSync(marker, JSON.stringify(fixture));
}
console.log(`fixture ready in ${Date.now() - t0} ms at ${dir}`);
const profileDir = flag("profile") ? path.join(dir, "prof") : undefined;
const host = await startHost({ fixture, ...(profileDir ? { profileDir } : {}) });
try {
  const report = await driveMacs(host, fixture, {
    macs: Number(arg("macs", "1")),
    seconds: Number(arg("seconds", "60")),
    speed: Number(arg("speed", "4")),
    extraBurstAtStart: !flag("no-burst"),
    mix: arg("mix", "push") === "poll" ? "poll" : "push",
  });
  console.log(formatReport(report));
} finally {
  await host.stop();
}
if (profileDir) console.log(`cpu profiles in ${profileDir}`);
