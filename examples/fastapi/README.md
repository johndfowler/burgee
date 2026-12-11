# burgee FastAPI Example

> **Example integration** (`example` role in [`../../COVERAGE.md`](../../COVERAGE.md)).

This Python 3.12 FastAPI application mirrors `@johndfowler/burgee-core`'s deterministic blast-radius model, strictly rejects any free-text `command` or `path` key with HTTP `422`, and optionally merges a remote `score_action` response using `max(local_tier, remote_tier)` so a remote signal can never make a decision looser.

## Run locally

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m pytest -q
```

`requirements.txt` holds the direct pins (Vercel installs from it). Continuous integration installs `requirements.lock` instead, which pins every package, direct and indirect, with its hashes (`pip install --require-hashes -r requirements.lock`). After changing a pin in `requirements.txt`, regenerate the lock with Python 3.12 and [pip-tools](https://github.com/jazzband/pip-tools):

```sh
pip-compile --generate-hashes --allow-unsafe --strip-extras --no-emit-index-url --output-file=requirements.lock requirements.txt
```

`node scripts/gen-deps.mjs --check` (run by CI and the test suite) fails if the lock pins a different version of any package in `requirements.txt`.

To serve it yourself:

```sh
.venv/bin/pip install uvicorn
.venv/bin/uvicorn api.index:app --port 8000
curl -s -X POST -H 'content-type: application/json' \
  -d '{"reversibility":3,"reach":1,"sensitivity":1,"who_else_cares":0}' http://localhost:8000/api/score
```

It takes the eight blast-radius answers, not a command. Add `"remote": true` to also ask the public scorer; the higher tier wins.
