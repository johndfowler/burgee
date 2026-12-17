---
section: Read before you upgrade
---
- **fx started or set to skip its checks is refused.** `fx --full-access`, `fx --yolo`, `--permission-mode full-access`, `FX_PERMISSION_MODE=full-access`, `fx config set permission_mode full-access`, and the matching `~/.fx/settings.json` or `~/.fx/agents/<name>/profile.json` writes asked (tier 2) or ran with `routineCommands: ["fx"]`; they are now tier 3.
