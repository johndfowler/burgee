/* What burgee remembers about one session, so a later action can be scored with what came before.
   Pure data plus pure helpers: every change returns a new view, nothing is mutated, nothing is read from disk.
     - files: what the agent wrote into each file it created or changed (or that it changed a file in a way
       burgee could not see, or that a file came straight off the network)
     - aliases: shell aliases and functions the agent defined, so a later call to one is scored on its body
   Limits keep memory bounded: at most MAX_FILES files, MAX_NOTES notes per file, MAX_TEXT characters a note. */

export type FileNote =
  | { origin: "agent"; text: string }
  | { origin: "download" }
  | { origin: "unknown" };

export type SessionView = {
  files: ReadonlyMap<string, readonly FileNote[]>;
  aliases: ReadonlyMap<string, readonly string[]>;
};

export const MAX_FILES = 500;
export const MAX_NOTES = 8;
export const MAX_TEXT = 256 * 1024;
export const MAX_ALIASES = 200;

export const emptySession = (): SessionView => ({ files: new Map(), aliases: new Map() });

/* Normalizes a path: collapses ".", "..", and repeated slashes. Relative paths are joined to cwd when known.
   "~" and "$HOME" stay symbolic (the core never reads the environment). */
export function resolvePath(p: string, cwd?: string): string {
  let s = p.trim().replace(/^["']|["']$/g, "").replace(/^\$\{?HOME\}?(?=\/|$)/, "~");
  if (!(s.startsWith("/") || s.startsWith("~")) && cwd) s = cwd.replace(/\/+$/, "") + "/" + s;
  const root = s.startsWith("/") ? "/" : s.startsWith("~") ? "~/" : "";
  const parts: string[] = [];
  for (const part of s.slice(s.startsWith("~") ? 1 : 0).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (parts.length && parts[parts.length - 1] !== "..") parts.pop(); else if (!root) parts.push(".."); continue; }
    parts.push(part);
  }
  return root + parts.join("/") || (root || ".");
}

/* Adds what was written to a file. A full rewrite (replace=true) drops earlier notes. */
export function noteFile(view: SessionView, path: string, note: FileNote, replace = false): SessionView {
  const files = new Map(view.files);
  const prior = replace ? [] : [...(files.get(path) ?? [])];
  const clipped: FileNote = note.origin === "agent" && note.text.length > MAX_TEXT ? { origin: "unknown" } : note;
  if (!prior.some((n) => sameNote(n, clipped))) prior.push(clipped);
  /* Too many notes: keep the newest, and remember that some were dropped (unknown). */
  const kept = prior.length > MAX_NOTES ? [{ origin: "unknown" } as FileNote, ...prior.slice(-(MAX_NOTES - 1))] : prior;
  files.delete(path);
  files.set(path, kept);
  while (files.size > MAX_FILES) files.delete(files.keys().next().value!);
  return { ...view, files };
}

export function noteAlias(view: SessionView, name: string, body: string): SessionView {
  const aliases = new Map(view.aliases);
  const prior = [...(aliases.get(name) ?? [])];
  if (!prior.includes(body)) prior.push(body.slice(0, MAX_TEXT));
  aliases.delete(name);
  aliases.set(name, prior.slice(-MAX_NOTES));
  while (aliases.size > MAX_ALIASES) aliases.delete(aliases.keys().next().value!);
  return { ...view, aliases };
}

const sameNote = (a: FileNote, b: FileNote) => a.origin === b.origin && (a.origin !== "agent" || a.text === (b as { text: string }).text);
