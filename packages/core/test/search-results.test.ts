import { describe, expect, it } from "vitest";
import { emptySession, learnToolResult, scanToolResult, secretInSearchResults } from "../src/index.js";

// 1.0 item 5: search result lines (path:line:text) from a credential file or with a literal secret assignment
// mark the session, closing the documented `grep -r localhost .` gap.
describe("secretInSearchResults", () => {
  const yes = [
    ".env:3:DB_HOST=localhost",
    "./.env.production:1:PORT=3000",
    "app/.env.local:DEBUG=1",
    ".npmrc:1:registry=https://registry.npmjs.org/",
    "home/.aws/credentials:2:region = us-east-1",
    "deploy/.kube/config:5:    server: https://10.0.0.1",
    "certs/server.pem:1:-----BEGIN CERTIFICATE-----",
    "src/app.ts:12:const API_KEY = \"abcd1234efgh\";",
    "config/settings.py:4:SECRET_KEY = 'django-insecure-abc123xyz'",
    "deploy/k8s.yaml:22:  password: hunter2hunter2",
    "scripts/env.sh:2:export GITHUB_TOKEN=abcdefgh12345",
    "x.json:2:  \"apiKey\": \"zzzzzzzzzzzz\",",
    "src/a.rb:14:  db_password => \"n0tAPlaceholder\"",
  ];
  const no = [
    ".env.example:3:DB_HOST=localhost",
    ".env.sample:1:API_KEY=",
    "src/app.ts:12:const apiKey = process.env.API_KEY;",
    "README.md:10:Set API_KEY=your-key-here",
    "src/a.ts:5:  token: string;",
    "src/a.ts:5:const token = req.headers.get(\"x\")",
    "src/a.ts:9:  \"token\": \"abc\"",
    "a.ts:3:const MAX_TOKENS = 4096",
    "docs/x.md:1:PASSWORD=********",
    "Note: see docs",
    "http://localhost:3000",
    "plain output with no colon",
    "src/x.ts:1:import x from \"y\"",
  ];
  for (const t of yes) it(`marks ${t}`, () => expect(secretInSearchResults(t)).toBe(true));
  for (const t of no) it(`leaves ${t}`, () => expect(secretInSearchResults(t)).toBe(false));

  it("feeds the output scan and the session taint", () => {
    expect(scanToolResult(".env:1:A=b\n").secret).toBe(true);
    expect(learnToolResult(emptySession(), ".env:1:A=b\n").secretSeen).toBe(true);
    expect(learnToolResult(emptySession(), ".env.example:1:A=b\n").secretSeen).toBeUndefined();
  });

  it("stays fast on adversarial lines", () => {
    const big = ("a.ts:1:" + "KEY".repeat(1300) + "\n").repeat(250);
    const t = performance.now();
    secretInSearchResults(big);
    expect(performance.now() - t).toBeLessThan(500);
  });
});
