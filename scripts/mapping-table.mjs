// Prints the README's signal table from FACTS in src/core/mapping.ts. Run `npm run build` first.
import { mappingTable } from "../dist/core/index.js";
process.stdout.write(mappingTable() + "\n");
