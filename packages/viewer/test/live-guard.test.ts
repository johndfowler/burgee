import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimLiveRun, liveCap, resetLiveCountsForTests } from "../lib/live-guard.js";

const day = new Date("2026-12-09T12:00:00Z");

describe("live spend guard", () => {
  beforeEach(() => resetLiveCountsForTests());

  it("is off unless the switch is exactly 'on'", () => {
    for (const value of [undefined, "", "true", "1", "ON", "yes"]) {
      const env = value === undefined ? {} : { BURGEE_LIVE_SANDBOX: value };
      expect(claimLiveRun("sandbox", env, day)).toMatchObject({ allowed: false, reason: "switched_off" });
    }
    expect(claimLiveRun("sandbox", { BURGEE_LIVE_SANDBOX: "on" }, day).allowed).toBe(true);
  });

  it("refuses past the daily cap and resets the next UTC day", () => {
    const env = { BURGEE_LIVE_SANDBOX: "on", BURGEE_LIVE_SANDBOX_DAILY_CAP: "2" };
    expect(claimLiveRun("sandbox", env, day).allowed).toBe(true);
    expect(claimLiveRun("sandbox", env, day).allowed).toBe(true);
    expect(claimLiveRun("sandbox", env, day)).toMatchObject({ allowed: false, reason: "daily_cap_reached", used: 2 });
    expect(claimLiveRun("sandbox", env, new Date("2026-12-10T00:00:01Z")).allowed).toBe(true);
  });

  it("counts sandbox and explain separately", () => {
    const env = { BURGEE_LIVE_SANDBOX: "on", BURGEE_LIVE_EXPLAIN: "on", BURGEE_LIVE_SANDBOX_DAILY_CAP: "1" };
    expect(claimLiveRun("sandbox", env, day).allowed).toBe(true);
    expect(claimLiveRun("sandbox", env, day).allowed).toBe(false);
    expect(claimLiveRun("explain", env, day).allowed).toBe(true);
  });

  it("uses safe default caps and fails closed on a bad cap", () => {
    expect(liveCap("sandbox", {})).toBe(5);
    expect(liveCap("explain", {})).toBe(50);
    for (const bad of ["-1", "abc", "2.5"]) {
      expect(liveCap("sandbox", { BURGEE_LIVE_SANDBOX_DAILY_CAP: bad })).toBe(0);
    }
    expect(
      claimLiveRun("sandbox", { BURGEE_LIVE_SANDBOX: "on", BURGEE_LIVE_SANDBOX_DAILY_CAP: "0" }, day),
    ).toMatchObject({ allowed: false, reason: "switched_off" });
  });
});

describe("/api/sandbox/run with the switch off", () => {
  const saved = process.env.BURGEE_LIVE_SANDBOX;
  beforeEach(() => {
    resetLiveCountsForTests();
    delete process.env.BURGEE_LIVE_SANDBOX;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.BURGEE_LIVE_SANDBOX;
    else process.env.BURGEE_LIVE_SANDBOX = saved;
  });

  it("refuses a live run with 403 before touching the Sandbox", async () => {
    const { POST } = await import("../app/api/sandbox/run/route.js");
    const res = await POST(
      new Request("http://localhost/api/sandbox/run", {
        method: "POST",
        body: JSON.stringify({ mode: "sandbox", prompt: "list files" }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ reason: "switched_off" });
  });
});
