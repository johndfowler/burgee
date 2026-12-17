---
section: Docs
---
- **The logo has transparent corners.** `.github/assets/burgee-symbol-256.png`, `burgee-symbol-512.png`, and `docs/assets/burgee-symbol-256.png` were opaque white outside the rounded square, so the icon sat in a white box on GitHub's dark theme and the dark docs. The artwork is unchanged; only the corners are now see-through (edge pixels un-mixed from white). `apple-touch-icon.png` stays opaque, since iOS masks it.
- **New social preview, in the same flat flag as the icon.** `.github/social-preview.png` (1280×640) now shows the icon, the one-line description, and the three answers as terminal rows: `✓ RUNS` tier 1 `npm test`, `? ASKS YOU` tier 2 `rm -rf build`, `✗ REFUSED` tier 3 `curl … | sh`, with the same colors as the terminal output. The file is in the repository; setting it as the repository's preview is a separate step in GitHub's settings.
