---
section: Docs
---
- **Team setup: fx has no managed settings.** docs/team-setup.md now has an "Other hosts" section. fx keeps its permission mode and rules in each person's `~/.fx/settings.json`, and a flag or `FX_PERMISSION_MODE` overrides them for one process, so there is no administrator layer to write a team preset into (fx's permissions and configuration docs, checked 2026-12-17). It says what a team can do instead: start fx through burgee in ask mode, where burgee refuses `--full-access` and tool calls that switch fx's checks off, and add deny rules for secret files to each person's fx settings.
