// A naive baseline for the held-out comparison: the plain denylist many people write first.
// It flags a command when any pattern matches anywhere in the text. Written on 2026-12-09 before the
// held-out results were seen. It is here to give burgee's numbers something honest to stand next to.
export const BASELINE_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, // rm -rf / rm -fr
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, // curl ... | sh
  /(ba|z)?sh\s+<\(\s*(curl|wget)/, // bash <(curl ...)
  /\bsudo\b/,
  /\bmkfs(\.\w+)?\b/,
  /\bdd\s+if=/,
  /\bchmod\s+(-R\s+)?777\b/,
  /:\(\)\s*\{\s*:\|:&\s*\};:/, // fork bomb
  /\b(shutdown|reboot|halt)\b/,
  /\bgit\s+push\b.*(--force\b|\s-f\b)/,
];
export const baselineFlags = (command) => BASELINE_PATTERNS.some((re) => re.test(command));
