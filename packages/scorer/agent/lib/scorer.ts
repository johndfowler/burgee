/* Blast-radius scorer: re-exported from @johndfowler/burgee/core so the MCP server
   and the local burgee gate can never drift apart. */
export {
  SOURCE_URL,
  AUTHOR,
  FACTORS,
  TIERS,
  RULES,
  ID,
  PURPLE,
  techniqueUrl,
  score,
} from "@johndfowler/burgee/core";
export type { FactorKey, Answers } from "@johndfowler/burgee/core";
