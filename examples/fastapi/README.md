# burgee FastAPI Example

> **Example integration** (`example` role in [`../../COVERAGE.md`](../../COVERAGE.md)).

This Python 3.12 FastAPI application mirrors `@johndfowler/burgee-core`'s deterministic blast-radius model, strictly rejects any free-text `command` or `path` key with HTTP `422`, and optionally merges a remote `score_action` response using `max(local_tier, remote_tier)` so a remote signal can never make a decision looser.

## Run locally

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m pytest -q
```
