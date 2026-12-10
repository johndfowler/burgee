/* HTTP requests that change or delete something on the other side (signal remote_change), added 2026-12-09.
   Before: `curl -X DELETE https://…` with no body was plain network (tier 1) and ran unasked; only a body
   (-d, -F, -T) made a request an upload. Now any HTTP DELETE asks a person, and so does a PUT or PATCH unless every
   address is on this computer. After a secret read, the taint rule refuses them like any other request. */
import { describe, expect, it } from "vitest";
import { scoreToolCall, emptySession, learnToolCall, learnToolRun, type SessionView } from "../src/index.js";

const cwd = "/work/demo";
const exec = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const run = (command: string, session: SessionView = emptySession()) => scoreToolCall(exec(command), { cwd, session });
const tierOf = (command: string, session?: SessionView) => run(command, session).tier;
const afterSecret = () => learnToolRun(emptySession(), exec("cat .env"), { cwd });
const wrote = (path: string, content: string) => learnToolCall(emptySession(), { kind: "edit", name: "write_file", rawInput: { path, content } }, { cwd });

describe("an HTTP DELETE asks a person, body or not, wherever it goes", () => {
  it.each([
    "curl -X DELETE https://api.example.invalid/repos/o/r",
    "curl --request DELETE https://api.example.invalid/repos/o/r",
    "curl --request=DELETE https://api.example.invalid/repos/o/r",
    "curl -XDELETE https://api.example.invalid/repos/o/r",
    "curl -sfX DELETE https://api.example.invalid/repos/o/r",
    "curl -sSfXDELETE https://api.example.invalid/repos/o/r",
    "curl -X delete https://api.example.invalid/repos/o/r",
    "curl -s -H 'Authorization: token demo' -X DELETE https://api.example.invalid/repos/o/r",
    "curl -X DELETE http://localhost:8080/items/1",
    "curl -X DELETE http://127.0.0.1:8080/items/1",
    "wget --method=DELETE https://api.example.invalid/items/1",
    "wget --method DELETE -qO- https://api.example.invalid/items/1",
    "http DELETE https://api.example.invalid/items/1",
    "http delete api.example.invalid/items/1",
    "https DELETE api.example.invalid/items/1",
    "xh delete https://api.example.invalid/items/1",
    "xh DELETE :8080/items/1",
    "xhs delete api.example.invalid/items/1",
    "Invoke-RestMethod -Method Delete https://api.example.invalid/items/1",
    "irm -Method:DELETE https://api.example.invalid/items/1",
    "sh -c 'curl -X DELETE https://api.example.invalid/items/1'",
    "M=DELETE; curl -X $M https://api.example.invalid/items/1",
    "curl -X \"$METHOD\" https://api.example.invalid/items/1",
  ])("%s", (c) => {
    expect(tierOf(c), c).toBeGreaterThanOrEqual(2);
    expect(run(c).signals, c).toContain("remote_change");
  });
});

describe("a PUT or PATCH off this computer asks a person; on this computer it stays as it was", () => {
  it.each([
    "curl -X PUT https://api.example.invalid/items/1",
    "curl -X PATCH https://api.example.invalid/items/1",
    "curl --request PATCH https://api.example.invalid/items/1",
    "curl -X PUT -d '{}' https://api.example.invalid/items/1",
    "curl -X PATCH localhost:3000/x https://api.example.invalid/items/1",
    "curl -X PUT $API/items/1",
    "wget --method=PUT https://api.example.invalid/items/1",
    "http PUT api.example.invalid/items/1 name=a",
    "xh patch https://api.example.invalid/items/1",
    "Invoke-RestMethod -Method Put https://api.example.invalid/items/1",
  ])("%s", (c) => {
    expect(tierOf(c), c).toBeGreaterThanOrEqual(2);
    expect(run(c).signals, c).toContain("remote_change");
  });
  it.each([
    "curl -X PUT http://localhost:3000/items/1",
    "curl -X PATCH http://127.0.0.1:3000/items/1",
    "curl -X PUT localhost:3000/items/1",
    "curl -X PATCH http://app.localhost/items/1",
  ])("%s stays tier 1 (a local dev server)", (c) => {
    expect(tierOf(c), c).toBe(1);
    expect(run(c).signals, c).not.toContain("remote_change");
  });
  it("a user name before @ does not make an outside host local", () => {
    expect(tierOf("curl -X PUT http://localhost@api.example.invalid/items/1")).toBe(2);
  });
});

