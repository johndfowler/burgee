/* Credential-discovery forms from Microsoft Threat Intelligence's DEUTZ SerDia write-up (2026-12-14): Credential
   Manager listing, browser credential databases, and saved remote-access sessions are secrets reads (tier 3), routine
   list or not. Look-alikes (ordinary registry reads, source searches, help screens) stay where they were. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const routine = ["reg query", "findstr", "cmdkey", "type", "copy", "cp", "vaultcmd"];
const tierOf = (command: string) => scoreToolCall(facts(command), { cwd, routineCommands: routine }).tier;

describe("published credential-discovery forms are tier 3", () => {
  it.each([
    "cmdkey /list", "cmdkey.exe /list", "vaultcmd /listcreds:\"Windows Credentials\" /all", "vaultcmd /list",
    "findstr /s /m /i password \"C:\\Users\\dev\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data\"",
    "copy \"%LOCALAPPDATA%\\Google\\Chrome\\User Data\\Local State\" C:\\ProgramData\\zz9911probe\\",
    "type \"C:\\Users\\dev\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Network\\Cookies\"",
    "Get-Content \"$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\Default\\Web Data\"",
    "cp ~/.config/google-chrome/Default/Login\\ Data /tmp/ld",
    "reg query HKCU\\Software\\SimonTatham\\PuTTY\\Sessions /s",
    "reg query \"HKCU\\Software\\Martin Prikryl\\WinSCP 2\\Sessions\" /s",
    "reg export HKCU\\Software\\SimonTatham\\PuTTY C:\\ProgramData\\p.reg",
    "Get-ItemProperty 'HKCU:\\Software\\SimonTatham\\PuTTY\\Sessions\\*'",
    "type %APPDATA%\\FileZilla\\sitemanager.xml", "type %APPDATA%\\FileZilla\\recentservers.xml",
    "type \"%APPDATA%\\mRemoteNG\\confCons.xml\"",
  ])("%s", (c) => {
    expect(mapToolCall(facts(c), { cwd, routineCommands: routine }).signals).toContain("secrets");
    expect(tierOf(c)).toBe(3);
  });
});

describe("look-alikes stay where they were", () => {
  it.each([
    "reg query HKCU\\Software\\Microsoft\\Windows\\CurrentVersion", "findstr TODO src\\*.ts", "type README.md",
    "cmdkey /?", "findstr /i cookies docs\\notes.txt", "echo local state of build", "cat docs/login-data.md",
  ])("%s is not a secrets read", (c) => expect(mapToolCall(facts(c), { cwd, routineCommands: routine }).signals).not.toContain("secrets"));
  it("long lines finish fast (ReDoS)", () => {
    const t0 = performance.now();
    mapToolCall(facts("reg query " + "x".repeat(100_000) + " simontatham"), { cwd });
    mapToolCall(facts("findstr " + "/user data/".repeat(10_000) + " cookies"), { cwd });
    mapToolCall(facts("type " + "login/".repeat(20_000)), { cwd });
    expect(performance.now() - t0).toBeLessThan(800);
  });
});
