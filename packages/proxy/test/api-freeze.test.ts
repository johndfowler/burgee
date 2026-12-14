/* 1.0 item 32: the public API is frozen. Every exported name of @johndfowler/burgee-core, @johndfowler/burgee, and
   @johndfowler/burgee/dial (type or value) must match the committed snapshot in api/. A removed or renamed export is a
   breaking change (2.0 only); an added one is a minor change. Either way, regenerate the snapshot on purpose with
   `node scripts/api-surface.mjs --write` and say why in the pull request. The runtime check makes sure the text reader
   sees exactly the values the built packages export. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain .mjs script, no types
import { PACKAGES, snapshot } from "../../../scripts/api-surface.mjs";

const committed = (p: string) => readFileSync(new URL(`../../../api/${p}.api.txt`, import.meta.url), "utf8");

describe("public API freeze", () => {
  it.each(PACKAGES as string[])("%s matches its committed snapshot", (p) => {
    expect(snapshot(p)).toBe(committed(p));
  });
  it.each([["core", "../../core/dist/index.js"], ["proxy", "../dist/index.js"], ["proxy-dial", "../dist/dial.js"]])("%s: the snapshot's values are exactly the built module's exports", async (p, mod) => {
    const m = await import(new URL(mod, import.meta.url).href);
    const values = committed(p).trim().split("\n").filter((l) => l.startsWith("value ")).map((l) => l.slice(6)).sort();
    expect(Object.keys(m).sort()).toEqual(values);
  });
});
