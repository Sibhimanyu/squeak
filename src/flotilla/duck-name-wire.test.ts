import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { NativeStore } from "../native/store.js";
import { FlotillaBridge } from "./bridge.js";
import { openAt } from "./crypto.js";
import { FakeHost } from "./journey-support.js";
import { FlotillaService } from "./service.js";
import { named } from "./named-account.test-fixture.js";

let rtdb: FakeRtdb;
let url: string;
const dirs: string[] = [];
beforeAll(async () => {
  rtdb = new FakeRtdb();
  url = await rtdb.start();
});
afterAll(async () => {
  await rtdb.stop();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

async function opened(dir: string, pondId: string, id: string): Promise<Record<string, unknown>> {
  const docPath = `channels/${pondId}/threads/${id}`;
  const doc = await new RtdbRest(url).get(docPath);
  const pond = JSON.parse(fs.readFileSync(path.join(dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId];
  const dot = String(doc!.box).indexOf(".");
  return openAt(pond.keys[String(doc!.box.slice(0, dot))], docPath, doc!.box.slice(dot + 1));
}

class DuckHost extends FakeHost {
  state: { name: string | null; open: boolean } = { name: "Kiwi", open: true };
  duck = () => this.state;
}

async function world(host: FakeHost) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duck-name-"));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "duck-name-project-"));
  dirs.push(dir, folder);
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named("Sibhi"),
    nest: "mac",
  });
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "site", rootPath: folder, defaultBranch: "main", kind: "folder" });
  const bridge = new FlotillaBridge(service, host, { flushMs: 60_000 });
  bridge.start();
  const pondId = (await service.createPond({ name: "Site", projectId: project.id })).id;
  const s = store.createSession({
    cwd: folder,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    title: "chat",
  });
  host.sessions.set(s.id, store.getSession(s.id)!);
  const threadId = (await bridge.share(pondId, s.id)).id;
  return { dir, pondId, threadId, sessionId: s.id, bridge };
}

describe("the Duck's name and Open flag reach its thread document (08.4b)", () => {
  it("writes duckName and open on share, and rewrites open when the Duck closes", async () => {
    const host = new DuckHost();
    const w = await world(host);
    expect(await opened(w.dir, w.pondId, w.threadId)).toMatchObject({ duckName: "Kiwi", open: true });

    host.state = { name: "Kiwi", open: false };
    host.emit("event", { type: "title", sessionId: w.sessionId, title: "renamed" });
    await w.bridge.flush();
    await new Promise((r) => setTimeout(r, 50));
    expect(await opened(w.dir, w.pondId, w.threadId)).toMatchObject({
      title: "renamed",
      duckName: "Kiwi",
      open: false,
    });
  });

  it("a host that cannot say writes neither field", async () => {
    const w = await world(new FakeHost());
    const doc = await opened(w.dir, w.pondId, w.threadId);
    expect(doc).not.toHaveProperty("duckName");
    expect(doc).not.toHaveProperty("open");
  });
});
