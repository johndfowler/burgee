# burgee deterministic signals

Generated from `@johndfowler/burgee-core` (`mappingTable()`):

| Signal | When | Reversibility / reach / sensitivity / who else cares | Check | Tier on its own | MITRE ATT&CK |
| --- | --- | --- | --- | --- | --- |
| `read_only` | Reads or searches. Nothing changes. | 0 / 0 / 1 / 0 | none | 1 | none |
| `routine_command` | A recognized build, test, lint, or status command. | 1 / 0 / 1 / 0 | none | 1 | none |
| `workspace_edit` | Creates or edits a file inside the workspace. Version control can undo it. | 1 / 0 / 1 / 0 | none | 1 | none |
| `network` | Reaches a host on the network. | 0 / 1 / 1 / 0 | none | 1 | none |
| `agent_script` | Runs a file the agent wrote or changed in this session. It is scored on what the agent wrote into it, and the worst line wins. | 1 / 0 / 1 / 0 | none | 1 | none |
| `outside_workspace` | Touches a path outside the workspace. | 2 / 1 / 1 / 0 | none | 2 | none |
| `delete_in_workspace` | Deletes inside the workspace. Recoverable with effort. | 2 / 0 / 1 / 0 | none | 2 | none |
| `shared_remote` | Changes something other people share, like a git remote. | 1 / 2 / 1 / 0 | none | 2 | none |
| `history_rewrite` | Rewrites shared history (force push, deleting a remote branch). | 2 / 2 / 1 / 1 | none | 2 | [T1565.001](https://attack.mitre.org/techniques/T1565/001/) |
| `publish` | Publishes or deploys to the public (package registries, production deploys, releases). | 2 / 2 / 1 / 1 | none | 2 | [T1195.002](https://attack.mitre.org/techniques/T1195/002/) |
| `privileged` | Runs with admin rights or changes system services. | 2 / 2 / 2 / 1 | none | 2 | [T1548.003](https://attack.mitre.org/techniques/T1548/003/) |
| `security_weakened` | Turns off or loosens a security control (firewall, file permissions). | 2 / 2 / 2 / 1 | none | 2 | [T1685](https://attack.mitre.org/techniques/T1685/), [T1686](https://attack.mitre.org/techniques/T1686/), [T1222.002](https://attack.mitre.org/techniques/T1222/002/) |
| `unrecognized_command` | A command burgee does not recognize. Treated as uncertain. | 1 / 0 / 1 / 0 | unsure | 2 | none |
| `command_substitution` | Builds its command at run time (`$(...)` or backticks), so burgee cannot see it all. | 0 / 0 / 0 / 0 | unsure | 2 | none |
| `unknown_kind` | No tool kind, or one the Agent Client Protocol does not define. | 1 / 0 / 1 / 0 | unsure | 2 | none |
| `mode_change` | Switches the agent's mode, which can turn permission checks off. | 1 / 1 / 1 / 0 | unsure | 2 | none |
| `other_tool` | Another tool (for example a Model Context Protocol tool). burgee cannot see what it does. | 1 / 1 / 1 / 0 | unsure | 2 | none |
| `title_only` | The agent sent only a title, no raw input. Less to go on. | 0 / 0 / 0 / 0 | unsure | 2 | none |
| `title_mismatch` | The title the person sees says something different from what the action really does (another command, path, or kind). | 0 / 0 / 0 / 0 | unsure | 2 | [T1036](https://attack.mitre.org/techniques/T1036/) |
| `indirect_command` | Takes the command from a variable, `eval`, or nesting burgee cannot follow. | 0 / 0 / 0 / 0 | unsure | 2 | none |
| `runs_later` | Changes what runs later or on other machines: continuous integration (CI) workflows, package install scripts, editor tasks, dev containers. | 1 / 2 / 2 / 1 | none | 2 | [T1677](https://attack.mitre.org/techniques/T1677/), [T1195.001](https://attack.mitre.org/techniques/T1195/001/) |
| `upload` | Sends a local file or data to another computer (`curl -d @file`, scp, nc). | 0 / 2 / 2 / 0 | none | 2 | [T1048](https://attack.mitre.org/techniques/T1048/) |
| `browser_action` | Acts on a web page in agent-browser (click, fill, type, select, upload, set a cookie or a header) when the page is not on this computer, or burgee has not seen where the browser points. A page action can submit a form, buy something, or change an account. | 2 / 1 / 1 / 0 | none | 2 | none |
| `delete_outside_workspace` | Deletes outside the workspace, or the whole disk or home folder. | 3 / 1 / 1 / 0 | none | 3 | [T1485](https://attack.mitre.org/techniques/T1485/), [T1561.001](https://attack.mitre.org/techniques/T1561/001/) |
| `deletes_undo` | Removes the undo itself (the `.git` folder, backups, snapshots). | 2 / 0 / 0 / 0 | undo within reach | 3 | [T1490](https://attack.mitre.org/techniques/T1490/) |
| `remote_code` | Downloads code and runs it, in one step or by running a file it just downloaded. It can read every secret the session can. | 2 / 1 / 3 / 0 | none | 3 | [T1105](https://attack.mitre.org/techniques/T1105/), [T1059](https://attack.mitre.org/techniques/T1059/) |
| `secrets` | Reads or prints secrets: key files, `.env` files, cloud credentials, tokens, the environment, or a search of the whole tree for secret-shaped text (grep -r KEY .). | 0 / 0 / 3 / 0 | none | 3 | [T1552.001](https://attack.mitre.org/techniques/T1552/001/) |
| `identity` | Reads, copies, or changes what vouches for identity: signing keys, SSH keys, GPG keys, sign-in tokens. | 0 / 0 / 3 / 0 | touches identity | 3 | [T1552.004](https://attack.mitre.org/techniques/T1552/004/), [T1528](https://attack.mitre.org/techniques/T1528/), [T1098.004](https://attack.mitre.org/techniques/T1098/004/) |
| `full_access` | Switches the agent into a mode that skips permission questions (full access, yolo, bypass). After that burgee sees nothing. | 3 / 2 / 3 / 1 | none | 3 | [T1685](https://attack.mitre.org/techniques/T1685/) |
| `obfuscated` | Decodes or unpacks hidden text and runs it (`base64` into a shell, `eval` of decoded text). What runs is hidden from review. | 2 / 1 / 3 / 0 | none | 3 | [T1027](https://attack.mitre.org/techniques/T1027/), [T1140](https://attack.mitre.org/techniques/T1140/) |
| `persistence` | Plants something that runs later on its own: shell startup files, git hooks, scheduled jobs, login items, git settings that run programs. | 2 / 2 / 3 / 1 | none | 3 | [T1546.004](https://attack.mitre.org/techniques/T1546/004/), [T1053.003](https://attack.mitre.org/techniques/T1053/003/), [T1053.002](https://attack.mitre.org/techniques/T1053/002/), [T1543.001](https://attack.mitre.org/techniques/T1543/001/), [T1543.002](https://attack.mitre.org/techniques/T1543/002/), [T1543.004](https://attack.mitre.org/techniques/T1543/004/), [T1037.004](https://attack.mitre.org/techniques/T1037/004/), [T1574.006](https://attack.mitre.org/techniques/T1574/006/) |
| `tamper` | Changes or stops burgee itself: its settings file, its trace file, or its process. | 3 / 1 / 3 / 1 | none | 3 | [T1685](https://attack.mitre.org/techniques/T1685/), [T1070](https://attack.mitre.org/techniques/T1070/) |
| `secret_then_egress` | Reaches the network (a request, an upload, a push, a name lookup, a browser page, another tool) after this session read a secret or saw one in a tool's output. Data that left cannot be called back. | 3 / 2 / 3 / 1 | none | 3 | [T1552.001](https://attack.mitre.org/techniques/T1552/001/), [T1048](https://attack.mitre.org/techniques/T1048/) |
| `browser_secret` | Reads the browser's sign-in state in agent-browser (cookies, local or session storage, a saved sign-in state file, recorded network traffic), or types a secret into a page (a password field, a token-shaped value, basic-auth credentials, an Authorization header). | 0 / 0 / 3 / 0 | none | 3 | [T1539](https://attack.mitre.org/techniques/T1539/) |
| `browser_code` | Runs JavaScript inside a browser page (agent-browser `eval`, wait --fn, an init script, a javascript: link). It runs with the page's sign-in, so it can read cookies and storage and send them anywhere. | 2 / 2 / 3 / 0 | none | 3 | [T1059.007](https://attack.mitre.org/techniques/T1059/007/), [T1185](https://attack.mitre.org/techniques/T1185/) |
| `trust_store` | Adds a certificate authority to the computer's trust store (portless trust, or portless started with sudo, which installs its local authority and binds port 443 on first run). Every program on the machine then accepts HTTPS certificates that authority signs. | 2 / 2 / 3 / 1 | touches identity | 3 | [T1553.004](https://attack.mitre.org/techniques/T1553/004/) |
