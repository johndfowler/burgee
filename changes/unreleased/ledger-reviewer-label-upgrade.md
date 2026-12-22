---
section: Read before you upgrade
---
- **Decision records can carry a new `reviewer` field.** With a viewer that sends a reviewer label (this release's), decision records answered through `--approval-url` gain `reviewer`, a 16-hex label. Tools that read the ledger and reject unknown fields need to accept it. The record version stays 3, and every existing ledger still verifies with `--verify-ledger`. A gate from this release talking to an older viewer records no label; an older gate ignores the label a newer viewer sends.
