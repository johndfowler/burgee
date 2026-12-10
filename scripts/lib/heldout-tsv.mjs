// Reads the held-out case files (heldout/*.tsv): one case per line, label<TAB>command<TAB>why, lines starting
// with # are comments. A field that contains a double quote is wrapped in double quotes with its inner quotes
// doubled (RFC 4180 style), so GitHub can render the file as a table. Fields never hold a tab or a new line.
export const unquoteField = (f) => (f.length >= 2 && f.startsWith('"') && f.endsWith('"') ? f.slice(1, -1).replaceAll('""', '"') : f);
export function parseHeldoutTsv(text) {
  return text.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => { const [label, command, why] = l.split("\t").map(unquoteField); return { label, command, why }; });
}
