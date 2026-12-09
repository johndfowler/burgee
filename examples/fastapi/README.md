# burgee FastAPI Example

> **Example integration** (`example` role in [`../../COVERAGE.md`](../../COVERAGE.md)).

This Python 3.12 FastAPI application mirrors `@johndfowler/burgee-core`'s deterministic blast-radius model, strictly rejects any free-text `command` or `path` key with HTTP `422`, and optionally merges a remote `score_action` response using `max(local_tier, remote_tier)` so a remote signal can never make a decision looser.

## Run locally

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m pytest -q
```

To serve it yourself:

```sh
.venv/bin/pip install uvicorn
.venv/bin/uvicorn api.index:app --port 8000
curl -s -X POST -H 'content-type: application/json' \
  -d '{"reversibility":3,"reach":1,"sensitivity":1,"who_else_cares":0}' http://localhost:8000/api/score
```

It takes the eight blast-radius answers, not a command. Add `"remote": true` to also ask the public scorer; the higher tier wins.
