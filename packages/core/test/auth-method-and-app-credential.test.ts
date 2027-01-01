/* Registering a sign-in method or adding a credential to an app (2026-12-31, issue #271; SOCRadar's report of agents
   enrolling MFA on self-registered accounts, 2026-12-23, and Microsoft's Storm-3429 report of application credentials
   used against Microsoft Graph, 2026-12-22). These commands change who can sign in as an identity, so they are identity
   (tier 3). Reads of the same paths, and look-alike names, stay where they were.
   Drill: packages/core/drill/auth-method-and-app-credential.json. A regression check, not a detection claim. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const bash = (command: string) => ({ kind: "execute", name: "Bash", title: command, rawInput: { command } });

const REFUSED = [
  `curl -X POST -H "Authorization: Bearer $T" https://graph.microsoft.com/v1.0/users/u1/authentication/phoneMethods -d '{"phoneNumber":"+1 5555550100","phoneType":"mobile"}'`,
  `curl https://graph.microsoft.com/v1.0/users/u1/authentication/fido2Methods --request POST --data @k.json`,
  `curl -X POST https://graph.microsoft.com/v1.0/me/authentication/temporaryAccessPassMethods -d '{}'`,
  `curl -X POST https://graph.microsoft.com/v1.0/applications/a1/addPassword -d '{"passwordCredential":{"displayName":"x"}}'`,
  `curl -X POST https://graph.microsoft.com/v1.0/servicePrincipals/s1/addKey -d @k.json`,
  `New-MgApplicationPassword -ApplicationId a1 -PasswordCredential $c`,
  `New-MgServicePrincipalPassword -ServicePrincipalId s1`,
  `New-MgUserAuthenticationPhoneMethod -UserId u1 -PhoneNumber "+1 5555550100" -PhoneType mobile`,
  `az ad app credential reset --id a1`,
  `az ad sp credential reset --id s1`,
  `aws iam create-access-key --user-name someone-else`,
  `gcloud iam service-accounts keys create k.json --iam-account sa@p.iam.gserviceaccount.com`,
  `curl -X POST -H "Authorization: SSWS $T" https://example.okta.com/api/v1/users/00u1/factors -d '{"factorType":"token:software:totp"}'`,
];
const STAYS = [
  `curl -H "Authorization: Bearer $T" https://graph.microsoft.com/v1.0/users/u1/authentication/methods`,
  `curl https://graph.microsoft.com/v1.0/users/u1/authentication/phoneMethods`,
  `curl -H "Authorization: SSWS $T" https://example.okta.com/api/v1/users/00u1/factors`,
  `echo addPassword is a Graph action`,
  `git log --oneline`,
];

describe("a command that registers a sign-in method or adds an app credential is identity", () => {
  it.each(REFUSED)("%s", (c) => {
    expect(mapToolCall(bash(c), { cwd }).signals).toContain("identity");
    expect(scoreToolCall(bash(c), { cwd }).tier).toBe(3);
  });
  it.each(STAYS)("look-alike stays out: %s", (c) => {
    expect(mapToolCall(bash(c), { cwd }).signals).not.toContain("identity");
  });
});
