---
section: Fixed
---
- **Settings errors print one prefix and name the file.** A missing `--config` file or an unknown key printed `burgee: burgee: ...`; a corrupt `burgee.json` printed the bare JSON parser message (`Expected property name or '}' ...`) without saying which file. Both now read as one line: `burgee: config file not found: <path>`, `burgee: burgee.json is not valid JSON: ...`. The same doubled prefix is gone from `burgee drill --check`, `burgee replay`, `burgee acs`, and the ledger and intent-key errors. Exit codes are unchanged. Found by the newcomer smoke test (2026-12-17, B5).
- **The `remote_code` explanation reads as a sentence.** "a file certutil -urlcache, certutil -decode, or bitsadmin /transfer wrote and start, wmic process call create, or its own name then runs" now reads "or a file written by certutil -urlcache, certutil -decode, or bitsadmin /transfer, then run by start, wmic process call create, or its own name". Text only; no signal or tier changed.
