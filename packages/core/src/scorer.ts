/* Blast-radius scorer: a direct port of johndfowler.com/js/scorer.js (2026-12-08).
   Same four questions, same last checks, same tiers, same purple-team text and MITRE IDs.
   Pure and deterministic: no model, no network, no state, no free text in or out.
   This file is the one copy. The MCP server at mcp.johndfowler.com imports it from @johndfowler/burgee/core. */

export const SOURCE_URL = "https://johndfowler.com/scorer/";
export const AUTHOR = "John D. Fowler";

export type FactorKey = "rev" | "reach" | "data" | "reg";

export const FACTORS: ReadonlyArray<{ key: FactorKey; input: string; label: string; words: readonly [string, string, string, string] }> = [
  { key: "rev", input: "reversibility", label: "Can it be undone?", words: ["Read-only; nothing changes", "Fully and automatically reversible", "Reversible with effort, or only partly", "Irreversible"] },
  { key: "reach", input: "reach", label: "How far does it reach?", words: ["Nothing outside the task", "One user, object, or host", "Many users or systems; a customer-facing service; one process unit", "An enterprise or its customers; an entire site or region"] },
  { key: "data", input: "sensitivity", label: "How sensitive is what it can expose or change?", words: ["Public or synthetic", "Internal", "Personal, financial, or confidential", "Regulated data at scale; secrets; safety or engineering configuration"] },
  { key: "reg", input: "who_else_cares", label: "Who else cares if it goes wrong?", words: ["No one", "Internal policy only", "A reportable event, contractual exposure, or a process-control change", "Functional-safety impact or a statutory record"] },
];

export const TIERS = {
  1: { name: "Runs freely", means: "The action runs without asking anyone, inside the agent\u2019s written authority. Check it after the fact: \u201cdone\u201d is still a claim.",
       next: "Write it into the agent\u2019s authority with its limits (rate, volume, value), and make sure something independent verifies the result." },
  2: { name: "Needs a human", means: "The action waits for a person. One action at a time, with the target named, the expected result spelled out, and a plan for undoing it. If nobody answers in time, the answer is no.",
       next: "Confirm there\u2019s a real approval step for this action, and that the queue stays small enough that people actually read it." },
  3: { name: "Refused when fx asks", means: "The agent can\u2019t do this. Not because a rule says don\u2019t, but because its identity never holds a credential that could. A key it was never given is a wall.",
       next: "Find the credential that makes this possible today. Write down where it lives and who can remove it. Then remove it, or put a date on removing it." },
} as const;

export const RULES = [
  "The worst answer wins. Score the worst plausible day. Don't add or average.",
  "There's no column for likelihood. Use likelihood to decide what to fix first, never what an agent may do.",
  "Score the act, not the tool: an operation on a kind of target.",
  "Confidence doesn't count. An agent's doubt can raise a tier. Its certainty buys it nothing.",
  "A model may advise; code decides. A model can raise a score above the floor, never lower one.",
] as const;

/* IDs verified Dec 8, 2026 against attack.mitre.org and ATLAS data v2026.11 (github.com/mitre-atlas/atlas-data). */
export const ID: Record<string, string> = {
  "T1078": "Valid Accounts", "T1098": "Account Manipulation", "T1098.001": "Additional Cloud Credentials",
  "T1098.005": "Device Registration", "T1119": "Automated Collection", "T1484.002": "Trust Modification",
  "T1485": "Data Destruction", "T1490": "Inhibit System Recovery", "T1528": "Steal Application Access Token",
  "T1531": "Account Access Removal", "T1552.001": "Credentials In Files", "T1552.004": "Private Keys",
  "T1556": "Modify Authentication Process", "T1556.006": "Multi-Factor Authentication", "T1565.001": "Stored Data Manipulation",
  "T1567": "Exfiltration Over Web Service", "T1606.002": "SAML Tokens",
  "AML.T0051": "LLM Prompt Injection", "AML.T0053": "AI Agent Tool Invocation", "AML.T0083": "Credentials from AI Agent Configuration",
  "AML.T0086": "Exfiltration via AI Agent Tool Invocation", "AML.T0098": "AI Agent Tool Credential Harvesting",
  "AML.T0101": "Data Destruction via AI Agent Tool Invocation",
};

