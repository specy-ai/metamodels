#!/usr/bin/env python3
"""Validate projected Specy models against the Specy shapes, and run SPARQL queries.

Tooling only: the vocabulary, the shapes and the projections are plain W3C files
(Turtle, SHACL, JSON-LD) that any SHACL processor (Jena, RDF4J, TopBraid, pySHACL)
reads. This script uses pySHACL and rdflib:

    python3 -m venv .venv && .venv/bin/pip install pyshacl
    .venv/bin/python src/rdf/tools/check.py validate examples/trainings/trainings.ttl
    .venv/bin/python src/rdf/tools/check.py query src/rdf/queries/causal-cascade.rq examples/trainings/trainings.ttl
    .venv/bin/python src/rdf/tools/check.py same examples/trainings/trainings.ttl examples/trainings/trainings.jsonld

`validate` merges the vocabulary into the data (the shapes rely on its
rdfs:subClassOf triples), reports every result grouped by severity, and exits 1
when there is a violation (warnings do not fail). `--expect-violation TEXT`
inverts the outcome for a deliberately invalid model: exit 0 only if a
violation message contains TEXT. A JSON-LD input whose @context names
https://specy.ai/ns/domain/context.jsonld is read with the local context file.
"""
import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

import rdflib
from rdflib.compare import isomorphic, graph_diff
from rdflib.namespace import Namespace

HERE = Path(__file__).resolve().parent
RDF_DIR = HERE.parent
SH = Namespace("http://www.w3.org/ns/shacl#")
CONTEXT_URL = "https://specy.ai/ns/domain/context.jsonld"


def load(paths, with_vocab=False):
    g = rdflib.Graph()
    for p in paths:
        path = Path(p)
        if path.suffix in (".jsonld", ".json"):
            doc = json.loads(path.read_text(encoding="utf-8"))
            local = json.loads((RDF_DIR / "specy.context.jsonld").read_text(encoding="utf-8"))["@context"]
            ctx = doc.get("@context")
            if isinstance(ctx, list):
                doc["@context"] = [local if c == CONTEXT_URL else c for c in ctx]
            elif ctx == CONTEXT_URL:
                doc["@context"] = local
            g.parse(data=json.dumps(doc), format="json-ld")
        elif path.suffix == ".trig":
            ds = rdflib.Dataset()
            ds.parse(str(path), format="trig")
            for s, p, o, _ in ds.quads((None, None, None, None)):
                g.add((s, p, o))
        else:
            g.parse(str(path), format="turtle")
    if with_vocab:
        g.parse(str(RDF_DIR / "specy.ttl"), format="turtle")
    return g


def short(term, g):
    try:
        return g.namespace_manager.normalizeUri(term) if isinstance(term, rdflib.URIRef) else str(term)
    except Exception:
        return str(term)


def validate(args):
    from pyshacl import validate as shacl_validate

    data = load(args.data)
    shapes = rdflib.Graph().parse(str(RDF_DIR / "specy.shacl.ttl"), format="turtle")
    vocab = rdflib.Graph().parse(str(RDF_DIR / "specy.ttl"), format="turtle")
    conforms, report, _ = shacl_validate(
        data, shacl_graph=shapes, ont_graph=vocab, inference="none",
        allow_warnings=True, meta_shacl=args.meta_shacl, advanced=False,
    )
    groups = defaultdict(list)
    for r in report.subjects(rdflib.RDF.type, SH.ValidationResult):
        sev = short(report.value(r, SH.resultSeverity), data).replace("sh:", "")
        msg = str(report.value(r, SH.resultMessage) or "")
        focus = short(report.value(r, SH.focusNode), data)
        groups[(sev, msg)].append(focus)
    counts = defaultdict(int)
    for (sev, msg), foci in sorted(groups.items(), key=lambda kv: (kv[0][0] != "Violation", kv[0][1])):
        counts[sev] += len(foci)
        if not args.quiet:
            print(f"[{sev}] {msg}")
            for f in sorted(set(foci)):
                print(f"    {f}")
    violations = counts.get("Violation", 0)
    print(f"\n{violations} violation(s), {counts.get('Warning', 0)} warning(s), {counts.get('Info', 0)} info(s)"
          f" — {'conforms' if violations == 0 else 'does not conform'} (warnings allowed)")
    if args.expect_violation:
        missing = 0
        for expected in args.expect_violation:
            hit = any(sev == "Violation" and expected in msg for (sev, msg) in groups)
            missing += 0 if hit else 1
            print(f"expected violation containing {expected!r}: {'found' if hit else 'NOT FOUND'}")
        return 0 if missing == 0 else 1
    return 0 if violations == 0 else 1


def query(args):
    g = load(args.data, with_vocab=True)
    text = Path(args.query).read_text(encoding="utf-8")
    result = g.query(text)
    if result.type == "ASK":
        print(bool(result.askAnswer))
        return 0
    rows = list(result)
    names = [str(v) for v in result.vars]
    print("\t".join(names))
    for row in rows:
        cells = (short(v, g) if v is not None else "" for v in row)
        print("\t".join(c.replace("\\", "\\\\").replace("\n", "\\n").replace("\t", "\\t") for c in cells))
    print(f"\n{len(rows)} row(s)", file=sys.stderr)
    return 0


def same(args):
    a, b = load([args.left]), load([args.right])
    if isomorphic(a, b):
        print(f"isomorphic: {len(a)} triples")
        return 0
    _, only_a, only_b = graph_diff(a, b)
    print(f"NOT isomorphic: {len(only_a)} triple(s) only in {args.left}, {len(only_b)} only in {args.right}")
    for t in list(only_a)[:10]:
        print("  <", t)
    for t in list(only_b)[:10]:
        print("  >", t)
    return 1


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("validate")
    v.add_argument("data", nargs="+")
    v.add_argument("--expect-violation", action="append",
                   help="the model is meant to be invalid: exit 0 only if a violation message contains this text (repeatable)")
    v.add_argument("--meta-shacl", action="store_true", help="also validate the shapes graph against SHACL-SHACL")
    v.add_argument("-q", "--quiet", action="store_true")
    q = sub.add_parser("query")
    q.add_argument("query")
    q.add_argument("data", nargs="+")
    s = sub.add_parser("same")
    s.add_argument("left")
    s.add_argument("right")
    args = ap.parse_args()
    return {"validate": validate, "query": query, "same": same}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
