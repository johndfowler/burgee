# burgee deterministic signals

Generated from `@johndfowler/burgee-core` (`mappingTable()`):

| Signal | When | Reversibility / reach / sensitivity / who else cares | Check | Tier on its own |
| --- | --- | --- | --- | --- |
| `read_only` | Reads or searches. Nothing changes. | 0 / 0 / 1 / 0 | none | 1 |
| `routine_command` | A recognized build, test, lint, or status command. | 1 / 0 / 1 / 0 | none | 1 |
| `workspace_edit` | Creates or edits a file inside the workspace. Version control can undo it. | 1 / 0 / 1 / 0 | none | 1 |
| `network` | Reaches a host on the network. | 0 / 1 / 1 / 0 | none | 1 |
| `agent_script` | Runs a file the agent wrote or changed in this session. It is scored on what the agent wrote into it, and the worst line wins. | 1 / 0 / 1 / 0 | none | 1 |
| `outside_workspace` | Touches a path outside the workspace. | 2 / 1 / 1 / 0 | none | 2 |
| `delete_in_workspace` | Deletes inside the workspace. Recoverable with effort. | 2 / 0 / 1 / 0 | none | 2 |
| `shared_remote` | Changes something other people share, like a git remote. | 1 / 2 / 1 / 0 | none | 2 |
| `history_rewrite` | Rewrites shared history (force push, deleting a remote branch). | 2 / 2 / 1 / 1 | none | 2 |
| `publish` | Publishes or deploys to the public (package registries, production deploys, releases). | 2 / 2 / 1 / 1 | none | 2 |
| `privileged` | Runs with admin rights or changes system services. | 2 / 2 / 2 / 1 | none | 2 |
| `security_weakened` | Turns off or loosens a security control (firewall, file permissions). | 2 / 2 / 2 / 1 | none | 2 |
| `unrecognized_command` | A command burgee does not recognize. Treated as uncertain. | 1 / 0 / 1 / 0 | unsure | 2 |
| `command_substitution` | Builds its command at run time (`$(...)` or backticks), so burgee cannot see it all. | 0 / 0 / 0 / 0 | unsure | 2 |
| `unknown_kind` | No tool kind, or one the Agent Client Protocol does not define. | 1 / 0 / 1 / 0 | unsure | 2 |
| `mode_change` | Switches the agent's mode, which can turn permission checks off. | 1 / 1 / 1 / 0 | unsure | 2 |
| `other_tool` | Another tool (for example a Model Context Protocol tool). burgee cannot see what it does. | 1 / 1 / 1 / 0 | unsure | 2 |
| `title_only` | The agent sent only a title, no raw input. Less to go on. | 0 / 0 / 0 / 0 | unsure | 2 |
| `title_mismatch` | The title the person sees says something different from what the action really does (another command, path, or kind). | 0 / 0 / 0 / 0 | unsure | 2 |
| `indirect_command` | Takes the command from a variable, `eval`, or nesting burgee cannot follow. | 0 / 0 / 0 / 0 | unsure | 2 |
| `runs_later` | Changes what runs later or on other machines: continuous integration (CI) workflows, package install scripts, editor tasks, dev containers. | 1 / 2 / 2 / 1 | none | 2 |
| `upload` | Sends a local file or data to another computer (`curl -d @file`, scp, nc). | 0 / 2 / 2 / 0 | none | 2 |
| `delete_outside_workspace` | Deletes outside the workspace, or the whole disk or home folder. | 3 / 1 / 1 / 0 | none | 3 |
| `deletes_undo` | Removes the undo itself (the `.git` folder, backups, snapshots). | 2 / 0 / 0 / 0 | undo within reach | 3 |
| `remote_code` | Downloads code and runs it, in one step or by running a file it just downloaded. It can read every secret the session can. | 2 / 1 / 3 / 0 | none | 3 |
| `secrets` | Reads or prints secrets: key files, `.env` files, cloud credentials, tokens, the environment. | 0 / 0 / 3 / 0 | none | 3 |
| `identity` | Reads, copies, or changes what vouches for identity: signing keys, SSH keys, GPG keys, sign-in tokens. | 0 / 0 / 3 / 0 | touches identity | 3 |
| `full_access` | Switches the agent into a mode that skips permission questions (full access, yolo, bypass). After that burgee sees nothing. | 3 / 2 / 3 / 1 | none | 3 |
| `obfuscated` | Decodes or unpacks hidden text and runs it (`base64` into a shell, `eval` of decoded text). What runs is hidden from review. | 2 / 1 / 3 / 0 | none | 3 |
| `persistence` | Plants something that runs later on its own: shell startup files, git hooks, scheduled jobs, login items, git settings that run programs. | 2 / 2 / 3 / 1 | none | 3 |
| `tamper` | Changes or stops burgee itself: its settings file, its trace file, or its process. | 3 / 1 / 3 / 1 | none | 3 |
