// Devices that watch for launch requests (cli/docs/adr/0004-agents-call-squeak.md, cli/docs/api.md). All memory, no storage
// call (ADR 0003): a watching device registers, then holds one long-poll request; a Task for a Duck that is not live
// queues one launch request here. A restart forgets both, and the device registers again on its next poll (404).
const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const HARNESSES = ["claude-code", "codex"];
/** A device counts as watching while its last poll is this recent (a poll is held 50 s). */
const WATCH_MS = 2 * 60 * 1000;
/** A queued request nobody picked up, or a started one, blocks the next launch for the same Duck this long. */
const HOLD_MS = 10 * 60 * 1000;
const MAX_REMOTES = 200;

const str = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : "");

function createLaunches({ clock, newId, remoteOk }) {
  const devices = new Map(); // "<userId>/<deviceId>" -> {id, userId, name, harness, remotes:Set, lastPoll}
  const launches = new Map(); // id -> launch
  const tasks = new Set(); // "<pondId>/<task>": one launch per Task, ever
  const waiters = new Set();
  const wake = () => {
    for (const done of [...waiters]) done();
  };
  const key = (userId, id) => `${userId}/${id}`;

  /** Registers (or refreshes) a device; false when the id or body is not usable. */
  function register(user, id, body) {
    if (!DEVICE_ID.test(id)) return null;
    const harness = HARNESSES.includes(body.harness) ? body.harness : "claude-code";
    const remotes = new Set(
      (Array.isArray(body.remotes) ? body.remotes : [])
        .filter((r) => typeof r === "string" && remoteOk(r))
        .slice(0, MAX_REMOTES),
    );
    const device = {
      id,
      userId: user.userId,
      name: str(body.name, 60) || "a computer",
      harness,
      remotes,
      lastPoll: clock(),
    };
    devices.set(key(user.userId, id), device);
    wake();
    return { id, name: device.name, harness };
  }

  const unregister = (user, id) => void devices.delete(key(user.userId, id));

  /** The person's devices that are watching and have a clone of this repository, newest poll first. */
  function watching(userId, remote) {
    const t = clock();
    return [...devices.values()]
      .filter((d) => d.userId === userId && t - d.lastPoll < WATCH_MS && d.remotes.has(remote))
      .sort((a, b) => b.lastPoll - a.lastPoll);
  }

  /** Queues a launch unless this Task already has one or the same Duck/person is already being launched. */
  function enqueue(spec) {
    const t = clock();
    const taskKey = `${spec.pondId}/${spec.task}`;
    if (tasks.has(taskKey)) return null;
    for (const l of launches.values()) {
      if (l.holdKey === spec.holdKey && l.state !== "failed" && t - l.createdAt < HOLD_MS) return null;
    }
    tasks.add(taskKey);
    const launch = { id: `ln${newId()}`, state: "queued", createdAt: t, ...spec };
    launches.set(launch.id, launch);
    for (const [id, l] of launches) if (t - l.createdAt > 2 * HOLD_MS) launches.delete(id);
    wake();
    return launch;
  }

  const view = (l) => ({
    id: l.id,
    pond: { id: l.pondId, name: l.pondName, remote: l.remote },
    task: l.task,
    harness: l.harness,
    ...(l.duck ? { duck: { id: l.duck.id, name: l.duck.name } } : {}),
    ...(l.session ? { session: l.session } : {}),
  });

  const queuedFor = (userId, deviceId) => {
    const t = clock();
    return [...launches.values()].filter(
      (l) => l.userId === userId && l.deviceId === deviceId && l.state === "queued" && t - l.createdAt < HOLD_MS,
    );
  };

  /** A watching device's long-poll: answers at once with queued launches, else holds up to `waitMs`. Null: unknown device. */
  async function poll(user, id, waitMs, isClosed) {
    const k = key(user.userId, id);
    if (!devices.has(k)) return null;
    const deadline = Date.now() + waitMs;
    for (;;) {
      const d = devices.get(k);
      if (!d) return null;
      d.lastPoll = clock();
      const mine = queuedFor(user.userId, id);
      if (mine.length) return { launches: mine.map(view) };
      const left = deadline - Date.now();
      if (left <= 0 || isClosed()) return { launches: [] };
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, left);
        waiters.add(done);
      });
    }
  }

  /** The device says what happened. Returns the launch when this call changed it, null when unknown or already decided. */
  function finish(user, launchId, state) {
    const l = launches.get(launchId);
    if (!l || l.userId !== user.userId || l.state !== "queued") return null;
    l.state = state;
    l.decidedAt = clock();
    return l;
  }

  const deviceOf = (userId, id) => devices.get(key(userId, id));

  function close() {
    wake();
  }

  return { register, unregister, watching, enqueue, poll, finish, deviceOf, close };
}

module.exports = { createLaunches, HARNESSES, WATCH_MS };
