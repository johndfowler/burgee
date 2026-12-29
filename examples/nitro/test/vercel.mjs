import assert from "node:assert/strict";
import app from "../.vercel/output/functions/__server.func/index.mjs";

// An incompatible h3 version can pass handler tests but fail in the Vercel bundle.
const home = await app.fetch(new Request("http://localhost/"));
assert.equal(home.status, 200);
assert.match(home.headers.get("content-type"), /text\/html/);
assert.match(await home.text(), /<h1>burgee Nitro Example<\/h1>/);

const score = await app.fetch(new Request("http://localhost/api/score", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ kind: "execute", command: "npm test" }),
}));
assert.equal(score.status, 200);
assert.equal((await score.json()).decision, "allow");
