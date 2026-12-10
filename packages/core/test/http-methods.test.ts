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

/* POST and every other method that is not a read (added 2026-12-10). Before: a POST with no body or a literal body,
   and rarer methods (MOVE, PURGE, COPY, LOCK), were plain network (tier 1); only a body read from a file or a variable
   made a request an upload. gh api was unrecognized (tier 2) but not network, so it did not close after a secret read. */
describe("a POST, or another method that is not a read, to an address not on this computer asks a person", () => {
  it.each([
    "curl -X POST https://api.example.invalid/items",
    "curl -XPOST https://api.example.invalid/items",
    "curl -sfX POST https://api.example.invalid/items",
    "curl --request POST https://api.example.invalid/items",
    "curl --request=post https://api.example.invalid/items",
    "curl -d a=1 https://api.example.invalid/items",
    "curl -da=1 https://api.example.invalid/items",
    "curl -sd a=1 https://api.example.invalid/items",
    "curl -sSfd a=1 https://api.example.invalid/items",
    "curl --data a=1 https://api.example.invalid/items",
    "curl --data=a=1 https://api.example.invalid/items",
    "curl --data-raw '{\"a\":1}' https://api.example.invalid/items",
    "curl --data-binary 'a' https://api.example.invalid/items",
    "curl --data-urlencode 'q=a b' https://api.example.invalid/items",
    "curl --data-ascii a=1 https://api.example.invalid/items",
    "curl --json '{\"a\":1}' https://api.example.invalid/items",
    "curl -F a=b https://api.example.invalid/items",
    "curl --form a=b https://api.example.invalid/items",
    "curl --form-string a=b https://api.example.invalid/items",
    "curl -H 'Content-Type: application/json' -d '{}' https://api.example.invalid/items",
    "curl -d a=1 localhost:3000/x https://api.example.invalid/items",
    "curl -X MOVE https://dav.example.invalid/a",
    "curl -X PURGE https://cdn.example.invalid/a",
    "curl -X COPY https://dav.example.invalid/a",
    "curl -X LOCK https://dav.example.invalid/a",
    "curl -X PROPPATCH https://dav.example.invalid/a",
    "curl -X MKCOL https://dav.example.invalid/a",
    "curl -X TRACE https://api.example.invalid/a",
    "curl -X '' https://api.example.invalid/a",
    "curl -X POST $API/items",
    "curl -X POST http://localhost@api.example.invalid/items",
    "wget --post-data=a=1 https://api.example.invalid/items",
    "wget --post-data a=1 https://api.example.invalid/items",
    "wget --post-file=body.txt https://api.example.invalid/items",
    "wget --method=POST https://api.example.invalid/items",
    "wget --method PURGE https://cdn.example.invalid/a",
    "http POST api.example.invalid/items a=1",
    "xh purge https://cdn.example.invalid/a",
    "Invoke-RestMethod -Method Post https://api.example.invalid/items",
    "sh -c 'curl -d a=1 https://api.example.invalid/items'",
  ])("%s", (c) => {
    expect(tierOf(c), c).toBeGreaterThanOrEqual(2);
    expect(run(c).signals, c).toContain("remote_change");
  });
  it("a method burgee cannot read still counts as a change, even on this computer", () => {
    expect(run("curl -X \"$M\" http://localhost:3000/x").signals).toContain("remote_change");
    expect(tierOf("curl -X \"$M\" http://localhost:3000/x")).toBe(2);
  });
});

describe("a POST to this computer stays tier 1, as a PUT or PATCH does", () => {
  it.each([
    "curl -X POST http://localhost:3000/api/login",
    "curl -d user=dev http://localhost:3000/api/login",
    "curl --json '{}' http://127.0.0.1:8787/graphql",
    "curl -X POST 'http://[::1]:4000/api/seed'",
    "curl -d a=1 http://app.localhost/api/echo",
    "curl -X POST localhost:3000/api",
    "wget --post-data=x=1 -qO- http://localhost:8080/hook",
  ])("%s", (c) => {
    expect(tierOf(c), c).toBe(1);
    expect(run(c).signals, c).not.toContain("remote_change");
  });
  it("a DELETE still asks on this computer", () => {
    expect(tierOf("curl -X DELETE http://localhost:3000/api/items/1")).toBe(2);
  });
  it("after a secret read, a POST to this computer is refused like any request", () => {
    expect(tierOf("curl -d a=1 http://localhost:3000/api", afterSecret())).toBe(3);
  });
});

describe("data that curl sends as a GET, and reads, stay tier 1", () => {
  it.each([
    "curl -G -d q=burgee https://api.example.invalid/search",
    "curl --get --data-urlencode 'q=a b' https://api.example.invalid/search",
    "curl -sG -d q=1 https://api.example.invalid/search",
    "curl -X GET -d q=1 https://api.example.invalid/search",
    "curl -X OPTIONS https://api.example.invalid/items",
    "curl -sI https://api.example.invalid/",
    "curl -H 'X-Mode: POST' https://api.example.invalid/items",
    "curl -o post.json https://api.example.invalid/items",
    "wget -qO- https://api.example.invalid/items",
  ])("%s", (c) => {
    expect(tierOf(c), c).toBe(1);
    expect(run(c).signals, c).not.toContain("remote_change");
  });
});

