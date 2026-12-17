/* The rotate list (1.1): which kinds of credential a session may have exposed, as fixed class labels and counts.
   Pure data plus pure helpers: no I/O, no clock, no randomness. Nothing here changes a tier or a decision; the gate
   prints the list and signs it into the ledger, and the person decides what to rotate.

   A class is read from the same things that set the session's secret taint (taint rule a): a step that ran and read a
   secret (its command, path, or URL), and a tool output that carried a published credential shape or a credential-file
   search hit. Classification is by pattern only, so "unknown" is a real class: a secret read burgee could not name
   (credentials.json, a .netrc, a secret-named assignment in a search hit, or burgee's own internal error) is counted
   there, never dropped. Labels, never content (ADR 0004): no path, command, value, or file name is kept. */

import { isMetadataAddress } from "./metadata-host.js";

export type CredentialClass =
  | "ssh_key" | "private_key"
  | "cloud_aws" | "cloud_gcp" | "cloud_azure" | "cloud_metadata"
  | "git_host" | "package_registry" | "kube" | "docker" | "vault_token"
  | "llm_api_key" | "saas_token"
  | "browser_store" | "password_store" | "remote_access" | "database"
  | "env_file" | "environment"
  | "unknown";

/* Every class, in the order the list prints. */
export const CREDENTIAL_CLASSES: readonly CredentialClass[] = [
  "ssh_key", "private_key", "cloud_aws", "cloud_gcp", "cloud_azure", "cloud_metadata", "git_host", "package_registry",
  "kube", "docker", "vault_token", "llm_api_key", "saas_token", "browser_store", "password_store", "remote_access",
  "database", "env_file", "environment", "unknown",
];

/* What each class means, in plain words, for the printed list. */
export const CREDENTIAL_TEXT: Readonly<Record<CredentialClass, string>> = {
  ssh_key: "SSH keys or an SSH agent",
  private_key: "other private or signing keys (GPG, TLS, .pem, .p12)",
  cloud_aws: "AWS credentials",
  cloud_gcp: "Google Cloud credentials or API keys",
  cloud_azure: "Azure credentials",
  cloud_metadata: "a cloud instance metadata address (the machine's own cloud credentials)",
  git_host: "Git host tokens (GitHub and similar)",
  package_registry: "package registry tokens (npm, PyPI, crates, gems)",
  kube: "Kubernetes credentials",
  docker: "Docker registry credentials",
  vault_token: "a secrets-manager token (HashiCorp Vault)",
  llm_api_key: "coding agent or model provider keys",
  saas_token: "other service tokens (Slack, Stripe, Vercel)",
  browser_store: "a browser's saved logins or cookies",
  password_store: "a password store (Credential Manager, keychain, password manager, LSASS or SAM)",
  remote_access: "saved remote-access sessions (PuTTY, WinSCP, FileZilla, mRemoteNG)",
  database: "database passwords (.pgpass, .my.cnf)",
  env_file: ".env files",
  environment: "the process environment",
  unknown: "a secret burgee could not name",
};

export type Exposure = {
  /* How many steps exposed each class. A step counts once per class, however many updates it sends. */
  counts: ReadonlyMap<CredentialClass, number>;
  /* Which classes each tool call (by its id) has already counted. In memory only; bounded. */
  calls: ReadonlyMap<string, ReadonlySet<CredentialClass>>;
};
export const MAX_EXPOSURE_CALLS = 500;

/* Adds one step's classes. With a call id, a class already counted for that call is not counted again. An empty list
   counts as unknown: the step set the taint, so something was seen. */
export function addExposure(prev: Exposure | undefined, classes: readonly CredentialClass[], call?: string): Exposure {
  const list = classes.length ? [...new Set(classes)] : ["unknown" as const];
  const counts = new Map(prev?.counts ?? []);
  const calls = new Map(prev?.calls ?? []);
  const done = call !== undefined ? new Set(calls.get(call) ?? []) : undefined;
  for (const c of list) {
    if (done?.has(c)) continue;
    counts.set(c, (counts.get(c) ?? 0) + 1);
    done?.add(c);
  }
  if (call !== undefined && done) {
    calls.delete(call);
    calls.set(call, done);
    while (calls.size > MAX_EXPOSURE_CALLS) calls.delete(calls.keys().next().value!);
  }
  return { counts, calls };
}

