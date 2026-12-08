import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { cliqHandlerBlocks, cliqHandlerScripts, runCliqRelay, setEnvValues } from "./setup.js";

function tempEnv(contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-env-"));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, contents);
  return file;
}

describe("setEnvValues", () => {
  it("updates keys in place, uncomments a switched-off one, appends the rest, keeps everything else", () => {
    const file = tempEnv("# comment\nSQUEAK_BOT_TOKEN=abc\n# SQUEAK_CLIQ_RELAY_ID=old\nOTHER=1\n");
    setEnvValues(file, { SQUEAK_CLIQ_RELAY_ID: "new", SQUEAK_CLIQ_RELAY_SECRET: "s" });

    expect(fs.readFileSync(file, "utf8")).toBe(
      "# comment\nSQUEAK_BOT_TOKEN=abc\nSQUEAK_CLIQ_RELAY_ID=new\nOTHER=1\nSQUEAK_CLIQ_RELAY_SECRET=s\n",
    );
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("runCliqRelay", () => {
  it("makes a relay once, keeps it on a rerun, and never prints the secret", () => {
    const file = tempEnv(
      "SQUEAK_REMOTE_DATABASE_URL=https://squeak-test-default-rtdb.asia-southeast1.firebasedatabase.app\n",
    );
    const first = runCliqRelay(
      file,
      { SQUEAK_REMOTE_DATABASE_URL: "https://squeak-test-default-rtdb.asia-southeast1.firebasedatabase.app" },
      [],
    );
    const env = Object.fromEntries(
      fs
        .readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("=") as [string, string]),
    );
    expect(env.SQUEAK_CLIQ_RELAY_ID).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(env.SQUEAK_CLIQ_RELAY_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(first.join("\n")).not.toContain(env.SQUEAK_CLIQ_RELAY_SECRET);

    const handlers = path.join(path.dirname(file), "cliq-handlers.txt");
    expect(fs.statSync(handlers).mode & 0o777).toBe(0o600);
    const scripts = fs.readFileSync(handlers, "utf8");
    expect(scripts).toContain(`zoho.encryption.hmacsha256("${env.SQUEAK_CLIQ_RELAY_SECRET}",box,"hex")`);
    expect(scripts).toContain(`/cliq/${env.SQUEAK_CLIQ_RELAY_ID}/inbox.json`);
    expect(scripts).not.toContain("firestore.googleapis.com");

    runCliqRelay(
      file,
      { SQUEAK_REMOTE_DATABASE_URL: "https://squeak-test-default-rtdb.asia-southeast1.firebasedatabase.app", ...env },
      [],
    );
    expect(fs.readFileSync(file, "utf8")).toContain(`SQUEAK_CLIQ_RELAY_SECRET=${env.SQUEAK_CLIQ_RELAY_SECRET}`);

    runCliqRelay(
      file,
      { SQUEAK_REMOTE_DATABASE_URL: "https://squeak-test-default-rtdb.asia-southeast1.firebasedatabase.app", ...env },
      ["--rotate"],
    );
    expect(fs.readFileSync(file, "utf8")).not.toContain(`SQUEAK_CLIQ_RELAY_SECRET=${env.SQUEAK_CLIQ_RELAY_SECRET}`);
  });

  it("needs the Realtime Database URL", () => {
    expect(() => runCliqRelay(tempEnv(""), {}, [])).toThrow(/SQUEAK_REMOTE_DATABASE_URL/);
  });
});

describe("cliqHandlerScripts", () => {
  it("writes the three handlers, each signing and posting its record", () => {
    const scripts = cliqHandlerScripts({
      projectId: "p",
      relayId: "r".repeat(43),
      secret: "s".repeat(64),
      databaseUrl: "https://squeak-test-default-rtdb.asia-southeast1.firebasedatabase.app",
    });
    expect(scripts.match(/zoho\.encryption\.hmacsha256/g)).toHaveLength(3);
    expect(scripts.match(/invokeurl/g)).toHaveLength(3);
    for (const kind of ['"kind","message"', '"kind","button"', '"kind","reply"']) {
      expect(scripts).toContain(kind);
    }
  });

  it("no longer writes handlers that post to Firestore: with no store at all it refuses", () => {
    expect(() => cliqHandlerScripts({ projectId: "p", relayId: "r".repeat(43), secret: "s".repeat(64) })).toThrow(
      /SQUEAK_REMOTE_DATABASE_URL/,
    );
  });
});

describe("cliqHandlerScripts on the Realtime Database", () => {
  it("posts plain JSON to the relay's inbox under the database, still signed", () => {
    const db = "https://squeak-test-default-rtdb.asia-southeast1.firebasedatabase.app";
    const relay = "r".repeat(43);
    const scripts = cliqHandlerScripts({ projectId: "p", relayId: relay, secret: "s".repeat(64), databaseUrl: db });
    expect(scripts.match(new RegExp(`url :"${db}/cliq/${relay}/inbox\\.json"`, "g"))).toHaveLength(3);
    expect(scripts).not.toContain("firestore.googleapis.com");
    expect(scripts).not.toContain("stringValue");
    expect(scripts.match(/zoho\.encryption\.hmacsha256/g)).toHaveLength(3);
    expect(scripts).toContain('payload = {"box":box,"sig":sig,"at":zoho.currenttime.toLong()};');
  });
});

describe("cliqHandlerScripts on Catalyst", () => {
  const relay = "r".repeat(43);
  const catalyst = {
    relayUrl: "https://squeak-1.development.catalystserverless.in/server/squeak_relay",
    cliqKey: "C".repeat(43),
  };

  it("PUTs the signed record to the relay's cliq kind with the key header", () => {
    const scripts = cliqHandlerScripts({ projectId: "", relayId: relay, secret: "s".repeat(64), catalyst });
    expect(scripts.split(`endpoint = "${catalyst.relayUrl}/doc?path=channels/${relay}/cliq/" + docid;`)).toHaveLength(
      4,
    );
    expect(scripts.match(/type :PUT/g)).toHaveLength(3);
    expect(scripts.split(`"x-squeak-cliq":"${catalyst.cliqKey}"`)).toHaveLength(4);
    expect(scripts.split(`payload = {"doc":{"box":box,"sig":sig,"at":zoho.currenttime.toLong()}};`)).toHaveLength(4);
    expect(scripts.split(`sig = zoho.encryption.hmacsha256("${"s".repeat(64)}",box,"hex");`)).toHaveLength(4);
    expect(scripts.match(/response\.get\("ok"\) == null/g)).toHaveLength(3);
    expect(scripts).not.toContain("firestore.googleapis.com");
    expect(scripts).not.toContain("inbox.json");
  });

  it("runs without a database URL and prints the new handlers on --rotate", () => {
    const file = tempEnv("");
    const lines = runCliqRelay(file, {}, ["--rotate"], {
      provider: "catalyst",
      relayUrl: catalyst.relayUrl,
      relayKey: "R".repeat(43),
    });
    const key = /SQUEAK_CLIQ_KEY=(\S+)/.exec(fs.readFileSync(file, "utf8"))![1]!;
    expect(lines.join("\n")).toContain(`CLIQ_KEY environment variable to ${key}`);
    const text = fs.readFileSync(path.join(path.dirname(file), "cliq-handlers.txt"), "utf8");
    expect(text).toContain(`"x-squeak-cliq":"${key}"`);
    expect(text).not.toContain("x-squeak-relay");
    expect(text).not.toContain("R".repeat(43));
    expect(() => runCliqRelay(tempEnv(""), {}, [], null)).toThrow(/SQUEAK_REMOTE_DATABASE_URL/);
  });
});

describe("the button function and Room cards", () => {
  it("carries the tapper's organisation and name, and passes any button key on (Room cards use rc:... keys)", () => {
    const { squeakbutton } = cliqHandlerBlocks({
      projectId: "p",
      relayId: "r",
      secret: "s",
      catalyst: { relayUrl: "https://relay.example", cliqKey: "k" },
    });
    expect(squeakbutton).toContain('record.put("orgid",user.get("organization_id"))');
    expect(squeakbutton).toContain('record.put("name",user.get("first_name"))');
    expect(squeakbutton).toContain('record.put("arg",key)');
  });

  it("opens the reply form on a question card's Reply button, and the form carries who sent it", () => {
    const { squeakbutton, squeakreply } = cliqHandlerBlocks({
      projectId: "p",
      relayId: "r",
      secret: "s",
      catalyst: { relayUrl: "https://relay.example", cliqKey: "k" },
    });
    expect(squeakbutton).toContain('if(key == "reply" || key.startsWith("rc:q:r:"))');
    expect(squeakreply).toContain('record.put("orgid",user.get("organization_id"))');
    expect(squeakreply).toContain('record.put("name",user.get("first_name"))');
    expect(squeakreply).toContain('record.put("msgid",message.get("id"))');
  });
});
