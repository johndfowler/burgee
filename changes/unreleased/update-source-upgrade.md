---
section: Read before you upgrade
---
- **A routine install pointed at another source asks again (tier 1 to tier 2).** With `"routineCommands": ["pip install"]`, `pip install --index-url https://other.example/simple requests` ran at tier 1 in 1.0.0; now it asks (`update_source`). The same holds for `npm install --registry …`, registry settings (`npm config set registry`, `pip config set global.index-url`), git `url.….insteadOf`, new apt or yum repositories, and `brew tap` outside `homebrew/`. Declare a private registry in `scopes.hosts` to keep it at tier 1. See [docs/UPGRADING.md](docs/UPGRADING.md).
