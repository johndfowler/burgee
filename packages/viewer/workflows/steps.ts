import { resolveAllowAlwaysMode, type AllowAlwaysMode } from "@/flags";

export async function readAllowAlwaysMode(): Promise<AllowAlwaysMode> {
  "use step";
  return await resolveAllowAlwaysMode();
}
