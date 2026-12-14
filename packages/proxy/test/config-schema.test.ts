/* 1.0 item 31: burgee.json schema version 1 is frozen. The published JSON Schema matches the zod schema, "version" is 1
   or absent, unknown keys are refused with the closest known key, and the example settings file validates. */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configJsonSchema, CONFIG_SCHEMA_VERSION, DEPRECATED_KEYS, parseConfig } from "../src/config.js";

const root = (p: string) => new URL(`../../../${p}`, import.meta.url);

describe("burgee.json schema version 1", () => {
  it("burgee.schema.json is the generated schema (run node scripts/config-schema.mjs --write after a change)", () => {
    expect(readFileSync(root("burgee.schema.json"), "utf8")).toBe(JSON.stringify(configJsonSchema(), null, 2) + "\n");
    expect(() => execFileSync(process.execPath, [root("scripts/config-schema.mjs").pathname], { stdio: "pipe" })).not.toThrow();
  });
  it("takes version 1 or none, and refuses any other version", () => {
    expect(CONFIG_SCHEMA_VERSION).toBe(1);
    expect(parseConfig({ version: 1 }).version).toBe(1);
    expect(parseConfig({}).version).toBeUndefined();
    expect(() => parseConfig({ version: 2 })).toThrow(/reads settings version 1/);
    expect(() => parseConfig({ version: "1" })).toThrow(/reads settings version 1/);
  });
  it("refuses an unknown key and names the closest known one, at any depth", () => {
    expect(() => parseConfig({ budgte: { cap: 5 } })).toThrow('unknown key in burgee.json: "budgte" (did you mean "budget"?)');
    expect(() => parseConfig({ ledger: { path: "d.jsonl", chekpointEvery: 5 } })).toThrow('"ledger.chekpointEvery" (did you mean "ledger.checkpointEvery"?)');
    expect(() => parseConfig({ budget: { capp: 5 } })).toThrow('"budget.capp" (did you mean "budget.cap"?)');
    expect(() => parseConfig({ zzzzzzzz: true })).toThrow('unknown key in burgee.json: "zzzzzzzz"');
    expect(() => parseConfig({ zzzzzzzz: true })).not.toThrow(/did you mean/);
  });
  it("the example settings file parses and points at the schema; no key is deprecated in 1.0.0", () => {
    const ex = JSON.parse(readFileSync(root("burgee.example.json"), "utf8"));
    expect(ex.$schema).toBe("./burgee.schema.json");
    expect(() => parseConfig(ex)).not.toThrow();
    expect(DEPRECATED_KEYS).toEqual({});
  });
});
