import { afterEach, describe, expect, it, vi } from "vitest";

const LEAK = "ENOENT /var/task/.env AI_GATEWAY_API_KEY=sk-test-do-not-echo";

vi.mock("../lib/sandbox-demo", () => ({
  runSandboxDemo: vi.fn(async () => {
    throw new Error(LEAK);
  }),
}));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function post(body: unknown): Request {
  return new Request("http://x/api/sandbox/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("viewer API routes never echo a raw error", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns a generic 500 with an opaque request id and logs the real error server-side", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("../app/api/sandbox/run/route.js");
    const res = await POST(post({ mode: "recorded" }));
    const text = await res.text();

    expect(res.status).toBe(500);
    const body = JSON.parse(text);
    expect(body).toEqual({ error: "internal error", requestId: expect.stringMatching(UUID) });
    expect(res.headers.get("x-request-id")).toBe(body.requestId);
    expect(text).not.toContain("ENOENT");
    expect(text).not.toContain("sk-test");
    expect(text).not.toContain(".env");

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[1]).toMatchObject({ requestId: body.requestId });
  });

  it("keeps the fixed 4xx messages for caller mistakes", async () => {
    const { runSandboxDemo } = await import("../lib/sandbox-demo.js");
    const { POST } = await import("../app/api/sandbox/run/route.js");

    const badModel = await POST(post({ mode: "recorded", model: "not/allowed" }));
    expect(badModel.status).toBe(400);
    expect(await badModel.json()).toEqual({ error: "Rejected model. Only Token Pass featured models are permitted." });

    const bad = await POST(post({ mode: "recorded", extra: true }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("Invalid sandbox run payload.");

    const saved = process.env.BURGEE_LIVE_SANDBOX;
    delete process.env.BURGEE_LIVE_SANDBOX;
    try {
      const off = await POST(post({ mode: "sandbox" }));
      expect(off.status).toBe(403);
      expect((await off.json()).reason).toBe("switched_off");
    } finally {
      if (saved !== undefined) process.env.BURGEE_LIVE_SANDBOX = saved;
    }

    expect(runSandboxDemo).not.toHaveBeenCalled();
  });

  it("returns fixed text for an unknown approval id", async () => {
    const { APPROVAL_NOT_FOUND, ApprovalNotFoundError, resolveTier2Approval } = await import("../lib/approval-store.js");
    const err = await resolveTier2Approval(
      { id: "00000000-0000-4000-8000-000000000000", outcome: "allow_once" },
      async () => {
        throw new Error(LEAK);
      },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApprovalNotFoundError);
    expect((err as Error).message).toBe(APPROVAL_NOT_FOUND);
    expect((err as Error).message).not.toContain("ENOENT");
  });
});
