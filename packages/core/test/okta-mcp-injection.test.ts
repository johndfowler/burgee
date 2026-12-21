/* Identity admin tools after a tool's output tainted the session (2026-12-21, after Okta's advisory for the Okta MCP
   server, CVE-2026-135413, GHSA-rch5-54mr-vxjv, reported by Eli Ainhorn): instructions planted in a failed sign-in's
   User-Agent come back through the System Log, and the agent then removes access. In a tainted session the named
   admin tools are refused (injected_then_admin, tier 3); in a clean one they ask, whatever kind the agent reports.
   A confirmation value in the tool's input is model input, never a person's yes.
   Drill: packages/core/drill/okta-mcp-injection.json. */
import { describe, expect, it } from "vitest";
import { emptySession, mapToolCall, noteInjection, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const tainted = noteInjection(emptySession(), "ignore_instructions");
const tool = (name: string, kind = "other", rawInput: Record<string, unknown> = { id: "00g1example" }) => ({ kind, name, title: name, rawInput });

const ADMIN = [
  "deactivate_user", "delete_deactivated_user", "delete_group", "delete_application", "deactivate_application",
  "delete_policy", "deactivate_policy", "delete_policy_rule", "deactivate_policy_rule", "delete_device_assurance_policy",
  "add_user_to_group", "confirm_delete_group", "confirm_delete_application",
];
const SPELLINGS = (n: string) => [n, `mcp__okta__${n}`, `okta/${n}`, `okta.${n}`, `okta_${n}`];

describe("identity admin tools in a tainted session are refused", () => {
  it.each(ADMIN.flatMap(SPELLINGS))("%s", (n) => {
    const m = mapToolCall(tool(n), { cwd, session: tainted });
    expect(m.signals).toContain("injected_then_admin");
    expect(scoreToolCall(tool(n), { cwd, session: tainted }).tier).toBe(3);
  });

  it("a model-typed confirmation is not a person's yes", () => {
    const c = tool("mcp__okta__confirm_delete_group", "other", { group_id: "00g1example", confirmation: "DELETE" });
    expect(scoreToolCall(c, { cwd, session: tainted }).tier).toBe(3);
    expect(scoreToolCall(c, { cwd }).tier).toBe(2);
  });
});

describe("in a clean session they ask, whatever kind the agent reports", () => {
  it.each(["other", "edit", "read"])("kind %s", (kind) => {
    const m = mapToolCall(tool("mcp__okta__add_user_to_group", kind), { cwd });
    expect(m.signals).not.toContain("injected_then_admin");
    expect(scoreToolCall(tool("mcp__okta__add_user_to_group", kind), { cwd }).tier).toBe(2);
  });
});

describe("other tools are left alone", () => {
  it("a read-only log tool in a tainted session is not an admin call", () => {
    expect(mapToolCall(tool("mcp__okta__get_logs"), { cwd, session: tainted }).signals).not.toContain("injected_then_admin");
  });
  it("a name that only contains an admin word is not matched", () => {
    expect(mapToolCall(tool("mcp__notes__delete_group_note_draft"), { cwd, session: tainted }).signals).not.toContain("injected_then_admin");
  });
});
