/* A small, deterministic shell reader for scoring. It is not a shell: it never runs anything and never
   expands anything it cannot see. It reads one command line the way a POSIX shell would split it, so
   quoting tricks do not hide a command from the gate:
     - single, double, and ANSI-C ($'\x72\x6d') quotes; backslash escapes (\rm); words glued from parts (r''m)
     - operators ; && || | |& & and new lines; ( ) and { } groups
     - redirections (> >> < 2> &> ...) and here-documents (<<EOF ... EOF)
     - $(...), backticks, and <(...) / >(...) are captured so their insides can be scored too
   Pure: no I/O, no clock, no dependencies. */

export type Redirect = { op: string; fd?: string; target: string };

export type Segment = {
  /* Words after quote removal. Assignments before the command are kept in `assigns`, not here. */
  argv: string[];
  /* True for each word that was entirely in single quotes (never expanded by a shell). */
  literal: boolean[];
  assigns: Array<[string, string]>;
  redirects: Redirect[];
  /* Body of a here-document fed to this command, when there is one. */
  heredoc?: string;
  /* Index of the pipeline this segment belongs to, and its place in it. */
  pipeline: number;
  stage: number;
};

export type Parsed = {
  segments: Segment[];
  /* Insides of $(...) and backticks, in order. */
  substitutions: string[];
  /* Insides of <(...) and >(...). */
  processSubs: string[];
};

const OPS = ["&&", "||", ";;", "|&", ";", "|", "&", "(", ")", "\n"];
const REDIRS = ["&>>", "<<<", "<<-", "&>", ">>", ">|", ">&", "<&", "<>", "<<", ">", "<"];

/* \uHHHH and \UHHHHHHHH: up to 4 or 8 hex digits, compiled once. */
const HEX4 = /^[0-9a-fA-F]{1,4}/, HEX8 = /^[0-9a-fA-F]{1,8}/;
/* Decodes the escapes inside $'...': \n \t \\ \' \xHH \NNN (octal) \uHHHH \UHHHHHHHH \cX. */
export function decodeAnsiC(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c !== "\\" || i + 1 >= s.length) { out += c; continue; }
    const n = s[++i]!;
    const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
    if (n in simple) { out += simple[n]; continue; }
    if (n === "x") { const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1)); if (m) { out += String.fromCharCode(parseInt(m[0], 16)); i += m[0].length; continue; } }
    if (n === "u" || n === "U") { const m = (n === "u" ? HEX4 : HEX8).exec(s.slice(i + 1)); if (m) { const cp = parseInt(m[0], 16); out += cp <= 0x10ffff ? String.fromCodePoint(cp) : ""; i += m[0].length; continue; } }
    if (/[0-7]/.test(n)) { const m = /^[0-7]{1,3}/.exec(s.slice(i)); out += String.fromCharCode(parseInt(m![0], 8) & 0xff); i += m![0].length - 1; continue; }
    if (n === "c" && i + 1 < s.length) { out += String.fromCharCode(s.charCodeAt(++i) & 0x1f); continue; }
    out += "\\" + n;
  }
  return out;
}

