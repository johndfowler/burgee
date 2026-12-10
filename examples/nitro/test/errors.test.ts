import { createApp, toWebHandler } from "h3";
import { afterEach, describe, expect, it, vi } from "vitest";

const LEAK = "ENOENT /var/task/.env token=sk-test-do-not-echo";

vi.mock("../server/utils/score", async (importOriginal) => {
  const real = await importOriginal<typeof import("../server/utils/score.js")>();
  return {
    ...real,
    evaluateNitroAction: (body: unknown) => {
      if ((body as { title?: string } | null)?.title === "boom") throw new Error(LEAK);
      return real.evaluateNitroAction(body);
    },
  };
});

const { default: handler } = await import("../server/routes/api/score.post.js");
const fetchApp = toWebHandler(createApp().use("/api/score", handler));

function call(body: unknown): Promise<Response> {
  return fetchApp(
    new Request("http://localhost/api/score", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("@johndfowler/burgee-example-nitro error bodies", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns a generic 500 with an opaque request id and never the raw error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call({ title: "boom" });
    const text = await res.text();
    expect(res.status).toBe(500);
    const body = JSON.parse(text);
    expect(body).toEqual({ error: "internal error", requestId: expect.any(String) });
    expect(res.headers.get("x-request-id")).toBe(body.requestId);
    expect(text).not.toContain("ENOENT");
    expect(text).not.toContain("sk-test");
    expect(log.mock.calls[0]?.[1]).toMatchObject({ requestId: body.requestId });
  });

  it("keeps the fixed 400 messages for caller mistakes", async () => {
    const missing = await call({});
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "Provide at least kind, command, rawInput, or title." });
  });

  it("still scores a valid action", async () => {
    const ok = await call({ kind: "execute", command: "npm test" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ example: true, tier: 1, decision: "allow" });
  });
});