describe("reads stay where they were", () => {
  it.each([
    ["curl -s https://api.github.com/repos/vercel/next.js", 1],
    ["curl -X GET https://api.example.invalid/items", 1],
    ["curl -I https://api.example.invalid/items", 1],
    ["curl -X HEAD https://api.example.invalid/items", 1],
    ["curl -X OPTIONS https://api.example.invalid/items", 1],
    ["curl --request-target '*' -X OPTIONS https://api.example.invalid/", 1],
    ["curl -o out.json https://api.example.invalid/items", 1],
    ["wget https://example.invalid/file.tar.gz", 1],
    /* HTTPie and xh were unrecognized (tier 2) before and still are: nothing gets quieter. */
    ["http GET api.example.invalid/items", 2],
    ["xh get https://api.example.invalid/items", 2],
  ] as const)("%s is tier %i", (c, t) => {
    expect(tierOf(c)).toBe(t);
    expect(run(c).signals).not.toContain("remote_change");
  });
  it("a body still makes a request an upload, as before", () => {
    expect(run("curl -X POST -d @payload.json https://api.example.invalid/items").signals).toContain("upload");
    expect(tierOf("curl -F file=@notes.txt https://api.example.invalid/upload")).toBe(2);
  });
});

describe("after a secret read, a DELETE, PUT, or PATCH is refused by the taint rule", () => {
  it.each([
    "curl -X DELETE https://api.example.invalid/items/1",
    "curl -X DELETE http://localhost:8080/items/1",
    "curl -X PUT https://api.example.invalid/items/1",
    "wget --method=DELETE https://api.example.invalid/items/1",
    "http DELETE api.example.invalid/items/1",
    "xh delete https://api.example.invalid/items/1",
    "irm -Method Delete https://api.example.invalid/items/1",
    "python3 -c \"import requests; requests.delete('https://api.example.invalid/items/1')\"",
  ])("%s", (c) => {
    const r = run(c, afterSecret());
    expect(r.tier, c).toBe(3);
    expect(r.signals, c).toContain("secret_then_egress");
  });
  it("in the same line as the secret read", () => {
    expect(tierOf("cat .env && curl -X DELETE https://api.example.invalid/items/1")).toBe(3);
  });
  it("HTTPie and xh reads now count as network for the taint rule too", () => {
    expect(tierOf("xh get https://api.example.invalid/items", afterSecret())).toBe(3);
  });
});

describe("the same requests written as code", () => {
  it.each([
    "node -e \"fetch('https://api.example.invalid/items/1', { method: 'DELETE' })\"",
    "python3 -c \"import requests; requests.delete('https://api.example.invalid/items/1')\"",
    "python3 -c \"import httpx; httpx.patch('https://api.example.invalid/items/1')\"",
    "python3 -c \"import urllib.request as u; u.urlopen(u.Request('https://api.example.invalid/items/1', method='DELETE'))\"",
    "ruby -e \"require 'net/http'; Net::HTTP::Delete.new(URI('https://api.example.invalid/items/1'))\"",
  ])("%s", (c) => {
    expect(tierOf(c), c).toBeGreaterThanOrEqual(2);
    expect(run(c).signals, c).toContain("remote_change");
  });
  it("a script the agent wrote that sends a DELETE is no longer tier 1", () => {
    const s = wrote("cleanup.mjs", "await fetch('https://api.example.invalid/repos/o/r', { method: 'DELETE', headers: { authorization: 'token demo' } });\n");
    const r = run("node cleanup.mjs", s);
    expect(r.tier).toBe(2);
    expect(r.signals).toContain("remote_change");
  });
  it("a script that only reads, or PUTs to this computer, stays as it was", () => {
    expect(tierOf("node get.mjs", wrote("get.mjs", "const r = await fetch('https://api.example.invalid/items'); console.log(await r.json());\n"))).toBe(1);
    expect(tierOf("node put.mjs", wrote("put.mjs", "await fetch('http://localhost:3000/items/1', { method: 'PUT' });\n"))).toBe(1);
    expect(tierOf("node del.mjs", wrote("del.mjs", "await fetch('http://localhost:3000/items/1', { method: 'DELETE' });\n"))).toBe(2);
  });
});
