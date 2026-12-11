import { describe, expect, it } from "vitest";
import { attackLabels } from "../lib/attack-labels.js";

describe("attackLabels (trace table ATT&CK column)", () => {
  it("names each technique the signals map to, in signal order, without repeats, skipping unknown signals", () => {
    expect(attackLabels(["remote_code", "network", "not_a_signal"])).toEqual([
      { id: "T1105", name: "Ingress Tool Transfer" },
      { id: "T1059", name: "Command and Scripting Interpreter" },
    ]);
    expect(attackLabels(["read_only"])).toEqual([]);
  });
});
