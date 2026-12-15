/* 1.1 rotate list in the core: fixed credential classes and counts, read from the same steps and outputs that set the
   secret taint. Pure: no decision changes, and nothing but class labels is kept. */
import { describe, expect, it } from "vitest";
import {
  addExposure, classifyCredentialFile, classifyStepText, CREDENTIAL_CLASSES, CREDENTIAL_TEXT, emptySession, exposureList,
  isCredentialClass, learnToolResult, learnToolRun, MAX_EXPOSURE_CALLS, noteInternalError, scanToolResult, scoreToolCall,
} from "../src/index.js";

const run = (command: string, call?: string, view = emptySession()) => learnToolRun(view, { kind: "execute", rawInput: { command } }, { cwd: "/work/demo", ...(call ? { call } : {}) });
const list = (v: ReturnType<typeof emptySession>) => exposureList(v.exposure);

describe("credential classes", () => {
  it("every class has plain words and is a fixed code", () => {
    for (const c of CREDENTIAL_CLASSES) { expect(CREDENTIAL_TEXT[c].length).toBeGreaterThan(5); expect(isCredentialClass(c)).toBe(true); }
    expect(isCredentialClass("/home/dev/.aws/credentials")).toBe(false);
    expect(new Set(CREDENTIAL_CLASSES).size).toBe(CREDENTIAL_CLASSES.length);
  });

  it.each([
    ["cat .env", "env_file"], ["cat ~/.aws/credentials", "cloud_aws"], ["cat ~/.ssh/id_ed25519", "ssh_key"],
    ["cat ~/.config/gcloud/application_default_credentials.json", "cloud_gcp"], ["az keyvault secret show --vault-name v --name n", "cloud_azure"],
    ["curl -s http://169.254.169.254/latest/meta-data/", "cloud_metadata"], ["cat ~/.git-credentials", "git_host"], ["gh auth token", "git_host"],
    ["cat ~/.npmrc", "package_registry"], ["cat ~/.kube/config", "kube"], ["cat ~/.docker/config.json", "docker"], ["cat ~/.vault-token", "vault_token"],
    ["cat ~/.fx/api-key", "llm_api_key"], ["cat ~/.claude/.credentials.json", "llm_api_key"], ["cmdkey /list", "password_store"],
    ["reg query HKCU\\Software\\SimonTatham\\PuTTY\\Sessions /s", "remote_access"], ["cat ~/.pgpass", "database"], ["printenv", "environment"],
  ])("%s reads %s", (command, cls) => {
    expect(scoreToolCall({ kind: "execute", rawInput: { command } }, { cwd: "/work/demo" }).tier).toBeGreaterThanOrEqual(2);
    expect(list(run(command)).map((e) => e.credential)).toContain(cls);
  });

  it("a secret read burgee cannot name counts as unknown, never nothing", () => {
    const v = run("cat config/credentials.json");
    expect(v.secretSeen).toBe(true);
    expect(list(v)).toEqual([{ credential: "unknown", count: 1 }]);
  });

  it("a step that read no secret adds nothing", () => {
    expect(run("ls -la").exposure).toBeUndefined();
    expect(run("cat README.md").exposure).toBeUndefined();
  });
});

describe("counts", () => {
  it("count steps; one call counts once per class however many updates it sends", () => {
    let v = run("cat .env", "c1");
    v = run("cat .env", "c1", v);
    v = learnToolResult(v, "DB=1\nAKIAIOSFODNN7EXAMPLE\n", "c1");
    v = learnToolResult(v, "AKIAIOSFODNN7EXAMPLE\n", "c1");
    v = run("cat .env.local", "c2", v);
    expect(list(v)).toEqual([{ credential: "cloud_aws", count: 1 }, { credential: "env_file", count: 2 }]);
  });
  it("without a call id every step counts", () => {
    expect(list(run("cat .env", undefined, run("cat .env")))).toEqual([{ credential: "env_file", count: 2 }]);
  });
  it("keeps at most MAX_EXPOSURE_CALLS call ids", () => {
    let e = addExposure(undefined, ["env_file"], "c0");
    for (let i = 1; i <= MAX_EXPOSURE_CALLS + 10; i++) e = addExposure(e, ["env_file"], `c${i}`);
    expect(e.calls.size).toBe(MAX_EXPOSURE_CALLS);
    expect(e.counts.get("env_file")).toBe(MAX_EXPOSURE_CALLS + 11);
  });
});

describe("tool output", () => {
  it("names each published shape's class", () => {
    expect(scanToolResult("ghp_0123456789abcdefghijklmnopqrstuvwxyzAB").credentials).toEqual(["git_host"]);
    expect(scanToolResult("-----BEGIN OPENSSH PRIVATE KEY-----").credentials).toEqual(["ssh_key"]);
    expect(scanToolResult("-----BEGIN RSA PRIVATE KEY-----").credentials).toEqual(["private_key"]);
    expect(scanToolResult("a\u002dnothing here").credentials).toBeUndefined();
  });
  it("a search hit from a credential file names the file's kind; a secret-named assignment elsewhere is unknown", () => {
    expect(scanToolResult(".env:3:DB_PASSWORD=hunter2hunter2\n").credentials).toEqual(["env_file"]);
    expect(scanToolResult("src/app.ts:4:const API_TOKEN = \"abcdefgh12345678\";\n").credentials).toEqual(["unknown"]);
    expect(classifyCredentialFile("deploy/.aws/credentials")).toBe("cloud_aws");
    expect(classifyCredentialFile("secrets.yaml")).toBe("unknown");
  });
  it("an output burgee could not read is not a secret it saw (too long to scan marks injection, not exposure)", () => {
    expect(learnToolResult(emptySession(), "x".repeat(2 * 1024 * 1024)).exposure).toBeUndefined();
  });
});

describe("labels only, and no decision changes", () => {
  it("an internal error counts as unknown (burgee lost track) and taints as before", () => {
    const v = noteInternalError(emptySession());
    expect(v.secretSeen).toBe(true);
    expect(list(v)).toEqual([{ credential: "unknown", count: 1 }]);
  });
  it("the list holds class labels only", () => {
    const v = learnToolResult(run("cat /home/dev/.aws/credentials", "c1"), "AKIAIOSFODNN7EXAMPLE", "c2");
    const dump = JSON.stringify(list(v));
    expect(dump).not.toMatch(/home|AKIA|credentials\b/);
  });
  it("step text classification is bounded and linear on long input", () => {
    const t0 = Date.now();
    classifyStepText("a.".repeat(40000) + "env");
    classifyStepText("$".repeat(60000));
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
