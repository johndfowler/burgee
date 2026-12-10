// Reads the held-out case files (heldout/*.tsv) in a shape GitHub can render as a table: a header row
// (label<TAB>command<TAB>why), then one case per line. Lines starting with # are comments, padded with two tabs
// to three columns. A field that contains a double quote is wrapped in double quotes with its inner quotes
// doubled (RFC 4180 style). Fields never hold a tab or a new line.
export const HEADER = "label\tcommand\twhy";
export const unquoteField = (f) => (f.length >= 2 && f.startsWith('"') && f.endsWith('"') ? f.slice(1, -1).replaceAll('""', '"') : f);
export function parseHeldoutTsv(text) {
  return text.split("\n").filter((l) => l && !l.startsWith("#") && l !== HEADER).map((l) => { const [label, command, why] = l.split("\t").map(unquoteField); return { label, command, why }; });
}