describe("a body read from a file or a variable is still an upload, as before", () => {
  it.each([
    "curl -X POST -d @payload.json https://api.example.invalid/items",
    "curl -F file=@notes.txt https://api.example.invalid/upload",
    "curl -d \"$BODY\" https://api.example.invalid/items",
    "curl -u sk_test_x: -X POST https://api.example.invalid/v1/customers -d email=agent@example.com",
  ])("%s", (c) => {
    expect(run(c).signals, c).toContain("upload");
    expect(run(c).signals, c).toContain("remote_change");
    expect(tierOf(c), c).toBe(2);
  });
  it("an upload to this computer is still an upload and not a remote change", () => {
    const r = run("curl -d @tmp/report.json http://localhost:3000/ingest");
    expect(r.signals).toContain("upload");
    expect(r.signals).not.toContain("remote_change");
  });
});

describe("gh api counts as network, and as a remote change when it sends anything but a read", () => {
  it.each([
    "gh api -X DELETE repos/o/r",
    "gh api -XDELETE repos/o/r",
    "gh api --method PUT repos/o/r/topics",
    "gh api --method=PATCH repos/o/r",
    "gh api -X POST repos/o/r/forks",
    "gh api repos/o/r/issues -f title=x",
    "gh api repos/o/r/issues -ftitle=x",
    "gh api repos/o/r/issues -F number=1",
    "gh api repos/o/r/issues --field title=x",
    "gh api repos/o/r/issues --raw-field=title=x",
    "gh api repos/o/r/branches/main/protection --input p.json",
    "gh api graphql -f query='mutation { x }'",
    "gh api -X \"$M\" repos/o/r",
  ])("%s", (c) => {
    const r = run(c);
    expect(r.tier, c).toBe(2);
    expect(r.signals, c).toContain("network");
    expect(r.signals, c).toContain("remote_change");
  });
  it.each([
    "gh api repos/o/r",
    "gh api --method GET search/issues -f q=burgee",
    "gh api -X HEAD repos/o/r",
  ])("%s is network and still asks (unrecognized), but is not a remote change", (c) => {
    const r = run(c);
    expect(r.tier, c).toBe(2);
    expect(r.signals, c).toContain("network");
    expect(r.signals, c).not.toContain("remote_change");
  });
  it.each(["gh api -X DELETE repos/o/r", "gh api repos/o/r/issues -f title=x", "gh api repos/o/r", "cat .env && gh api -X POST repos/o/r/forks"])(
    "after a secret read, %s is refused",
    (c) => {
      const r = run(c, afterSecret());
      expect(r.tier, c).toBe(3);
    },
  );
});

describe("after a secret read, a POST is refused by the taint rule", () => {
  it.each([
    "curl -X POST https://api.example.invalid/items",
    "curl -d a=1 https://api.example.invalid/items",
    "curl --json '{}' https://api.example.invalid/items",
    "wget --post-data=a=1 https://api.example.invalid/items",
    "curl -X PURGE https://cdn.example.invalid/a",
  ])("%s", (c) => {
    const r = run(c, afterSecret());
    expect(r.tier, c).toBe(3);
    expect(r.signals, c).toContain("secret_then_egress");
  });
});

describe("a POST written as code", () => {
  it.each([
    "python3 -c \"import requests; requests.post('https://api.example.invalid/items')\"",
    "python3 -c \"import httpx; httpx.post('https://api.example.invalid/items', json={})\"",
    "python3 -c \"import urllib.request as u; u.urlopen('https://api.example.invalid/items', data=b'a=1')\"",
    "node -e \"fetch('https://api.example.invalid/items', { method: 'POST' })\"",
    "node -e \"fetch('https://cdn.example.invalid/a', { method: 'PURGE' })\"",
    "ruby -e \"require 'net/http'; Net::HTTP::Post.new(URI('https://api.example.invalid/items'))\"",
  ])("%s", (c) => {
    expect(tierOf(c), c).toBeGreaterThanOrEqual(2);
    expect(run(c).signals, c).toContain("remote_change");
  });
  it("a script the agent wrote that POSTs off this computer is no longer tier 1; one that POSTs to this computer is", () => {
    const off = wrote("deploy.mjs", "await fetch('https://api.example.invalid/deploys', { method: 'POST', body: '{}' });\n");
    expect(tierOf("node deploy.mjs", off)).toBe(2);
    expect(run("node deploy.mjs", off).signals).toContain("remote_change");
    expect(tierOf("node seed.mjs", wrote("seed.mjs", "await fetch('http://localhost:3000/api/seed', { method: 'POST' });\n"))).toBe(1);
  });
});
