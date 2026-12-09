import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ConnectError, getTokenResponse } from "@vercel/connect";

export type ApprovalCredential = {
  token: string;
  source: "vercel_connect" | "hmac_session";
  expiresAt: string;
};

/* Uses @vercel/connect getTokenResponse() when VERCEL_CONNECT_APP_ID / connection parameters are configured
   so tier-2 approvers carry a scoped short-lived credential. Falls back deterministically to HMAC-SHA256
   scoped tokens offline/without an active Connect integration so local tests and unlinked previews work. */
const EPHEMERAL_SIGNING_SECRET = process.env.BURGEE_APPROVAL_SECRET || randomBytes(32).toString("hex");

export async function issueApprovalCredential(params: {
  sessionId: string;
  hookToken: string;
  connectSubject?: string;
}): Promise<ApprovalCredential> {
  const connection = process.env.VERCEL_CONNECT_APP_ID;
  if (connection && params.connectSubject) {
    try {
      const res = await getTokenResponse(connection, {
        subject: { type: "user", id: params.connectSubject },
      });
      return {
        token: res.token,
        source: "vercel_connect",
        expiresAt: new Date(res.expiresAt).toISOString(),
      };
    } catch (err) {
      if (!(err instanceof ConnectError)) throw err;
    }
  }

  const expiresAtMs = Date.now() + 4 * 3600_000;
  const payload = `${params.sessionId}:${params.hookToken}:${expiresAtMs}`;
  const sig = createHmac("sha256", EPHEMERAL_SIGNING_SECRET).update(payload).digest("base64url");
  return {
    token: `bga.${expiresAtMs}.${sig}`,
    source: "hmac_session",
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function verifyApprovalCredential(params: {
  credential: string;
  sessionId: string;
  hookToken: string;
}): boolean {
  if (!params.credential.startsWith("bga.")) return false;
  const parts = params.credential.split(".");
  if (parts.length !== 3) return false;
  const expiresAtMs = Number(parts[1]);
  if (!Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) return false;
  const payload = `${params.sessionId}:${params.hookToken}:${expiresAtMs}`;
  const expected = createHmac("sha256", EPHEMERAL_SIGNING_SECRET).update(payload).digest("base64url");
  const a = Buffer.from(parts[2] ?? "", "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
