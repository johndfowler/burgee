---
section: Read before you upgrade
---
- **Docker Sandboxes credential approvals, placeholder requests, and kit routes are refused.** `cat ~/.config/sbx/credentials.yaml` and a write to it asked (tier 2, outside the workspace), and `sbx exec <sandbox> -- curl … -H 'x-api-key: proxy-managed'` asked (tier 2, `sbx` unrecognized). A write to `<kit>/<kit>.yaml` that sets a credential inject domain or a network allow list ran (tier 1). All are now tier 3, routine list or not. Reading a kit, `sbx create`, `sbx rm`, `sbx secret set`, and `sbx exec` without the placeholder are unchanged.
