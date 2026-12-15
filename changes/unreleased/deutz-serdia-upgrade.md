---
section: Read before you upgrade
---
- **Windows credential-discovery commands are refused (tier 2, or tier 1 with a routine entry, to tier 3).** `cmdkey /list`, `vaultcmd /list…`, reading or searching a browser's `Login Data`, `Web Data`, `Local State`, or profile `Cookies` file, `reg query` or `Get-ItemProperty` of PuTTY or WinSCP session keys, and reading FileZilla's `sitemanager.xml` / `recentservers.xml` or mRemoteNG's `confCons.xml` are now `secrets`. A `routineCommands` entry for `reg query`, `findstr`, `type`, or `cmdkey` no longer covers them.
