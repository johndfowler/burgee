/* A user's mistake (a missing file, a folder where a file goes, no permission) in one plain line, never a stack trace or
   a raw errno message. Anything else keeps its own message. Loads nothing else, so --help and errors stay fast. */
const WHY: Record<string, string> = {
  ENOENT: "no such file", EISDIR: "that is a folder, not a file", EACCES: "permission denied", EPERM: "permission denied",
  ENOTDIR: "a part of the path is not a folder", EMFILE: "too many open files",
};
export function fileErrorText(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  const why = err?.code ? WHY[err.code] : undefined;
  if (why && err.path) return `cannot read ${err.path} (${why})`;
  return err?.message ?? String(e);
}
