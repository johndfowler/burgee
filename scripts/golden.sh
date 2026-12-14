#!/usr/bin/env bash
# burgee golden snapshot: proves a refactor changed no output. Offline and deterministic: no model, no network, no clock.
# Runs every drill framework, the held-out sets, the fakes, the ATT&CK map check, the README table, the scripted demo
# and its asciinema cast, and scripts/dump-signals.mjs (every drill step, mutation variant and held-out case with its
# signals, answers and tier). Needs core and proxy built: pnpm --filter ./packages/core --filter ./packages/proxy build
#   scripts/golden.sh <outDir>      write <outDir>/<name>.out|.err|.exit|.cmd plus SHA256SUMS (stdout and exit codes)
#   scripts/golden.sh --check       run into a temporary folder and diff against test/golden/SHA256SUMS; exits 1 on any change
# After a change that is meant to move output, refresh the record: scripts/golden.sh /tmp/g && cp /tmp/g/SHA256SUMS test/golden/
set -u
R=$(cd "$(dirname "$0")/.." && pwd)
check=0
if [ "${1:-}" = "--check" ]; then check=1; O=$(mktemp -d); else O=$(mkdir -p "${1:?usage: scripts/golden.sh <outDir> | --check}" && cd "$1" && pwd); fi
export NO_COLOR=1; unset FORCE_COLOR BURGEE_THEME COLORFGBG
cd "$R"
run() { local name=$1; shift; "$@" > "$O/$name.out" 2> "$O/$name.err"; echo "exit=$?" > "$O/$name.exit"; echo "$*" > "$O/$name.cmd"; }
run drill                 node scripts/drill.mjs
run drill-verbose         node scripts/drill.mjs --verbose
for f in acsc-agentic attack-enterprise csa-maestro csa-aicm csa-redteam aarm; do
  run drill-$f            node scripts/drill.mjs --framework $f
  run drill-$f-verbose    node scripts/drill.mjs --framework $f --verbose
done
for f in cases desktop-cases http-method-cases; do
  run heldout-$f          node scripts/heldout.mjs --cases $f.tsv --verbose
  run heldout-$f-json     node scripts/heldout.mjs --cases $f.tsv --json
done
run fakes                 node scripts/fake-apis.mjs
run attack-map-check      node scripts/attack-map.mjs --check
run table                 node scripts/mapping-table.mjs
run demo                  node scripts/demo.mjs --fast
run demo-cast             node scripts/demo.mjs --fast --cast "$O/demo.cast"
cmp -s "$O/demo.cast" demo/burgee-demo.cast; echo "cast-matches-committed=$?" > "$O/demo-cast.exit"
cp "$O/demo.cast" "$O/demo-cast.out"
run signals               node scripts/dump-signals.mjs
git rev-parse HEAD > "$O/COMMIT" 2>/dev/null
( cd "$O" && sha256sum *.out *.exit | sort -k2 > SHA256SUMS )
[ "$check" = 1 ] || exit 0
if diff -u test/golden/SHA256SUMS "$O/SHA256SUMS"; then echo "golden: identical ($(wc -l < "$O/SHA256SUMS") files)"; rm -rf "$O"; exit 0; fi
echo "golden: output changed (outputs kept in $O)" >&2; exit 1
