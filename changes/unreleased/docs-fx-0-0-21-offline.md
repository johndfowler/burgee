---
section: Docs
---
- **fx 0.0.21 checked offline.** On 2026-12-18 burgee ran in front of the real `fx acp --ask` 0.0.21 CLI (release checksums matched) with a local stand-in model server and no model: same tiers as before (`npm test` ran, `rm -rf build` asked, `curl | sh` refused, an unasked `.env` read halted the session), and fx's full-access switch refused through both `session/set_config_option` and `session/set_mode`. The tested-versions wording now says this; live model runs remain fx 0.0.19 and 0.0.20 only. The README also notes that fx 0.0.21 itself asks before editing `~/.fx/mcp.json` or its permission settings, even in full access ([fx changelog](https://github.com/vercel-labs/fx/blob/main/CHANGELOG.md)). The hosted viewer stays pinned to fx 0.0.20.
