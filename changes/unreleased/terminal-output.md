---
section: Changed
---
- **Terminal output reads cleanly at 80 columns.** One glyph and one color per verb in every output (`✓ RUNS`, `? ASKS YOU`, `✗ REFUSED`; 16-color safe on dark and light backgrounds, plain with `NO_COLOR` or when piped). Decision notes fit 80 columns: the ATT&CK and "why" rows wrap under their label, and the trailing codes drop the reason code when it only repeats the tier (`deny · budget 2/100`; a reason such as `budget_exhausted` still shows). Hook refusals give the reason before the codes (`burgee refused this step (tier 3). Why: ... Signals: ...`).
- **`burgee drill` on a terminal prints one line per case and a one-line summary.** A missed case still prints its full block. Piped, with `NO_COLOR`, or with `--no-color`, it prints the full record, byte for byte as `pnpm drill`; `--verbose` prints every step either way.
- **`--help` is 34 lines.** The long form (every option, the self-check, plans, colors, exit codes) moved to [docs/cli.md](docs/cli.md).
- **`drill --check`, `replay`, and `--verify-ledger` fit 80 columns** and use the same glyphs; the ledger and anchor checks put the verdict first, then the file, key, and head on their own rows.
- **No stack traces for user errors.** A mistyped option (`burgee --bogus`) or a missing file (`burgee replay missing.jsonl`, `burgee --verify-ledger missing.jsonl`) prints one plain line and exits 2.
- Wording and format only: no signal, score, or tier changed (golden: only the scripted demo and its cast moved).
