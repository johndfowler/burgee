/* WCAG 2.2 SC 1.4.3 (contrast, minimum): every color burgee prints reaches 4.5:1 against the background it is meant for,
   computed on xterm's default 16-color palette with a black (dark) and a white (light) background.
   The "unknown" palette must pass on both. Relative luminance and contrast ratio as WCAG 2.2 defines them. */
import { describe, expect, it } from "vitest";
import { PALETTES, formatDecision, formatStatus, terminalTheme, colorOn, type Theme } from "../src/status.js";

/* xterm's default colors 0-15 (XTerm-col.ad / charproc.c). */
const XTERM = [
  "000000", "cd0000", "00cd00", "cdcd00", "0000ee", "cd00cd", "00cdcd", "e5e5e5",
  "7f7f7f", "ff0000", "00ff00", "ffff00", "5c5cff", "ff00ff", "00ffff", "ffffff",
];
/* The standard dark and light terminal: background, and the default foreground drawn on it. */
const BACKGROUNDS = { dark: { bg: "000000", fg: "ffffff" }, light: { bg: "ffffff", fg: "000000" } } as const;

const channel = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = (hex: string) => {
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(hex.slice(i, i + 2), 16)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/* The foreground colors an SGR parameter list can draw on xterm. Bold with a color 30-37 may be drawn as the bright
   color (xterm's boldColors, on by default), so both count. Dim (2) has no fixed color, so it is refused outright. */
function foregrounds(params: string, defaultFg: string): string[] {
  const ps = params ? params.split(";").map(Number) : [];
  expect(ps, `SGR ${params}: no dim, no background, no 256-color or RGB`).not.toContain(2);
  for (const p of ps) expect(p === 1 || (p >= 30 && p <= 37) || (p >= 90 && p <= 97), `SGR parameter ${p} in "${params}"`).toBe(true);
  const fg = ps.find((p) => (p >= 30 && p <= 37) || (p >= 90 && p <= 97));
  if (fg === undefined) return [defaultFg];
  const normal = fg >= 90 ? XTERM[fg - 90 + 8]! : XTERM[fg - 30]!;
  return ps.includes(1) && fg < 90 ? [normal, XTERM[fg - 30 + 8]!] : [normal];
}

const NEEDED = 4.5;
const checks: Array<[Theme, keyof typeof BACKGROUNDS]> = [["dark", "dark"], ["light", "light"], ["unknown", "dark"], ["unknown", "light"]];

describe("contrast: WCAG 2.2 SC 1.4.3, 4.5:1 on xterm's default palette", () => {
  it("the contrast math matches WCAG's known values", () => {
    expect(contrast("000000", "ffffff")).toBeCloseTo(21, 5);
    expect(contrast("777777", "ffffff")).toBeCloseTo(4.48, 2);
    expect(contrast("cd0000", "000000")).toBeLessThan(NEEDED); /* red 31 on black: why dark uses 91 */
    expect(contrast("00cd00", "ffffff")).toBeLessThan(NEEDED); /* green 32 on white: why light has no green */
  });

  for (const [theme, bgName] of checks) {
    const { bg, fg } = BACKGROUNDS[bgName];
    it(`${theme} palette on a ${bgName} background: every role reaches ${NEEDED}:1`, () => {
      for (const [role, params] of Object.entries(PALETTES[theme])) {
        for (const color of foregrounds(params, fg)) {
          const ratio = contrast(color, bg);
          expect(ratio, `${theme}/${role} (SGR "${params}", #${color} on #${bg}) is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(NEEDED);
        }
      }
    });
  }

  it("every escape the decision note and status line print comes from the palette for that theme", () => {
    const note = { tool: "shell", kind: "execute", tier: 3 as const, decision: "deny" as const, reason: "tier_3" as const, spent: 2, cap: 100, signals: ["remote_code" as const], attack: ["T1105", "T1059"] };
    for (const theme of ["dark", "light", "unknown"] as const) {
      const allowed = new Set([...Object.values(PALETTES[theme]).filter(Boolean), "0"]);
      const text = formatDecision(note, true, { theme }) + formatDecision({ ...note, decision: "forward", tier: 2 }, true, { theme })
        + formatDecision({ ...note, decision: "allow", tier: 1 }, true, { theme }) + formatStatus("standard", { ran: 1, waiting: 1, blocked: 1 }, true, theme);
      for (const m of text.matchAll(/\x1b\[([0-9;]*)m/g)) expect(allowed.has(m[1]!), `${theme}: SGR "${m[1]}"`).toBe(true);
    }
  });

  it("the theme comes from BURGEE_THEME, then COLORFGBG, else unknown", () => {
    expect(terminalTheme({})).toBe("unknown");
    expect(terminalTheme({ BURGEE_THEME: "light" })).toBe("light");
    expect(terminalTheme({ BURGEE_THEME: "DARK", COLORFGBG: "0;15" })).toBe("dark");
    expect(terminalTheme({ COLORFGBG: "0;15" })).toBe("light");
    expect(terminalTheme({ COLORFGBG: "0;default;7" })).toBe("light");
    expect(terminalTheme({ COLORFGBG: "15;0" })).toBe("dark");
    expect(terminalTheme({ COLORFGBG: "15;8" })).toBe("dark");
    expect(terminalTheme({ COLORFGBG: "0;4" })).toBe("unknown");
    expect(terminalTheme({ COLORFGBG: "garbage" })).toBe("unknown");
    expect(terminalTheme({ BURGEE_THEME: "solarized" })).toBe("unknown");
  });

  it("colors: off with NO_COLOR or --no-color whatever else is set; otherwise on for a terminal or FORCE_COLOR", () => {
    expect(colorOn({ tty: true, env: {} })).toBe(true);
    expect(colorOn({ tty: false, env: {} })).toBe(false);
    expect(colorOn({ tty: false, env: { FORCE_COLOR: "1" } })).toBe(true);
    expect(colorOn({ tty: false, env: { FORCE_COLOR: "0" } })).toBe(false);
    expect(colorOn({ tty: false, env: { FORCE_COLOR: "false" } })).toBe(false);
    expect(colorOn({ tty: false, env: { FORCE_COLOR: "" } })).toBe(false);
    expect(colorOn({ tty: true, env: { NO_COLOR: "1" } })).toBe(false);
    expect(colorOn({ tty: true, env: { NO_COLOR: "1", FORCE_COLOR: "1" } })).toBe(false);
    expect(colorOn({ tty: true, env: {}, noColorFlag: true })).toBe(false);
    expect(colorOn({ tty: true, env: { FORCE_COLOR: "3" }, noColorFlag: true })).toBe(false);
    expect(colorOn({ tty: true, env: { NO_COLOR: "" } })).toBe(true);
  });
});
