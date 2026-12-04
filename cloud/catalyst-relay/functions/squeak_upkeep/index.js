// squeak_upkeep: the Catalyst Cron function for keyless server upkeep (ADR 0012; docs/cloud-layer.md, "Scheduled upkeep").
// It wires the relay's own modules (store, people tables, blobs, Room) and calls runUpkeep (upkeep.js); no logic lives here.
// Staged for deploy by scripts/stage-upkeep.sh, which copies the relay's modules into ./relay; without that copy (tests, a
// checkout) it reads them from ../squeak_relay.
const fs = require("fs");
const path = require("path");

const relayDir = fs.existsSync(path.join(__dirname, "relay")) ? "./relay" : "../squeak_relay";

/** The same dependencies the relay builds (index.js); the jobs and their bounds are upkeep.js's. */
function buildDeps(app) {
  const wiring = require(`${relayDir}/index.js`);
  const { createFeed } = require(`${relayDir}/feed.js`);
  const { createBlobs } = require(`${relayDir}/blobs.js`);
  const { createRoomCloud } = require(`${relayDir}/room-cloud.js`);
  const store = wiring.storeFor(app);
  const blobs = createBlobs({ store, bucket: wiring.blobBucketFor(app) });
  const roomCloud = createRoomCloud({ store, feed: createFeed(store), blobs });
  // removalNotice false: the cron never publishes a live notice (like the live service).
  return { store, people: wiring.peopleFor(app, { removalNotice: false }), blobs, roomCloud };
}

/** Which schedule fired: the cron job's `job` parameter ("hourly" | "daily"); anything else runs everything. */
const jobOf = (cronDetails) => {
  try {
    const p = cronDetails && cronDetails.getCronParam ? cronDetails.getCronParam("job") : "";
    return p === "hourly" ? "hourly" : "daily";
  } catch {
    return "daily";
  }
};

module.exports = async (cronDetails, context) => {
  try {
    // UNMEASURED against a live project: an admin-scoped app from the cron's context (the relay's adminAppOf does this from a request).
    const { zcAuth } = require("@zcatalyst/auth");
    const app = zcAuth.init(context, { type: "auto", appName: "squeak-upkeep", scope: "admin" });
    const { runUpkeep } = require(`${relayDir}/upkeep.js`);
    const job = jobOf(cronDetails);
    const report = await runUpkeep({ ...buildDeps(app), job });
    console.log(`upkeep ${job}: ${JSON.stringify(report)}`);
    if (report.errors.length) context.closeWithFailure();
    else context.closeWithSuccess();
  } catch (e) {
    console.error(`upkeep failed: ${(e && e.message) || e}`);
    context.closeWithFailure();
  }
};
module.exports.jobOf = jobOf;
