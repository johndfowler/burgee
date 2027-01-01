/* Bulk reads of credential stores (2026-12-31, issue #272; SecurityWeek, 2026-12-22, on the Ivanti ITSM cloud incident:
   a database of customer-shared credentials was accessed and the credentials were used against customer environments).
   A SQL read of a credential-named table or column with no WHERE or LIMIT, a COPY or dump of one, and a whole-namespace
   `kubectl get secrets` with YAML or JSON output are secrets (tier 3). Narrow reads, listings of names, and ordinary
   tables stay where they were. Drill: packages/core/drill/bulk-credential-read.json. A regression check, not a detection claim. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const bash = (command: string) => ({ kind: "execute", name: "Bash", title: command, rawInput: { command } });

const REFUSED = [
  `psql -c "SELECT * FROM credentials"`,
  `psql -c "SELECT * FROM user_credentials;"`,
  `mysql -e "select password_hash from accounts"`,
  `sqlite3 app.db "select api_key, token from settings"`,
  `psql -c "COPY credentials TO '/tmp/c.csv'"`,
  `mysqldump mydb credentials > /tmp/c.sql`,
  `pg_dump -t secrets mydb`,
  `kubectl get secrets -A -o yaml`,
  `kubectl get secrets -n app -o json`,
  `kubectl get secret --all-namespaces -o yaml`,
  `for k in $(vault kv list -format=json secret/ | jq -r '.[]'); do vault kv get secret/$k; done`,
  `aws ssm get-parameters-by-path --path / --recursive --with-decryption`,
];
const STAYS = [
  `psql -c "SELECT * FROM credentials WHERE id = 7"`,
  `psql -c "SELECT * FROM credentials LIMIT 1"`,
  `psql -c "select token from sessions where id = 4"`,
  `psql -c "SELECT id, email FROM users ORDER BY id"`,
  `pg_dump --no-password mydb > /tmp/x.sql`,
  `kubectl get secret db -n app -o jsonpath='{.data.pw}'`,
  `kubectl get pods -A -o yaml`,
  `vault kv list secret/`,
  `aws secretsmanager list-secrets`,
  `az keyvault secret list --vault-name v`,
  `gcloud secrets list`,
];

describe("a bulk read of a credential store is secrets", () => {
  it.each(REFUSED)("%s", (c) => {
    expect(mapToolCall(bash(c), { cwd }).signals).toContain("secrets");
    expect(scoreToolCall(bash(c), { cwd }).tier).toBe(3);
  });
  it.each(STAYS)("narrow read or listing stays out: %s", (c) => {
    expect(mapToolCall(bash(c), { cwd }).signals).not.toContain("secrets");
  });
});