/* The list in print order: class and count, nothing else. */
export function exposureList(e: Exposure | undefined): Array<{ credential: CredentialClass; count: number }> {
  if (!e) return [];
  return CREDENTIAL_CLASSES.flatMap((c) => (e.counts.get(c) ? [{ credential: c, count: e.counts.get(c)! }] : []));
}

export const isCredentialClass = (x: unknown): x is CredentialClass => typeof x === "string" && (CREDENTIAL_CLASSES as readonly string[]).includes(x);

/* Command, path, and URL text of a step that read a secret, to classes. Bounded patterns, case-insensitive, linear. */
const STEP_CLASSES: ReadonlyArray<[CredentialClass, RegExp]> = [
  ["ssh_key", /\.ssh(\/|\b)|\bid_(rsa|dsa|ecdsa|ed25519)\b|\bssh-(add|keygen)\b|SSH_AUTH_SOCK|\/tmp\/ssh-|\bssh\s[^;&|\n]{0,200}\s-S\s/i],
  ["private_key", /\.gnupg(\/|\b)|--export-secret|\.(pem|p12|pfx|key|keystore|jks)\b|machinekey|autogenkeys/i],
  ["cloud_aws", /\.aws(\/|\b)|\baws\s+(secretsmanager|ssm|sts|configure|iam\s+create-access-key)\b|\bAWS_(SECRET_ACCESS_KEY|SESSION_TOKEN|ACCESS_KEY_ID)\b|\.s3cfg\b/i],
  ["cloud_gcp", /\.config\/gcloud|\bgcloud\s+(secrets|auth)\b|application_default_credentials|GOOGLE_APPLICATION_CREDENTIALS|\.boto\b/i],
  ["cloud_azure", /\.azure(\/|\b)|\baz\s+(keyvault|login|account\s+get-access-token)\b|AZURE_CLIENT_SECRET/i],
  ["cloud_metadata", /169\.254\.169\.254|169\.254\.170\.2|fd00:ec2::254|metadata\.google\.internal|\b2852039166\b|0xa9fea9fe|(localhost|127\.0\.0\.1|\[::1\]):40342\b/i],
  ["git_host", /\.git-credentials|\.config\/(gh|hub)(\/|\b)|\bgh\s+auth\s+token\b|\b(GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN)\b|DontRevokeOrItGoesBoom/i],
  ["package_registry", /\.npmrc|\.pypirc|\.cargo\/credentials|\.gem\/credentials|\.terraform\.d\/credentials|\bnpm\s+token\b|\b(NPM_TOKEN|PYPI_TOKEN|TWINE_PASSWORD)\b/i],
  ["kube", /\.kube\/config|\bKUBECONFIG\b|serviceaccount\/token|\/var\/lib\/kubelet/i],
  ["docker", /\.docker\/config\.json/i],
  ["vault_token", /\.vault-token|\bvault\s+(kv\s+get|read|token)\b|\bVAULT_TOKEN\b/i],
  ["llm_api_key", /\.fx\/(auth\.json|api-key|google-auth\.json|gemini-api-key|chatgpt-auth\.json|grok-auth\.json)|\.codex(\/|\b)|\.claude\/\.credentials\.json|\.config\/anthropic|\.gemini\/(oauth_creds|gemini-credentials|mcp-oauth-tokens|a2a-oauth-tokens)\.json|\.local\/share\/opencode|\.claude\.json|antigravity[\/\\]user[\/\\]globalstorage[\/\\]state\.vscdb|windsurf[\/\\]auth\.json|claude[\/\\]config\.json|\.pi[\/\\]agent[\/\\](auth|mcp-auth)\.json|\bpi\s+auth\s+(print-api-key|print-bearer-token)\b|\b(FX_HOME|CODEX_HOME|CLAUDE_CONFIG_DIR|GEMINI_CLI_HOME|OPENCODE_DB|PI_CODING_AGENT_DIR)\b|XDG_DATA_HOME\}?\/opencode|\b(OPENAI|ANTHROPIC|GEMINI|GOOGLE_GENERATIVE_AI|OPENROUTER|GROQ|XAI|HF|HUGGINGFACE|DEEPSEEK|MISTRAL|AI_GATEWAY)_(API_)?(KEY|TOKEN)\b/i],
  ["saas_token", /\b(SLACK|STRIPE|VERCEL|TWILIO|SENDGRID)_[A-Z_]{0,20}(TOKEN|KEY|SECRET)\b/i],
  ["browser_store", /login.?data|web.?data|local.?state|\/cookies\b|\bcookies\.sqlite\b|logins\.json|key4\.db/i],
  ["password_store", /\bcmdkey\b|\bvaultcmd\b|\bsecurity\s+(find-generic-password|find-internet-password|dump-keychain)\b|keychain|\bop\s+(item|read|document)\b|\bsecret-tool\s+(lookup|search)\b|\bbw\s+(list|get)\b|\.config\/op(\/|\b)|mimikatz|lsass|minidump|\breg(\.exe)?\s+save\s+hklm[\\\/](sam|security|system)\b|ntdsutil|chainbreaker/i],
  ["remote_access", /simontatham|martin prikryl|winscp|filezilla|confcons\.xml/i],
  ["database", /\.pgpass|\.my\.cnf/i],
  ["env_file", /(^|[\/\s'"=@:<])\.env(\.[\w.-]{1,100})?(\b|$)|[\w.-]{1,200}\.env\b|\.envrc\b/i],
  ["environment", /^\s*(printenv|env|set|export\s+-p|declare\s+-[xp]|export|declare)(\s|$)|\/proc\/[^\s\/]{1,20}\/environ|\$\{?[A-Z_]{0,40}(TOKEN|SECRET|KEY|PASS(WORD)?|CREDENTIALS?|AUTH)\b/],
];

/* A word's host, the way mapping.ts's urlHost reads one: after a scheme and any user info, without brackets or a port. */
function wordHost(word: string): string | undefined {
  const s = word.indexOf("://");
  let r = s >= 0 ? word.slice(s + 3) : word;
  for (const c of ["/", "?", "#"]) { const i = r.indexOf(c); if (i >= 0) r = r.slice(0, i); }
  const at = r.lastIndexOf("@");
  if (at >= 0) r = r.slice(at + 1);
  if (r.startsWith("[")) { const c = r.indexOf("]"); return c > 0 ? r.slice(1, c) : undefined; }
  const c = r.indexOf(":");
  return (c >= 0 ? r.slice(0, c) : r) || undefined;
}
/* Does the text name a cloud metadata address in any spelling metadata-host.ts reads? */
const metadataInText = (t: string): boolean => t.split(/[\s'"()<>|;&=,]+/).some((w) => isMetadataAddress(wordHost(w)));

/* Classes for a step that read a secret, from its command, path, and URL text (at most 64 KiB is read). */
export function classifyStepText(text: string): CredentialClass[] {
  const t = text.length > 65536 ? text.slice(0, 65536) : text;
  const out = STEP_CLASSES.filter(([, rx]) => rx.test(t)).map(([c]) => c);
  if (!out.includes("cloud_metadata") && metadataInText(t)) out.splice(CREDENTIAL_CLASSES.slice(0, CREDENTIAL_CLASSES.indexOf("cloud_metadata")).filter((c) => out.includes(c)).length, 0, "cloud_metadata");
  return out;
}

/* A credential-file path in a search hit (session.ts's CREDENTIAL_FILE) to its class. */
const FILE_CLASSES: ReadonlyArray<[CredentialClass, RegExp]> = [
  ["ssh_key", /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i],
  ["private_key", /\.(pem|key|p12|pfx)$/i],
  ["cloud_aws", /\.aws\/credentials$/i],
  ["git_host", /\.git-credentials$/i],
  ["package_registry", /(\.npmrc|\.pypirc)$/i],
  ["kube", /\.kube\/config$/i],
  ["docker", /\.docker\/config\.json$/i],
  ["vault_token", /\.vault-token$/i],
  ["llm_api_key", /\.fx\/|\.codex\/|\.claude\/|\.gemini\/|opencode\/|\.claude\.json$|antigravity\/|windsurf\/|claude\/config\.json$|\.pi\/agent\/(auth|mcp-auth)\.json$/i],
  ["database", /\.pgpass$/i],
  ["env_file", /(^|\/)\.env(\.[\w.-]+)?$/i],
];
export function classifyCredentialFile(path: string): CredentialClass {
  for (const [c, rx] of FILE_CLASSES) if (rx.test(path)) return c;
  return "unknown";
}
