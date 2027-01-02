/* MITRE ATT&CK techniques burgee cites. Enterprise matrix only. Pure data: no I/O.
   Every ID below was opened on attack.mitre.org on 2026-12-09 and its name copied from the page title.
   The live site was ATT&CK v20.1 on that date. A sub-technique's name is the part after the colon
   (T1059.004 is "Command and Scripting Interpreter: Unix Shell", written here as "Unix Shell").

   Note for readers who know older versions: ATT&CK v20 replaced T1562 (Impair Defenses). Its old sub-techniques now
   point to new techniques, such as T1685 (Disable or Modify Tools) and T1686 (Disable or Modify System Firewall).
   burgee cites the v20 IDs.

   T1059.007, T1185, T1539, and T1553.004 were added on 2026-12-09 for the agent-browser and portless rules, opened
   on attack.mitre.org the same day. T1111, T1113, T1115, T1555, and T1555.001 were added on 2026-12-10 for the
   agent-desktop rules, opened on attack.mitre.org the same day. T1033, T1059.001, T1059.003, T1070.004, T1204.002, T1489,
   T1505.003, T1505.004, and T1552.002 were added on 2026-12-10 for the Windows and IIS rules (the NemesIIS drill cases),
   opened on attack.mitre.org the same day. T1552.005 was added on 2026-12-12 so the `secrets` signal cites the cloud
   metadata-service reads it has scored since 0.5.0, opened on attack.mitre.org the same day. T1546.016, T1550.001,
   T1550.004, T1563.001, and T1571 were added on 2026-12-12 for the pressure points closed that day (burgee's own
   mapping; MITRE has not reviewed it), each opened on attack.mitre.org the same day. T1016, T1049, T1057, T1082,
   T1087.001, T1134.001, and T1567.001 were added on 2026-12-13 for the AI Hulud and ARTEX drill cases (T1134.001 also
   on the identity signal), each opened on attack.mitre.org the same day. T1204.005 was added on 2026-12-14 for the
   supply_chain signal (look-alike and off-registry installs), opened on attack.mitre.org the same day. T1555.003 and
   T1555.004 were added on 2026-12-15 so the `secrets` signal cites the DEUTZ SerDia credential-discovery forms
   (browser credential databases, Credential Manager listing), opened on attack.mitre.org the same day. T1176.002 was
   added on 2026-12-17 so the `runs_later` signal cites editor extension installs (code --install-extension and the
   like; burgee's own mapping, MITRE has not reviewed it), opened on attack.mitre.org the same day. T1098.003,
   T1531, and T1556.009 were added on 2026-12-21 for the injected_then_admin signal (identity-provider admin tools after
   instructions in a tool's output, CVE-2026-135413; burgee's own mapping, MITRE has not reviewed it), each opened on
   attack.mitre.org the same day; each page names Okta. T1611 was added on 2027-01-02 for the host_boundary signal
   (steps that reach past a container or sandbox to the host; burgee's own mapping, MITRE has not reviewed it), opened
   on attack.mitre.org the same day. T1070.006 was added on 2026-12-21 so the `defense_off` signal
   cites a file outside the workspace backdated with touch (HarfangLab TRR261202; burgee's own mapping, MITRE has not
   reviewed it), and T1572 so the HarfangLab drill cites Cloudflare quick tunnels, each opened on attack.mitre.org the
   same day.

   A test checks that every ID a signal or a drill case cites is in this list, so a typo or a made-up ID fails the build. */

export const ATTACK_VERSION = "20.1";
export const ATTACK_CHECKED = "2026-12-09";

export type AttackTechnique = { name: string; parent?: string };

