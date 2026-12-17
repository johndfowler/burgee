---
section: Tests
---
- **The ledger test no longer fails when a random signature happens to spell a command word.** The check that the gate's ledger holds no command text (`curl`, `push`, file paths) now confirms the signatures and public keys are plain base64 and looks for the words in every other field. A CI run failed when an ML-DSA-65 signature contained `curl` by chance.
