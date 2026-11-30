// Guards the voice gateway's naming: "add-on" means addons/, so nothing here may be called "addon".
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const dir = path.dirname(new URL(import.meta.url).pathname);

describe("src/voice naming", () => {
  it("has no file named addon-*", () => {
    expect(fs.readdirSync(dir).filter((f) => f.startsWith("addon-"))).toEqual([]);
  });

  it("exports nothing named *ADDON or Addon*", () => {
    const bad: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ts") && n !== "naming.test.ts")) {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      for (const m of text.matchAll(/export (?:async )?(?:const|function|class|type|interface) (\w+)/g)) {
        if (/ADDON$|^Addon[A-Z]/.test(m[1]!)) bad.push(`${f}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
