import { afterEach, describe, expect, it, vi } from "vitest";

const LEAK = "ENOENT /var/task/.env token=sk-test-do-not-echo";

vi.mock("../src/lib/score.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/score.js")>();
  return {
    ...real,
    evaluateSvelteKitAction: (body: unknown) => {
      if ((body as { title?: string } | null)?.title === "boom") throw new Error(LEAK);
      return real.evaluateSvelteKitAction(body);
    },
  };
});

const { POST } = await import("../src/routes/api/score/+server.js");

function call(body: unknown) {
  return POST({
    request: new Request("http://localhost/api/score", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as any);
}

describe("@johndfowler/burgee-example-sveltekit error bodies", () => {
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
    expect(await missing.json()).toEqual({ error: "Provide kind, command, rawInput, or title." });

    const notObject = await call([1, 2]);
    expect(notObject.status).toBe(400);
    expect(await notObject.json()).toEqual({ error: "Request body must be a JSON object." });
  });
});
