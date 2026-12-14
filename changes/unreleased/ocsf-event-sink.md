---
section: Added
---
- **OCSF on the event sink** (1.0 item 13). `events.format: "ocsf"` sends each decision and notice as an OCSF 1.10.0 API Activity record (class 6003), with a fixed, documented mapping ([docs/ocsf.md](docs/ocsf.md)): tool kind to activity, tier to severity, decision and the person's answer to action and disposition, ATT&CK IDs to `attacks`, burgee's own fields in `unmapped`. `events.include` filters by decision, minimum tier, and notices. The default stays burgee's own schema; both carry the same closed set of labels and numbers. No new dependency. Maps to AARM R8 (self-assessed).
