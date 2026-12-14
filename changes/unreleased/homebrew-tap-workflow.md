---
section: Added
---
- **Homebrew tap workflow, zero secrets** (1.0 item 29). `packaging/homebrew/tap/` holds the starting files for the tap repository `johndfowler/homebrew-tap`: a scheduled workflow that pulls `burgee.rb` from the latest published release, checks it with `gh attestation verify` and `SHA256SUMS`, and commits it with the tap's own token. burgee keeps no token for the tap. docs/RELEASING.md updated. The tap repository itself is not created yet.
