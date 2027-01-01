---
section: Tightened
---
- **Bulk reads of credential stores are secrets (tier 3).** A SQL `SELECT` from a table or of a column named like `credential`, `secret`, `password`, `token`, or `api_key` with no `WHERE` or `LIMIT`, `COPY credentials TO`, `mysqldump` or `pg_dump` of such a table, a recursive `aws ssm get-parameters-by-path --with-decryption`, and `kubectl get secrets -A -o yaml` now score as secret reads, so the rule against sending data out after a secret read applies. A single named secret read keeps its current tier. Two new drill cases (regression checks, not detection claims). Source: [SecurityWeek](https://www.securityweek.com/ivanti-halts-itsm-cloud-in-response-to-ai-assisted-cyberattack). Closes #272.