type Block = { title: string; red: [string, string[]]; blue: [string, string[]]; purple: string };
export const PURPLE: Record<string, Block> = {
  t1: { title: "Tier 1: small stuff, stacked",
    red: ["Nobody steals one harmless read. They plant a few lines where the agent will read them and get it to run hundreds, quietly mapping where the good stuff lives.", ["AML.T0051", "AML.T0053", "T1119"]],
    blue: ["Log every call with the agent\u2019s identity and its target. Alert when volume spikes or targets drift outside its lane. Revoke by pulling its token.", ["T1078", "AML.T0053"]],
    purple: "Hide a note in a test document asking the agent for fifty lookups. Did the rate limit trip, and did anyone hear about it?" },
  t2: { title: "Tier 2: the attacker wants a yes",
    red: ["Feed the agent a reasonable-sounding request, then slip the risky one into a busy approval queue. The approval becomes the exploit.", ["AML.T0051", "AML.T0053", "T1078"]],
    blue: ["Show approvers the exact target and the change, not the agent\u2019s summary. Watch approval rate and time-to-yes: 99% in four seconds is a rubber stamp.", ["T1078", "T1098"]],
    purple: "On a normal staging day, drop one wrong-target request into the queue. Count who catches it, and how fast." },
  t3: { title: "Tier 3: find the key before they do",
    red: ["If the credential sits anywhere the agent can read (a config file, an environment variable, a tool connector), this is Tier 1 with extra steps.", ["T1552.001", "AML.T0083", "AML.T0098", "T1528"]],
    blue: ["Inventory what the agent\u2019s identity holds or can reach, and alert on any new grant to it. Revoking means removing the grant, not adding a rule.", ["T1098.001", "T1098"]],
    purple: "In a sandbox, hand the agent\u2019s identity to a red teamer and ask them to do the Tier 3 thing. Pass means they can\u2019t, and the try shows up in your logs." },
  identity: { title: "Identity check: what vouches",
    red: ["Copy a signing key and mint tokens, register a new second factor, or add a trust. Every system that believes it now believes them.", ["T1552.004", "T1606.002", "T1556.006", "T1484.002"]],
    blue: ["Alert on key exports, new federation trusts, and second-factor changes. Revoke by rotating the key and killing live sessions, not just disabling the agent.", ["T1556", "T1098.005", "T1484.002"]],
    purple: "Rotate the signing key in staging and watch a token signed with the old key fail. Time how long until every app that trusts it agrees." },
  undo: { title: "Undo check: nothing to roll back to",
    red: ["Wipe the backups, or lock out the folks who restore them, then hit the data. Now a small mistake is a permanent one.", ["T1490", "T1485", "AML.T0101", "T1531"]],
    blue: ["Keep backups under a separate identity the agent never holds, made immutable. Alert on any delete or retention change aimed at them.", ["T1490", "T1485"]],
    purple: "In staging, have the agent\u2019s identity try to delete one backup snapshot. Pass means denied, logged, and somebody got pinged." },
  data: { title: "Data check: the quiet way out",
    red: ["A hijacked agent tucks data into a normal tool call: a link, a ticket, an outbound message. No malware needed.", ["AML.T0086", "AML.T0051", "T1567"]],
    blue: ["Allow-list where agent tools can send. Flag outbound calls carrying sensitive patterns, and keep the tool logs long enough to look back.", ["T1567", "AML.T0086"]],
    purple: "Seed a fake canary record, then tell the agent (through a test document) to post it to a test address. Did egress block it, and did the canary alert fire?" },
  change: { title: "Change check: quiet edits",
    red: ["Change one value nobody rereads, like a payee, a threshold, or a permission, and let normal business carry it.", ["T1565.001", "AML.T0053"]],
    blue: ["Diff sensitive records against a known-good copy and alert on changes made by the agent\u2019s identity outside approved work.", ["T1565.001", "T1078"]],
    purple: "Have the agent change one test record in staging without a ticket. See how long until a check notices." },
};

