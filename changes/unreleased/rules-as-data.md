---
section: Changed
---
- **burgee's built-in rules now live in a data file.** What each signal scores, its reason text and ATT&CK IDs, the named patterns and word lists the mapping reads, and the opening-word rules moved from `packages/core/src/mapping.ts` into `packages/core/pennants/base.json` (the base set), with a published schema, `pennant.schema.json`. The set is checked before use and the core does not load on a fault. No answer changed: every drill step, mutation variant, and held-out case scores as before, and the golden snapshot is byte-identical. This is the first step toward Pennants, signed update packs that can only add or raise rules; nothing loads a Pennant yet. See docs/design.md, "Rules as data".
