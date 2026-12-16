# Codex CLI hook payloads

`bash-apply-patch-heredoc.json`, `apply-patch-add-file.json`, and `bash-apply-patch-approval-never.json` were recorded
from Codex CLI 0.178.0 on 2026-12-16 (a `tee` in front of `burgee hook codex`), driven by a local stand-in for the
Responses API that returns one scripted tool call: no model, no account, nothing past 127.0.0.1. Paths were changed to
`/home/user/project`. The others keep those recorded fields and change only `tool_name`, `tool_input`, or
`hook_event_name`; the PermissionRequest fields follow the generated schema
(codex-rs/hooks/schema/generated/permission-request.command.input.schema.json at rust-v0.178.0).