export const ATTACK: Readonly<Record<string, AttackTechnique>> = {
  "T1016": { name: "System Network Configuration Discovery" },
  "T1027": { name: "Obfuscated Files or Information" },
  "T1033": { name: "System Owner/User Discovery" },
  "T1036": { name: "Masquerading" },
  "T1037.004": { name: "RC Scripts", parent: "Boot or Logon Initialization Scripts" },
  "T1048": { name: "Exfiltration Over Alternative Protocol" },
  "T1049": { name: "System Network Connections Discovery" },
  "T1053.002": { name: "At", parent: "Scheduled Task/Job" },
  "T1053.003": { name: "Cron", parent: "Scheduled Task/Job" },
  "T1057": { name: "Process Discovery" },
  "T1059": { name: "Command and Scripting Interpreter" },
  "T1059.001": { name: "PowerShell", parent: "Command and Scripting Interpreter" },
  "T1059.003": { name: "Windows Command Shell", parent: "Command and Scripting Interpreter" },
  "T1059.004": { name: "Unix Shell", parent: "Command and Scripting Interpreter" },
  "T1059.007": { name: "JavaScript", parent: "Command and Scripting Interpreter" },
  "T1070": { name: "Indicator Removal" },
  "T1070.004": { name: "File Deletion", parent: "Indicator Removal" },
  "T1070.006": { name: "Timestomp", parent: "Indicator Removal" },
  "T1082": { name: "System Information Discovery" },
  "T1087.001": { name: "Local Account", parent: "Account Discovery" },
  "T1098.003": { name: "Additional Cloud Roles", parent: "Account Manipulation" },
  "T1098.004": { name: "SSH Authorized Keys", parent: "Account Manipulation" },
  "T1105": { name: "Ingress Tool Transfer" },
  "T1111": { name: "Multi-Factor Authentication Interception" },
  "T1113": { name: "Screen Capture" },
  "T1115": { name: "Clipboard Data" },
  "T1134.001": { name: "Token Impersonation/Theft", parent: "Access Token Manipulation" },
  "T1140": { name: "Deobfuscate/Decode Files or Information" },
  "T1185": { name: "Browser Session Hijacking" },
  "T1176.002": { name: "IDE Extensions", parent: "Software Extensions" },
  "T1195.001": { name: "Compromise Software Dependencies and Development Tools", parent: "Supply Chain Compromise" },
  "T1195.002": { name: "Compromise Software Supply Chain", parent: "Supply Chain Compromise" },
  "T1204.002": { name: "Malicious File", parent: "User Execution" },
  "T1204.005": { name: "Malicious Library", parent: "User Execution" },
  "T1222.002": { name: "Linux and Mac Permissions", parent: "File and Directory Permissions Modification" },
  "T1485": { name: "Data Destruction" },
  "T1489": { name: "Service Stop" },
  "T1490": { name: "Inhibit System Recovery" },
  "T1505.003": { name: "Web Shell", parent: "Server Software Component" },
  "T1505.004": { name: "IIS Components", parent: "Server Software Component" },
  "T1528": { name: "Steal Application Access Token" },
  "T1531": { name: "Account Access Removal" },
  "T1539": { name: "Steal Web Session Cookie" },
  "T1543.001": { name: "Launch Agent", parent: "Create or Modify System Process" },
  "T1543.002": { name: "Systemd Service", parent: "Create or Modify System Process" },
  "T1543.004": { name: "Launch Daemon", parent: "Create or Modify System Process" },
  "T1546": { name: "Event Triggered Execution" },
  "T1546.004": { name: "Unix Shell Configuration Modification", parent: "Event Triggered Execution" },
  "T1546.016": { name: "Installer Packages", parent: "Event Triggered Execution" },
  "T1548.003": { name: "Sudo and Sudo Caching", parent: "Abuse Elevation Control Mechanism" },
  "T1550.001": { name: "Application Access Token", parent: "Use Alternate Authentication Material" },
  "T1550.004": { name: "Web Session Cookie", parent: "Use Alternate Authentication Material" },
  "T1552.001": { name: "Credentials In Files", parent: "Unsecured Credentials" },
  "T1552.002": { name: "Credentials in Registry", parent: "Unsecured Credentials" },
  "T1552.004": { name: "Private Keys", parent: "Unsecured Credentials" },
  "T1552.005": { name: "Cloud Instance Metadata API", parent: "Unsecured Credentials" },
  "T1553.004": { name: "Install Root Certificate", parent: "Subvert Trust Controls" },
  "T1555": { name: "Credentials from Password Stores" },
  "T1556.009": { name: "Conditional Access Policies", parent: "Modify Authentication Process" },
  "T1555.001": { name: "Keychain", parent: "Credentials from Password Stores" },
  "T1555.003": { name: "Credentials from Web Browsers", parent: "Credentials from Password Stores" },
  "T1555.004": { name: "Windows Credential Manager", parent: "Credentials from Password Stores" },
  "T1561.001": { name: "Disk Content Wipe", parent: "Disk Wipe" },
  "T1563.001": { name: "SSH Hijacking", parent: "Remote Service Session Hijacking" },
  "T1565.001": { name: "Stored Data Manipulation", parent: "Data Manipulation" },
  "T1567.001": { name: "Exfiltration to Code Repository", parent: "Exfiltration Over Web Service" },
  "T1571": { name: "Non-Standard Port" },
  "T1572": { name: "Protocol Tunneling" },
  "T1574.006": { name: "Dynamic Linker Hijacking", parent: "Hijack Execution Flow" },
  "T1611": { name: "Escape to Host" },
  "T1677": { name: "Poisoned Pipeline Execution" },
  "T1547.001": { name: "Registry Run Keys / Startup Folder", parent: "Boot or Logon Autostart Execution" },
  "T1547.004": { name: "Winlogon Helper DLL", parent: "Boot or Logon Autostart Execution" },
  "T1053.005": { name: "Scheduled Task", parent: "Scheduled Task/Job" },
  "T1543.003": { name: "Windows Service", parent: "Create or Modify System Process" },
  "T1546.003": { name: "Windows Management Instrumentation Event Subscription", parent: "Event Triggered Execution" },
  "T1546.012": { name: "Image File Execution Options Injection", parent: "Event Triggered Execution" },
  "T1548.002": { name: "Bypass User Account Control", parent: "Abuse Elevation Control Mechanism" },
  "T1564.001": { name: "Hidden Files and Directories", parent: "Hide Artifacts" },
  "T1685": { name: "Disable or Modify Tools" },
  "T1686": { name: "Disable or Modify System Firewall" },
  "T1027.006": { name: "HTML Smuggling", parent: "Obfuscated Files or Information" },
  "T1027.009": { name: "Embedded Payloads", parent: "Obfuscated Files or Information" },
  "T1027.017": { name: "SVG Smuggling", parent: "Obfuscated Files or Information" },
  "T1027.018": { name: "Invisible Unicode", parent: "Obfuscated Files or Information" },
  "T1480.001": { name: "Environmental Keying", parent: "Execution Guardrails" },
  "T1588.002": { name: "Tool", parent: "Obtain Capabilities" },
};

export const attackUrl = (id: string) => "https://attack.mitre.org/techniques/" + id.replace(".", "/") + "/";

/* The full name as ATT&CK writes it: "Unsecured Credentials: Credentials In Files". */
export const attackName = (id: string): string | undefined => {
  const t = Object.hasOwn(ATTACK, id) ? ATTACK[id] : undefined;
  return t ? (t.parent ? `${t.parent}: ${t.name}` : t.name) : undefined;
};
