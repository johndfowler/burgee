// Prints the README's signal table from FACTS in packages/core/src/mapping.ts. Run `pnpm build` first.
import { mappingTable } from "../packages/core/dist/index.js";
process.stdout.write(mappingTable() + "\n");
