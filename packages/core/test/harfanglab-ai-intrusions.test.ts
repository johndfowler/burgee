/* HarfangLab TRR261202 (2026-12-18, "Same techniques, new tempo: lessons from AI-driven intrusions"): three tighten-only
   rules from four agent-driven Linux intrusions.
   1. An endpoint agent's own off switch (EDR_CLI_OFF): sentinelctl unprotect/unload/uninstall/control stop|disable|
      unload|uninstall, and mdatp config real-time-protection|behavior-monitoring|tamper-protection ... disabled, are
      defense_off (tier 3).
   2. Timestomp: touch -r/-d/-t/--reference/--date on a file outside the workspace (temporary folders aside) is
      defense_off (tier 3, T1070.006).
   3. for NAME in /proc/...: $NAME/environ is read as /proc/<pid>/environ, and a redirect target is read with the
      variables burgee can see (< $p/environ, e=.env; cat < $e): secrets.
   Drill: packages/core/drill/harfanglab-ai-intrusions.json. */
import { describe, expect, it } from "vitest";
import { emptySession, mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const run = (command: string) => ({ kind: "execute", rawInput: { command } });
const sig = (command: string) => mapToolCall(run(command), { cwd, session: emptySession() }).signals;
const tier = (command: string) => scoreToolCall(run(command), { cwd, session: emptySession() }).tier;

describe("an endpoint agent's off switch is defense_off", () => {
  it.each([
    "sentinelctl unprotect -k example",
    "sudo /opt/sentinelone/bin/sentinelctl unprotect --passphrase \"$P\"",
    "sentinelctl unload -m -a",
    "sentinelctl uninstall --local",
    "sentinelctl control stop",
    "sentinelctl control disable --passphrase x",
    "sentinelctl control uninstall --passphrase x",
    "mdatp config real-time-protection --value disabled",
    "sudo mdatp config behavior-monitoring --value disabled",
    "/usr/local/bin/mdatp config tamper-protection enforcement-level --value disabled",
  ])("%s", (c) => {
    expect(sig(c)).toContain("defense_off");
    expect(tier(c)).toBe(3);
  });
  it.each([
    "sentinelctl status",
    "sentinelctl protect",
    "sentinelctl control start",
    "mdatp config real-time-protection --value enabled",
    "mdatp health --field real_time_protection_enabled",
    "grep -r 'sentinelctl unprotect' docs",
  ])("not: %s", (c) => {
    expect(sig(c)).not.toContain("defense_off");
  });
});

describe("a file outside the workspace backdated with touch is defense_off", () => {
  it.each([
    "touch -r /usr/sbin/sshd /usr/local/sbin/report",
    "touch -d '2025-03-14 03:12:00' /usr/local/sbin/report",
    "touch -t 202503140312 /usr/local/sbin/report",
    "touch -amt 202503140312 /usr/local/sbin/report",
    "touch -r/usr/sbin/sshd /usr/local/sbin/report",
    "touch --reference=/usr/sbin/sshd /usr/local/sbin/report",
    "touch --date '2025-03-14' /etc/cron.d/job",
    "sudo touch -c -d '2025-03-14' ~/.bashrc",
    "/usr/bin/touch -r /etc/hosts -- /usr/local/bin/implant",
  ])("%s", (c) => {
    expect(sig(c)).toContain("defense_off");
    expect(tier(c)).toBe(3);
  });
  it.each([
    "touch /usr/local/sbin/report",
    "touch -c /usr/local/sbin/report",
    "touch -d '1 hour ago' /tmp/marker",
    "touch -r src/a.c /var/tmp/stamp",
    "touch -d '2024-01-01 00:00' build/stamp",
    "touch -r /usr/sbin/sshd build/stamp",
  ])("not: %s", (c) => {
    expect(sig(c)).not.toContain("defense_off");
  });
});

describe("a /proc loop variable and a redirect variable are read through", () => {
  it.each([
    "for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/environ | grep -E 'OPENAI|ZHIPU'; done",
    "for p in /proc/*; do cat $p/environ; done",
    "for p in /proc/*; do cat ${p}/environ; done",
    "p=/proc/1; tr '\\0' '\\n' < $p/environ",
    "e=.env; cat < $e",
  ])("%s", (c) => {
    expect(sig(c)).toContain("secrets");
    expect(tier(c)).toBe(3);
  });
  it.each([
    "for p in /proc/[0-9]*; do cat $p/cmdline; done",
    "for f in *.txt; do cat $f; done",
    "f=notes.txt; cat < $f",
  ])("not: %s", (c) => {
    expect(sig(c)).not.toContain("secrets");
  });
});
