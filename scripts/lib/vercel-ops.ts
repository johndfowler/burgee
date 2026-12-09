import { Vercel } from "@vercel/sdk";

export const ALLOWED_APEX_DOMAIN = "johndfowler.com";

export type SubdomainCheck = {
  hostname: string;
  apex: string;
  valid: boolean;
};

/* Enforces the repository rule: use subdomains of johndfowler.com only; never purchase domains. */
export function validateSubdomain(hostname: string): SubdomainCheck {
  const clean = hostname.trim().toLowerCase().replace(/\.+$/, "");
  const suffix = `.${ALLOWED_APEX_DOMAIN}`;
  if (!clean.endsWith(suffix) || clean.length <= suffix.length) {
    throw new Error(`Invalid domain "${hostname}": must be a subdomain of ${ALLOWED_APEX_DOMAIN} (no apex edits or domain purchases allowed).`);
  }
  const label = clean.slice(0, -suffix.length);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(label)) {
    throw new Error(`Invalid subdomain label in "${hostname}".`);
  }
  return { hostname: clean, apex: ALLOWED_APEX_DOMAIN, valid: true };
}

export type SetupPlan = {
  dryRun: boolean;
  projects: Array<{
    name: string;
    rootDirectory: string;
    framework: "nextjs" | "other";
    webAnalytics?: boolean;
    speedInsights?: boolean;
  }>;
  flags: Array<{ slug: string; kind: "boolean" | "string" | "number"; defaultValue: unknown }>;
  domains: SubdomainCheck[];
};

export function buildSetupPlan(params: {
  dryRun: boolean;
  subdomains?: string[];
}): SetupPlan {
  const domains = (params.subdomains ?? [`burgee-preview.${ALLOWED_APEX_DOMAIN}`]).map(validateSubdomain);
  return {
    dryRun: params.dryRun,
    projects: [
      {
        name: "burgee-viewer",
        rootDirectory: "packages/viewer",
        framework: "nextjs",
        webAnalytics: true,
        speedInsights: true,
      },
      { name: "burgee-scorer", rootDirectory: "packages/scorer", framework: "other" },
    ],
    flags: [
      { slug: "remote-scorer", kind: "boolean", defaultValue: false },
      { slug: "allow-always-mode", kind: "string", defaultValue: "downgrade_to_once" },
      { slug: "session-budget-cap", kind: "number", defaultValue: 100 },
    ],
    domains,
  };
}

export async function runVercelSetup(params: {
  token?: string;
  teamId?: string;
  dryRun?: boolean;
  subdomains?: string[];
}): Promise<{ plan: SetupPlan; projectsFound?: string[] }> {
  const dryRun = params.dryRun ?? true;
  const plan = buildSetupPlan({ dryRun, subdomains: params.subdomains });

  if (dryRun) {
    return { plan };
  }
  if (!params.token) {
    throw new Error("VERCEL_TOKEN is required when running without --dry-run.");
  }

  const vercel = new Vercel({ bearerToken: params.token });
  const existing = await vercel.projects.getProjects({ teamId: params.teamId });
  const list = Array.isArray(existing) ? existing : existing.projects;
  const names = list.map((p) => p.name);
  return { plan, projectsFound: names };
}
