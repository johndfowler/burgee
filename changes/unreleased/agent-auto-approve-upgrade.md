---
section: Read before you upgrade
---
- **Gemini CLI, Qwen Code, opencode, and GitHub Copilot CLI in their approve-everything modes are refused.** `gemini --yolo`, `qwen --approval-mode yolo`, `opencode run --auto`, and `copilot --allow-all-tools` asked (tier 2) and are now tier 3, routine list or not. Writing an opencode config that allows every action or every shell command ran (tier 1) and is now refused, as is `"approvalMode": "yolo"` in `.qwen/settings.json`.
