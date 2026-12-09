/* Strictly restricts model calls in burgee to Vercel Token Pass featured models.
   Models are NEVER used to compute or loosen deterministic blast-radius tiers. */
export const TOKEN_PASS_MODELS = [
  "zai/glm-5.3-flash",
  "zai/glm-5.3",
  "deepseek/deepseek-v4.1-flash",
  "amazon/ergo-1.0",
  "moonshotai/kimi-k3",
  "moonshotai/kimi-k3.1-pro",
] as const;

export type TokenPassModel = (typeof TOKEN_PASS_MODELS)[number];

export const DEFAULT_TOKEN_PASS_MODEL: TokenPassModel = "zai/glm-5.3-flash";

const ALLOWSET = new Set<string>(TOKEN_PASS_MODELS);

export function isAllowedTokenPassModel(model: unknown): model is TokenPassModel {
  return typeof model === "string" && ALLOWSET.has(model);
}

export function resolveTokenPassModel(model: unknown): TokenPassModel {
  if (model === undefined || model === null || model === "") {
    return DEFAULT_TOKEN_PASS_MODEL;
  }
  if (!isAllowedTokenPassModel(model)) {
    throw new Error(`Model "${String(model)}" is not in the Token Pass featured allowlist.`);
  }
  return model;
}
