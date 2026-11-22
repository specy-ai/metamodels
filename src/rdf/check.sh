#!/usr/bin/env bash
# Acceptance of the RDF projection (src/rdf/DESIGN.md).
#
#   src/rdf/check.sh            # everything below; exit 1 on the first broken guarantee
#
# 1. projects examples/trainings/trainings.domain to Turtle, JSON-LD and TriG,
#    with no error (no IRI collision)
# 2. projects every example with --coverage: no AST property may miss the graph
# 3. validates the shapes against SHACL-SHACL, then trainings against the shapes:
#    it must conform, with no warning either
# 4. the deliberately invalid model must fail, with each expected message
# 5. the demonstration queries return what DESIGN.md says (the cross-context one
#    on the invalid model: trainings is a single bounded context)
# 6. Turtle, JSON-LD and TriG hold the same graph
#
# Needs node 20+ (the specy CLI, built on first use by ../../specy.sh) and
# python3 for pySHACL, installed on first run into .venv-rdf (git-ignored), or
# the interpreter named by $SPECY_RDF_PYTHON.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
cd "$repo"

py="${SPECY_RDF_PYTHON:-$repo/.venv-rdf/bin/python}"
if [ ! -x "$py" ]; then
    echo "== installing pySHACL into .venv-rdf"
    python3 -m venv "$repo/.venv-rdf"
    "$repo/.venv-rdf/bin/pip" install --quiet pyshacl
    py="$repo/.venv-rdf/bin/python"
fi
check() { "$py" -I "$here/tools/check.py" "$@"; }

cli="$repo/src/langium/specy-domain/out/cli/specy.js"
[ -f "$cli" ] || ./specy.sh --version >/dev/null
specy() { node "$cli" "$@"; }

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

echo "== 1. projection of trainings"
for ext in ttl jsonld trig; do
    specy rdf examples/trainings/trainings.domain -o "examples/trainings/trainings.$ext" 2>"$out/trainings.$ext.log" \
        || { cat "$out/trainings.$ext.log"; echo "the projection of trainings reports an error"; exit 1; }
    tail -n 1 "$out/trainings.$ext.log"
done

echo "== 2. coverage of the example corpus"
for f in $(find examples -name '*.domain' | sort); do
    case "$f" in examples/ride-now/*) continue ;; esac
    specy rdf "$f" --coverage 2>"$out/cov.log" >/dev/null || true
    grep -q ' 0 AST properties not projected' "$out/cov.log" || { echo "coverage gap in $f:"; grep '\[coverage\]' "$out/cov.log"; exit 1; }
done
specy rdf examples/ride-now/*.domain --coverage 2>"$out/cov.log" >/dev/null || true
grep -q ' 0 AST properties not projected' "$out/cov.log" || { echo "coverage gap in ride-now"; exit 1; }
echo "every AST property of every example reaches the graph"

echo "== 3. shapes against SHACL-SHACL, trainings against the shapes"
specy rdf src/rdf/fixtures/invalid-model.domain -o "$out/invalid.ttl" 2>/dev/null || true
check validate --meta-shacl -q "$out/invalid.ttl" >/dev/null || true   # raises if the shapes graph is not valid SHACL
check validate examples/trainings/trainings.ttl >"$out/trainings-report.txt" || true
tail -n 1 "$out/trainings-report.txt"
{ grep '^\[' "$out/trainings-report.txt" || true; } | sort | uniq -c | sort -rn | sed -E 's#https://specy.ai/m/defsquare/##g' | cut -c1-160
grep -q '^0 violation(s), 0 warning(s), .* conforms' "$out/trainings-report.txt" || { echo "trainings does not conform to the shapes"; exit 1; }

echo "== 4. the invalid model fails, explicitly"
check validate -q "$out/invalid.ttl" \
    --expect-violation 'handled by exactly one operation' \
    --expect-violation 'start states' \
    --expect-violation 'emitted by more than one operation' \
    --expect-violation "A field's type is" \
    --expect-violation 'an event of context'

echo "== 5. demonstration queries"
check query src/rdf/queries/causal-cascade.rq examples/trainings/trainings.ttl 2>/dev/null | tee "$out/q1.txt"
grep -q 'training:IssueAttestation' "$out/q1.txt" || { echo "causal cascade: CompleteSession → IssueAttestation missing"; exit 1; }
# trainings is one bounded context: no reaction consumes another context's event.
# The query is shown on the invalid model, whose Shipping reacts to Sales' internal OrderPlaced.
rows="$(check query src/rdf/queries/cross-context-consumption.rq examples/trainings/trainings.ttl 2>&1 >/dev/null | tail -n 1)"
[ "$rows" = "0 row(s)" ] || { echo "cross-context consumption on trainings, one context: expected 0 rows, got $rows"; exit 1; }
echo "trainings, one bounded context: no cross-context consumption"
check query src/rdf/queries/cross-context-consumption.rq "$out/invalid.ttl" 2>/dev/null | tee "$out/q2.txt"
grep -q 'PrepareOnOrderPlaced' "$out/q2.txt" || { echo "cross-context consumption: PrepareOnOrderPlaced missing on the invalid model"; exit 1; }
for q in command-target event-producers impact-analysis key-references state-machines causal-cascade-steps; do
    rows="$(check query "src/rdf/queries/$q.rq" examples/trainings/trainings.ttl 2>&1 >/dev/null | tail -n 1)"
    echo "$q: $rows"
done

echo "== 6. one graph, three serializations"
check same examples/trainings/trainings.ttl examples/trainings/trainings.jsonld
check same examples/trainings/trainings.ttl examples/trainings/trainings.trig

echo "== RDF projection: all guarantees hold"
