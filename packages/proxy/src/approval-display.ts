/* The opt-in display line for a remote reviewer (approvals.display, off by default; docs/adr/0021).

   ADR 0004 keeps command text out of everything burgee sends off the machine, so with this setting off a remote
   reviewer sees only labels (tool, kind, signals, spend) and two different commands look the same. With it on, the gate
   sends the reviewer the Runs, Target and Rule parts of the editor prompt for the operation it will actually answer,
   built here from the exact rawInput the gate decided on, never from the agent's title or any other agent-chosen text.

   The line is bound to the decision: it carries paramsTag, a domain-separated prefix of the keyed paramsHash the ledger
   writes on the decision record, and its own keyed hash, which the ledger also writes (displayHash). The ledger never
   holds the text. Secret-shaped text is never sent: the whole line becomes DISPLAY_WITHHELD. Building the line can never
   change a decision or a tier: any failure gives status "unavailable" and the approval goes ahead without the line. */
import { createHash } from "node:crypto";
import { looksLikeSecret } from "./core/index.js";
import { approvalDisplayText, fullActionOf } from "./status.js";

/* The longest display line sent. The editor prompt's own caps (command 400, three targets of 160) keep a real line
   under this; anything longer is not sent. */
export const MAX_DISPLAY = 1024;
/* What the reviewer reads instead of a line that has secret-shaped text in it. */
export const DISPLAY_WITHHELD = "[withheld: secret-shaped text]";
/* Text longer than this is not scanned, so it counts as secret-shaped (fail closed). */
const MAX_DISPLAY_SCAN = 64 * 1024;

export type ApprovalDisplay =
  | { status: "shown" | "withheld"; text: string; hash?: string; paramsTag?: string }
  | { status: "unavailable"; paramsTag?: string };

const HEX64 = /^[0-9a-f]{64}$/;

/* The reviewer-safe form of the ledger's keyed paramsHash: 32 hex characters of a domain-separated SHA-256 over it.
   A verifier holding the ledger recomputes it from the decision record's paramsHash; the approval server never sees the
   paramsHash itself. */
export function paramsTagOf(paramsHash: string | undefined): string | undefined {
  return paramsHash && HEX64.test(paramsHash)
    ? createHash("sha256").update(`burgee approval params v1\0${paramsHash}`, "utf8").digest("hex").slice(0, 32)
    : undefined;
}

/* The keyed hash of a display line, with the ledger's paramsHash key and a wrapper so it never equals a parameters hash.
   Keyed, so a ledger shared as evidence does not let anyone confirm a guessed command against it. */
export function displayHashOf(text: string, hashParams: ((params: unknown) => string) | undefined): string | undefined {
  if (!hashParams) return undefined;
  const h = hashParams({ burgeeApprovalDisplay: text });
  return HEX64.test(h) ? h : undefined;
}

const secretShaped = (s: string) => s.length > MAX_DISPLAY_SCAN || looksLikeSecret(s);

export function buildApprovalDisplay(input: {
  rawInput?: unknown;
  locations?: ReadonlyArray<{ path?: unknown }> | null;
  cwd?: string;
  rule?: string;
  paramsHash?: string;
  hashParams?: (params: unknown) => string;
}): ApprovalDisplay {
  let paramsTag: string | undefined;
  try {
    paramsTag = paramsTagOf(input.paramsHash);
  } catch {
    paramsTag = undefined;
  }
  const tag = paramsTag ? { paramsTag } : {};
  try {
    const full = fullActionOf({ rawInput: input.rawInput, locations: input.locations ?? null }, input.cwd);
    const line = approvalDisplayText({ ...full, ...(input.rule ? { rule: input.rule } : {}) });
    if (line === undefined) return { status: "unavailable", ...tag };
    const withheld = (full.command !== undefined && secretShaped(full.command)) || full.targets.some(secretShaped) || secretShaped(line);
    const text = withheld ? DISPLAY_WITHHELD : line;
    if (text.length > MAX_DISPLAY) return { status: "unavailable", ...tag };
    const hash = displayHashOf(text, input.hashParams);
    return { status: withheld ? "withheld" : "shown", text, ...(hash ? { hash } : {}), ...tag };
  } catch {
    return { status: "unavailable", ...tag };
  }
}

/* The display object as it goes on the wire: only these four fields, each only in its own shape. */
export function wireDisplay(d: ApprovalDisplay): Record<string, string> {
  const out: Record<string, string> = { status: d.status };
  if (d.status !== "unavailable") {
    out.text = d.text;
    if (d.hash && HEX64.test(d.hash)) out.hash = d.hash;
  }
  if (d.paramsTag && /^[0-9a-f]{32}$/.test(d.paramsTag)) out.paramsTag = d.paramsTag;
  return out;
}