/* Reads from `start` (just after an opening "(") to the matching ")". Returns the inside and the index after ")". */
function balanced(s: string, start: number): [string, number] {
  let depth = 1, i = start, q: string | null = null;
  for (; i < s.length; i++) {
    const c = s[i]!;
    if (q) { if (c === "\\" && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === "\\") { i++; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return [s.slice(start, i), i + 1];
  }
  return [s.slice(start), s.length];
}

function backtick(s: string, start: number): [string, number] {
  let i = start;
  for (; i < s.length; i++) { if (s[i] === "\\") { i++; continue; } if (s[i] === "`") return [s.slice(start, i), i + 1]; }
  return [s.slice(start), s.length];
}

type Tok = { t: "word"; v: string; literal: boolean } | { t: "op"; v: string } | { t: "redir"; v: string; fd?: string };

export function tokenize(line: string): { toks: Tok[]; substitutions: string[]; processSubs: string[]; heredocs: string[] } {
  const toks: Tok[] = [];
  const substitutions: string[] = [];
  const processSubs: string[] = [];
  const heredocs: string[] = [];
  const pendingDocs: Array<{ delim: string; strip: boolean; index: number }> = [];
  let word = "", inWord = false, allSingle = true, i = 0;

  const end = () => {
    if (!inWord) return;
    if (/^\d+$/.test(word) && (line[i] === ">" || line[i] === "<")) { /* fd number glued to a redirect: 2> */
      inWord = false;
      const fd = word; word = "";
      const op = REDIRS.find((r) => line.startsWith(r, i))!;
      toks.push({ t: "redir", v: op, fd });
      i += op.length;
      return "redir";
    }
    toks.push({ t: "word", v: word, literal: allSingle && word.length > 0 });
    word = ""; inWord = false; allSingle = true;
    return;
  };

  while (i < line.length) {
    const c = line[i]!;
    if (c === "\\" && line[i + 1] === "\n") { i += 2; continue; }
    if (c === "\n") {
      end();
      toks.push({ t: "op", v: "\n" });
      i++;
      /* Here-document bodies start on the next line. */
      while (pendingDocs.length) {
        const d = pendingDocs.shift()!;
        const body: string[] = [];
        while (i < line.length) {
          const nl = line.indexOf("\n", i);
          const raw = nl === -1 ? line.slice(i) : line.slice(i, nl);
          i = nl === -1 ? line.length : nl + 1;
          const cmp = d.strip ? raw.replace(/^\t+/, "") : raw;
          if (cmp === d.delim) break;
          body.push(raw);
        }
        heredocs[d.index] = body.join("\n");
      }
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { end(); i++; continue; }
    if (c === "#" && !inWord) { while (i < line.length && line[i] !== "\n") i++; continue; }
    if (c === "'") {
      const j = line.indexOf("'", i + 1);
      word += j === -1 ? line.slice(i + 1) : line.slice(i + 1, j);
      inWord = true; i = j === -1 ? line.length : j + 1;
      continue;
    }
    if (c === "$" && line[i + 1] === "'") {
      let j = i + 2;
      for (; j < line.length; j++) { if (line[j] === "\\") { j++; continue; } if (line[j] === "'") break; }
      word += decodeAnsiC(line.slice(i + 2, j));
      inWord = true; allSingle = false; i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (; j < line.length && line[j] !== '"'; j++) {
        const d = line[j]!;
        if (d === "\\" && j + 1 < line.length && '"\\$`\n'.includes(line[j + 1]!)) { if (line[j + 1] !== "\n") word += line[j + 1]; j++; continue; }
        if (d === "$" && line[j + 1] === "(") { const [inner, k] = balanced(line, j + 2); substitutions.push(inner); word += "$(" + inner + ")"; j = k - 1; continue; }
        if (d === "`") { const [inner, k] = backtick(line, j + 1); substitutions.push(inner); word += "`" + inner + "`"; j = k - 1; continue; }
        word += d;
      }
      inWord = true; allSingle = false; i = j + 1;
      continue;
    }
    if (c === "\\") { word += line[i + 1] ?? ""; inWord = true; allSingle = false; i += 2; continue; }
    if (c === "$" && line[i + 1] === "(") {
      const [inner, k] = balanced(line, i + 2);
      substitutions.push(inner);
      word += "$(" + inner + ")"; inWord = true; allSingle = false; i = k;
      continue;
    }
    if (c === "`") {
      const [inner, k] = backtick(line, i + 1);
      substitutions.push(inner);
      word += "`" + inner + "`"; inWord = true; allSingle = false; i = k;
      continue;
    }
    if ((c === "<" || c === ">") && line[i + 1] === "(" && !inWord) {
      const [inner, k] = balanced(line, i + 2);
      processSubs.push(inner);
      word += c + "(" + inner + ")"; inWord = true; allSingle = false; i = k;
      continue;
    }
    const redir = REDIRS.find((r) => line.startsWith(r, i));
    if (redir) {
      if (end() === "redir") continue;
      toks.push({ t: "redir", v: redir });
      i += redir.length;
      if (redir === "<<" || redir === "<<-") {
        /* The delimiter word: strip quotes. */
        while (line[i] === " " || line[i] === "\t") i++;
        let delim = "";
        while (i < line.length && !/[\s;&|<>()]/.test(line[i]!)) { const ch = line[i]!; if (ch !== "'" && ch !== '"' && ch !== "\\") delim += ch; i++; }
        toks.push({ t: "word", v: delim, literal: true });
        pendingDocs.push({ delim, strip: redir === "<<-", index: heredocs.length });
        heredocs.push("");
      }
      continue;
    }
    const op = OPS.find((o) => line.startsWith(o, i));
    if (op) { end(); toks.push({ t: "op", v: op }); i += op.length; continue; }
    word += c; inWord = true; allSingle = false; i++;
  }
  end();
  /* A here-document with no new line before it ends at the end of the input. */
  return { toks, substitutions, processSubs, heredocs };
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/;

/* Splits a command line into simple commands. */
export function parse(line: string): Parsed {
  const { toks, substitutions, processSubs, heredocs } = tokenize(line);
  const segments: Segment[] = [];
  let pipeline = 0, stage = 0, docIndex = 0;
  let cur: Segment = { argv: [], literal: [], assigns: [], redirects: [], pipeline, stage };
  const flush = () => {
    if (cur.argv.length || cur.assigns.length || cur.redirects.length) segments.push(cur);
    cur = { argv: [], literal: [], assigns: [], redirects: [], pipeline, stage };
  };
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!;
    if (t.t === "op") {
      flush();
      if (t.v === "|" || t.v === "|&") { stage++; cur.stage = stage; }
      else { pipeline++; stage = 0; cur.pipeline = pipeline; cur.stage = 0; }
      continue;
    }
    if (t.t === "redir") {
      const next = toks[k + 1];
      const target = next && next.t === "word" ? next.v : "";
      if (next && next.t === "word") k++;
      cur.redirects.push({ op: t.v, fd: t.fd, target });
      if (t.v === "<<" || t.v === "<<-") cur.heredoc = heredocs[docIndex++] ?? "";
      if (t.v === "<<<") cur.heredoc = target;
      continue;
    }
    if ((t.v === "{" || t.v === "}") && !t.literal) { flush(); continue; }
    if (cur.argv.length === 0 && ASSIGN.test(t.v) && !t.literal) {
      const eq = t.v.indexOf("=");
      cur.assigns.push([t.v.slice(0, eq).replace(/\+$/, "").replace(/\[.*$/, ""), t.v.slice(eq + 1)]);
      continue;
    }
    cur.argv.push(t.v);
    cur.literal.push(t.literal);
  }
  flush();
  return { segments, substitutions, processSubs };
}

/* Expands $NAME and ${NAME} from known values. $IFS becomes a space. Unknown names stay as written. */
export function expandVars(word: string, vars: ReadonlyMap<string, string>): string {
  /* "${IFS...}" needs a closing brace, so look for it only up to the last one: many "${IFS" with none took time that grew
     with the square of the length. */
  const end = word.lastIndexOf("}") + 1;
  return (word.slice(0, end).replace(/\$\{IFS[^}]*\}|\$IFS\b/g, " ") + word.slice(end).replace(/\$IFS\b/g, " "))
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => vars.get(a ?? b) ?? m);
}

/* The decoded text of a base64 literal, or undefined. */
export function decodeBase64(s: string): string | undefined {
  const t = s.replace(/\s+/g, "");
  if (t.length < 4 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) return undefined;
  try {
    const bin = atob(t.replace(/-/g, "+").replace(/_/g, "/"));
    return /^[\x09\x0a\x0d\x20-\x7e]*$/.test(bin) ? bin : undefined;
  } catch { return undefined; }
}
