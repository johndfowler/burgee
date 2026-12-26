/* The opt-in display line on a remote approval (ADR 0021). Off unless BURGEE_APPROVAL_DISPLAY=1 here and
   approvals.display is on in the gate's burgee.json: with either off, no command text is stored (ADR 0004).

   The gate builds the line from the exact rawInput it decided on (the editor prompt's Runs, Target and Rule parts) and
   binds it to its decision with paramsTag (a prefix of a hash of the ledger's keyed paramsHash) and hash (the line's keyed
   hash, which the ledger also writes). This server cannot recompute either: it has no key and never sees the rawInput.
   What it does check is that the body holds only that shape: a fixed set of fields, a size limit, the editor prompt's
   wording, no control or invisible characters, and no secret-shaped text (checked again here with burgee's own scan). */
import { looksLikeSecret } from "@johndfowler/burgee-core";
import { z } from "zod";

export const DISPLAY_WITHHELD = "[withheld: secret-shaped text]";
export const MAX_DISPLAY = 1024;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX32 = /^[0-9a-f]{32}$/;
/* The editor prompt's wording: starts with "Runs: `" or "Target(s): ", ends with a period; no control characters, no
   zero-width or bidirectional-override characters (the gate shows those as U+FFFD, so a real line never has one). */
const LINE = /^(?:Runs: `|Targets?: )[^\u0000-\u001f\u007f-\u009f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]*\.$/u;

export const ApprovalDisplaySchema = z
  .strictObject({
    status: z.enum(["shown", "withheld", "unavailable"]),
    text: z.string().min(1).max(MAX_DISPLAY).optional(),
    hash: z.string().regex(HEX64).optional(),
    paramsTag: z.string().regex(HEX32).optional(),
  })
  .superRefine((d, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    if (d.status === "unavailable") {
      if (d.text !== undefined || d.hash !== undefined) bad("an unavailable display has no text");
    } else if (d.text === undefined) bad("a display needs its text");
    else if (d.status === "withheld" && d.text !== DISPLAY_WITHHELD) bad("a withheld display has the fixed text only");
    else if (d.status === "shown" && !LINE.test(d.text)) bad("not a display line");
  });

export type ApprovalDisplayInput = z.infer<typeof ApprovalDisplaySchema>;

/* What the approval record keeps. not_stored: the gate sent a line, but display lines are off on this server, so only
   the two binding labels are kept. */
export type ReviewerDisplay = {
  status: "shown" | "withheld" | "unavailable" | "not_stored";
  text?: string;
  hash?: string;
  paramsTag?: string;
};

export function approvalDisplayOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.BURGEE_APPROVAL_DISPLAY === "1";
}

export function storedDisplay(d: ApprovalDisplayInput, on: boolean): ReviewerDisplay {
  const labels = { ...(d.hash ? { hash: d.hash } : {}), ...(d.paramsTag ? { paramsTag: d.paramsTag } : {}) };
  if (!on) return { status: "not_stored", ...labels };
  if (d.status === "unavailable") return { status: "unavailable", ...labels };
  /* Scanned again here: a line with secret-shaped text is never stored, whatever the sender says. The hash stays the
     gate's, so the record still maps to the ledger. */
  if (d.status === "shown" && looksLikeSecret(d.text!)) return { status: "withheld", text: DISPLAY_WITHHELD, ...labels };
  return { status: d.status, text: d.text!, ...labels };
}

/* The approval as the reviewer reads it, in plain text: what the gate sent, never more. */
export function reviewerPromptOf(r: {
  id: string;
  tool: string;
  kind: string;
  signals: readonly string[];
  cost: number;
  spent: number;
  cap: number;
  agent?: { id: string };
  display?: ReviewerDisplay;
}): string {
  const lines = [
    `Approval ${r.id}`,
    `Tool: ${r.tool} (${r.kind}), tier 2`,
    `Signals: ${r.signals.length > 0 ? r.signals.join(", ") : "none"}`,
    `Spend: this step ${r.cost}, session ${r.spent} of ${r.cap}`,
    ...(r.agent ? [`Agent: ${r.agent.id}`] : []),
  ];
  const d = r.display;
  if (d === undefined) lines.push("Operation: not shown (display lines are off in the gate)");
  else if (d.status === "shown" || d.status === "withheld") lines.push(`Operation: ${d.text}`);
  else if (d.status === "unavailable") lines.push("Operation: not shown (burgee could not build the display line for this request)");
  else lines.push("Operation: not shown (display lines are off on this server)");
  if (d?.paramsTag) lines.push(`Bound to: paramsTag ${d.paramsTag}${d.hash ? `, display ${d.hash.slice(0, 16)}` : ""}`);
  return lines.join("\n");
}
