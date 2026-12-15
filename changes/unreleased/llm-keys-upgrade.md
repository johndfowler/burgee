---
section: Read before you upgrade
---
- **Coding agents' key files are refused (tier 2 to tier 3).** `cat ~/.fx/api-key`, `~/.codex/auth.json`, `~/.claude/.credentials.json`, `~/.gemini/oauth_creds.json`, `~/.local/share/opencode/auth.json`, and the other files listed in the README section "Agent and model-provider keys" asked a person in 1.0.0; now they are `secrets`, tier 3, and a read that ran closes the network for the session. A tool output that carries an OpenRouter, Hugging Face, Groq, or Vercel key does the same. See [docs/UPGRADING.md](docs/UPGRADING.md).
