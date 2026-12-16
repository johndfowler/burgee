---
section: Read before you upgrade
---
- **Other spellings of a cloud metadata address are refused (tier 1 to tier 3).** `curl http://0251.0376.0251.0376/`, `curl http://169.254.43518/`, `curl http://[::ffff:a9fe:a9fe]/`, `curl http://[fd20:ce::254]/`, `curl http://[fd00:c1::a9fe:a9fe]/`, and the other spellings in the README's limits ran in 1.1.0; now they are `secrets`, tier 3, and a request that ran closes the network for the session. See [docs/UPGRADING.md](docs/UPGRADING.md).
