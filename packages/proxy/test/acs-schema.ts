/* A minimal JSON Schema (draft 2020-12) checker for the vendored ACS schemas, for tests only. The repository has no JSON
   Schema validator among its dependencies, and this command adds none. It covers the keywords the vendored files use:
   $ref (in-file #/$defs/... and sibling files), type, const, enum, required, properties, additionalProperties,
   items, minItems, uniqueItems, minLength, maxLength, minimum, maximum, pattern, oneOf, allOf, if/then, not, and the
   formats uuid, date-time, and uri (shape only). Unknown keywords are ignored, as the schemas' own descriptions say. */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SCHEMA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/acs/schema/v0.1.0");
type S = Record<string, unknown> | boolean;
const cache = new Map<string, S>();
const load = (file: string): S => {
  const abs = resolve(file);
  if (!cache.has(abs)) cache.set(abs, JSON.parse(readFileSync(abs, "utf8")) as S);
  return cache.get(abs)!;
};

const FORMATS: Record<string, RegExp> = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  "date-time": /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/,
  uri: /^[a-z][a-z0-9+.-]*:/i,
};
const typeOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v);
const typeOk = (v: unknown, t: string) => t === typeOf(v) || (t === "number" && typeOf(v) === "integer");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function resolveRef(ref: string, file: string, root: S): { schema: S; file: string; root: S } {
  const [path, frag] = ref.split("#");
  const f = path ? join(dirname(file), path) : file;
  const r = path ? load(f) : root;
  let s: unknown = r;
  if (frag) for (const part of frag.split("/").filter(Boolean)) s = (s as Record<string, unknown>)[part];
  if (s === undefined) throw new Error(`unresolved $ref ${ref} in ${file}`);
  return { schema: s as S, file: f, root: r };
}

export function check(v: unknown, schema: S, file: string, root: S = schema, at = "$"): string[] {
  if (schema === true) return [];
  if (schema === false) return [`${at}: no value allowed`];
  const s = schema as Record<string, unknown>;
  const errs: string[] = [];
  if (typeof s.$ref === "string") { const r = resolveRef(s.$ref, file, root); errs.push(...check(v, r.schema, r.file, r.root, at)); }
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
    if (!types.some((t) => typeOk(v, t))) return [...errs, `${at}: type ${typeOf(v)}, want ${types.join("|")}`];
  }
  if ("const" in s && !same(v, s.const)) errs.push(`${at}: not const ${JSON.stringify(s.const)}`);
  if (Array.isArray(s.enum) && !s.enum.some((e) => same(e, v))) errs.push(`${at}: not in enum`);
  if (typeof v === "string") {
    if (typeof s.minLength === "number" && [...v].length < s.minLength) errs.push(`${at}: shorter than ${s.minLength}`);
    if (typeof s.maxLength === "number" && [...v].length > s.maxLength) errs.push(`${at}: longer than ${s.maxLength}`);
    if (typeof s.pattern === "string" && !new RegExp(s.pattern, "u").test(v)) errs.push(`${at}: does not match ${s.pattern}`);
    if (typeof s.format === "string" && FORMATS[s.format] && !FORMATS[s.format]!.test(v)) errs.push(`${at}: not a ${s.format}`);
  }
  if (typeof v === "number") {
    if (typeof s.minimum === "number" && v < s.minimum) errs.push(`${at}: below ${s.minimum}`);
    if (typeof s.maximum === "number" && v > s.maximum) errs.push(`${at}: above ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === "number" && v.length < s.minItems) errs.push(`${at}: fewer than ${s.minItems} items`);
    if (s.uniqueItems === true && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) errs.push(`${at}: items not unique`);
    if (s.items !== undefined) v.forEach((x, i) => errs.push(...check(x, s.items as S, file, root, `${at}[${i}]`)));
  }
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (Array.isArray(s.required)) for (const k of s.required as string[]) if (!(k in o)) errs.push(`${at}: missing ${k}`);
    const props = (s.properties ?? {}) as Record<string, S>;
    for (const [k, x] of Object.entries(o)) {
      if (k in props) errs.push(...check(x, props[k]!, file, root, `${at}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${at}: unknown member ${k}`);
      else if (s.additionalProperties && typeof s.additionalProperties === "object") errs.push(...check(x, s.additionalProperties as S, file, root, `${at}.${k}`));
    }
  }
  if (Array.isArray(s.allOf)) for (const sub of s.allOf as S[]) errs.push(...check(v, sub, file, root, at));
  if (Array.isArray(s.oneOf)) {
    const passing = (s.oneOf as S[]).filter((sub) => check(v, sub, file, root, at).length === 0).length;
    if (passing !== 1) errs.push(`${at}: matches ${passing} of oneOf, want exactly 1`);
  }
  if (s.not !== undefined && check(v, s.not as S, file, root, at).length === 0) errs.push(`${at}: matches "not"`);
  if (s.if !== undefined && check(v, s.if as S, file, root, at).length === 0 && s.then !== undefined) errs.push(...check(v, s.then as S, file, root, at));
  return errs;
}

/* Check v against a vendored file, or one of its $defs ("handshake.json#/$defs/ClientHello"). */
export function validate(v: unknown, ref: string): string[] {
  const [file, frag] = ref.split("#");
  const path = join(SCHEMA_DIR, file!);
  const root = load(path);
  const target = frag ? resolveRef("#" + frag, path, root).schema : root;
  return check(v, target, path, root);
}
