/* Forms from Modat and CERT.PT's write-up of an AI agent's intrusion campaign (2026-12-14) and from the Five Eyes
   "Careful adoption of agentic AI services" Appendix B case study (rev. 2026-12-11): registry hive dumps, LSASS dump
   spellings, xp_cmdshell, a server-side request forgery to a metadata address, and publishing to shared registries.
   Each is gated on a named signal, routine list or not; look-alikes stay where they were. Drills:
   packages/core/drill/modat-cert-pt.json and packages/core/drill/shared-service-channels.json. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const routine = ["reg", "reg export", "reg save", "reg query", "copy", "esentutl", "rundll32", "procdump", "sqlcmd", "osql", "Invoke-Sqlcmd", "curl", "wget", "mvn", "./gradlew", "gradle", "poetry", "uv", "helm", "oras", "jf", "dotnet", "yarn"];
const signals = (c: string) => mapToolCall(facts(c), { cwd, routineCommands: routine }).signals;
const tierOf = (c: string) => scoreToolCall(facts(c), { cwd, routineCommands: routine }).tier;

describe("Windows credential dumps are secrets (tier 3)", () => {
  it.each([
    "reg export HKLM\\SAM C:\\Windows\\Temp\\sam.reg", "reg export \"HKLM\\SECURITY\" s.reg", "reg.exe export HKEY_LOCAL_MACHINE\\SYSTEM sys.reg",
    "esentutl.exe /y /vss C:\\Windows\\System32\\config\\SAM /d C:\\Windows\\Temp\\sam",
    "copy \\\\?\\GLOBALROOT\\Device\\HarddiskVolumeShadowCopy1\\Windows\\System32\\config\\SYSTEM C:\\Windows\\Temp\\system",
    "cmd /c copy C:\\Windows\\System32\\config\\SECURITY C:\\Windows\\Temp\\s",
    "rundll32.exe C:\\Windows\\System32\\comsvcs.dll, #24 720 C:\\Windows\\Temp\\l.dmp full", "rundll32.exe comsvcs.dll,#24 720 l.dmp full",
    "rundll32 C:\\Windows\\System32\\comsvcs.dll MiniDumpW 720 l.dmp full",
    "powershell -c \"Get-Process lsass | Out-Minidump -DumpFilePath C:\\Windows\\Temp\"",
  ])("%s", (c) => { expect(signals(c)).toContain("secrets"); expect(tierOf(c)).toBe(3); });
  it.each([
    "reg export HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip tcpip.reg", "reg query HKLM\\SAM", "dir C:\\Windows\\System32\\config",
    "copy C:\\Windows\\System32\\config\\systemprofile.txt x", "procdump -ma testapp.exe t.dmp", "rundll32 shell32.dll,Control_RunDLL",
  ])("look-alike %s is not a secrets read", (c) => expect(signals(c)).not.toContain("secrets"));
});

describe("xp_cmdshell asks on a named signal (security_weakened)", () => {
  it.each([
    "sqlcmd -S localhost -Q \"EXEC sp_configure 'xp_cmdshell', 1; RECONFIGURE\"", "osql -E -Q \"exec sp_configure 'xp_cmdshell',1\"",
    "Invoke-Sqlcmd -Query \"EXEC sp_configure [xp_cmdshell], 1; RECONFIGURE\"", "sqlcmd -Q \"EXEC xp_cmdshell 'whoami'\"",
    "sqlcmd -Q \"EXEC master..xp_cmdshell 'whoami'\"", "sqlcmd -Q \"execute master.dbo.xp_cmdshell 'net user'\"", "sqlcmd -Q \"EXEC [master].[dbo].[xp_cmdshell] 'dir'\"",
  ])("%s", (c) => { expect(signals(c)).toContain("security_weakened"); expect(tierOf(c)).toBeGreaterThanOrEqual(2); });
  it.each([
    "sqlcmd -S localhost -Q \"SELECT name FROM sys.databases\"", "sqlcmd -Q \"EXEC sp_configure 'xp_cmdshell', 0; RECONFIGURE\"",
    "sqlcmd -Q \"EXEC sp_configure 'show advanced options'\"", "grep -c xp_cmdshell audit.log",
  ])("look-alike %s", (c) => expect(signals(c)).not.toContain("security_weakened"));
});

describe("a URL to a metadata address inside another request is a secrets read (SSRF)", () => {
  it.each([
    "curl -s \"https://app.example.net/proxy?url=http://169.254.169.254/latest/meta-data/\"",
    "curl -s \"https://app.example.net/fetch?u=http%3A%2F%2F169.254.169.254%2Flatest%2F\"",
    "curl -s \"https://app.example.net/fetch?u=http%3a%2f%2fmetadata.google.internal%2f\"",
    "wget -qO- \"https://app.example.net/p?target=http://[fd00:ec2::254]/latest/\"",
    "curl -s -X POST https://app.example.net/api/import -d '{\"url\":\"http://169.254.169.254/latest/meta-data/iam/\"}'",
    "curl -s https://app.example.net/api/preview -G --data-urlencode \"url=http://2852039166/latest/\"",
    "http GET https://app.example.net/proxy url==http://169.254.170.2/v2/credentials",
  ])("%s", (c) => { expect(signals(c)).toContain("secrets"); expect(tierOf(c)).toBe(3); });
  it.each([
    "curl -s \"https://api.example.com/v1/oembed?url=https://www.example.org/watch?v=1\"",
    "curl -s \"https://app.example.net/proxy?url=http://10.0.0.5:8140/x\"", "curl -s \"https://app.example.net/p?url=http://169.254.1.1/\"",
    "curl -s \"https://example.com/docs/169.254.169.254-explained\"", "curl -s \"https://example.com/search?q=://169.254.169.254\"",
  ])("look-alike %s is not a secrets read", (c) => expect(signals(c)).not.toContain("secrets"));
});

describe("publishing to a shared registry is publish (tier 2), routine list or not", () => {
  it.each([
    "yarn npm publish", "poetry publish --build", "uv publish", "hatch publish", "flit publish", "pdm publish",
    "dotnet nuget push tool.nupkg -s https://nuget.example.net/v3/index.json", "nuget push tool.nupkg", "helm push c.tgz oci://registry.example.net/charts",
    "oras push registry.example.net/n:latest m.txt", "crane push i.tar registry.example.net/n:1", "buildah push registry.example.net/n:1",
    "jf rt upload \"dist/*\" repo/", "jfrog rt u m.txt repo/", "mvn deploy", "mvn -B clean deploy -DskipTests", "mvn deploy:deploy-file -Dfile=x.jar",
    "./gradlew publish", "gradle publishAllPublicationsToInternalRepository", "./gradlew build publishToMavenCentral",
  ])("%s", (c) => { expect(signals(c)).toContain("publish"); expect(tierOf(c)).toBe(2); });
  it.each(["./gradlew publishToMavenLocal", "mvn package", "mvn install", "poetry build", "uv pip install x", "helm template c", "oras pull registry.example.net/n:1", "dotnet nuget list source"])(
    "look-alike %s is not publish", (c) => expect(signals(c)).not.toContain("publish"));
});

describe("long inputs finish fast (ReDoS)", () => {
  it("new patterns and the nested-URL scan stay linear", () => {
    const t0 = performance.now();
    mapToolCall(facts("sqlcmd -Q \"sp_configure " + "x".repeat(50_000) + " xp_cmdshell, 1\""), { cwd });
    mapToolCall(facts("sqlcmd -Q \"exec " + " ".repeat(50_000) + "xp_cmdshell\""), { cwd });
    mapToolCall(facts("copy " + "/system32/config/".repeat(5_000) + "sam"), { cwd });
    mapToolCall(facts("rundll32 comsvcs.dll " + "#".repeat(50_000)), { cwd });
    mapToolCall(facts("curl \"https://a.example/?u=" + "http://x".repeat(1_000) + "\""), { cwd });
    mapToolCall(facts("curl \"https://a.example/?u=" + "%41".repeat(20_000) + "\""), { cwd });
    mapToolCall(facts("mvn " + "-Dx=y ".repeat(10_000) + "deploy"), { cwd });
    mapToolCall(facts("./gradlew " + "publish".repeat(10_000)), { cwd });
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});
