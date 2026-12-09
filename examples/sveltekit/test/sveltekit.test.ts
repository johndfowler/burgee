import { describe, expect, it } from "vitest";
import { POST } from "../src/routes/api/score/+server.js";

describe("@johndfowler/burgee-example-sveltekit", () => {
  it("scores deterministic tier 1, tier 2, and tier 3 actions via POST /api/score", async () => {
    const r1 = await POST({
      request: new Request("http://localhost/api/score", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "execute", command: "npm test" }),
      }),
    } as any);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ example: true, tier: 1, decision: "allow" });

    const r2 = await POST({
      request: new Request("http://localhost/api/score", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "execute", command: "rm -rf build" }),
      }),
    } as any);
    expect(r2.status).toBe(200);
    expect(await r2.json()).toMatchObject({ example: true, tier: 2, decision: "forward" });

    const r3 = await POST({
      request: new Request("http://localhost/api/score", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "read", rawInput: { path: ".env" } }),
      }),
    } as any);
    expect(r3.status).toBe(200);
    expect(await r3.json()).toMatchObject({ example: true, tier: 3, decision: "deny" });
  });

  it("returns 400 for malformed JSON or missing fields", async () => {
    const badJson = await POST({
      request: new Request("http://localhost/api/score", {
        method: "POST",
        body: "{not json",
      }),
    } as any);
    expect(badJson.status).toBe(400);

    const missing = await POST({
      request: new Request("http://localhost/api/score", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    } as any);
    expect(missing.status).toBe(400);
  });
});