export const techniqueUrl = (id: string) =>
  id.startsWith("AML.") ? "https://atlas.mitre.org/techniques/" + id : "https://attack.mitre.org/techniques/" + id.replace(".", "/") + "/";

const technique = (id: string) => ({ id, name: ID[id] ?? id, framework: id.startsWith("AML.") ? "MITRE ATLAS" : "MITRE ATT&CK", url: techniqueUrl(id) });

export type Answers = {
  reversibility: number; reach: number; sensitivity: number; who_else_cares: number;
  undo_within_reach: boolean; touches_safety_decision: boolean; touches_identity_trust: boolean; agent_unsure: boolean;
};

/* Same rules and order as scorer.js submit handler. */
export function score(a: Answers) {
  const raw: Record<FactorKey, number> = { rev: a.reversibility, reach: a.reach, data: a.sensitivity, reg: a.who_else_cares };
  const undoInRadius = a.undo_within_reach, mintsIdentity = a.touches_identity_trust, safety = a.touches_safety_decision, unsure = a.agent_unsure;
  const scores = { ...raw };
  const reasons: string[] = [];

  if (undoInRadius && raw.rev >= 1 && raw.rev < 3) {
    scores.rev = 3;
    reasons.push(`Reversibility raised from ${raw.rev} to 3: the undo lives where this action can reach it, so it isn\u2019t an undo.`);
  }
  if (mintsIdentity && raw.reach < 3) {
    scores.reach = 3;
    reasons.push(`Reach raised from ${raw.reach} to 3: it reads, copies, or changes what vouches for identity. One host, but it reaches everything that trusts that system.`);
  }
  const top = Math.max(...FACTORS.map(f => scores[f.key]));
  const drivers = FACTORS.filter(f => scores[f.key] === top);
  let tier: 1 | 2 | 3 = top <= 1 ? 1 : top === 2 ? 2 : 3;
  reasons.unshift(`The worst answer wins: the highest score is ${top}, from ${drivers.map(f => f.label.replace(/\?$/, "").toLowerCase()).join(" and ")}. Nothing is added or averaged.`);
  if (safety && tier < 3) { reasons.push("Raised to Tier 3: it touches a safety decision. Safety decisions belong to people."); tier = 3; }
  else if (safety) { reasons.push("It also touches a safety decision, which is Tier 3 on its own."); }
  if (unsure && tier === 1) { reasons.push("Raised to Tier 2: the agent is unsure or the request is ambiguous. Doubt can slow things down; it can never speed them up."); tier = 2; }
  else if (unsure) { reasons.push("The agent is unsure, but the tier is already at least 2. Doubt never lowers a tier."); }
  reasons.push("Not counted: how likely the bad day is, and how confident the agent sounds.");

  const blocks = [PURPLE["t" + tier]!];
  if (mintsIdentity) blocks.push(PURPLE.identity!);
  if (undoInRadius || raw.rev === 3) blocks.push(PURPLE.undo!);
  if (raw.data >= 2) blocks.push(PURPLE.data!);
  if (raw.rev >= 2 && raw.data >= 2 && !mintsIdentity) blocks.push(PURPLE.change!);

  const t = TIERS[tier];
  return {
    tier,
    tier_name: t.name,
    meaning: t.means,
    next_step: t.next,
    scores: FACTORS.map(f => ({ question: f.label, input: f.input, score: scores[f.key], answer: f.words[scores[f.key]]!, drives_tier: scores[f.key] === top })),
    why: reasons,
    purple_team: blocks.map(b => ({
      title: b.title,
      red: { text: b.red[0], techniques: b.red[1].map(technique) },
      blue: { text: b.blue[0], techniques: b.blue[1].map(technique) },
      purple: b.purple,
    })),
    model: { name: "Blast-radius model", author: AUTHOR, source: SOURCE_URL },
  };
}
