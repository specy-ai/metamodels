# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

The core of Specy: the five languages (`.prd`, `.sysreq`, `.domain`, `.arch`, `.synth`), their metamodels in prose, their EBNF grammars, the JSON Schemas of their JSON/YAML forms, the Langium parsers with the `specy` CLI and LSP server, the tree-sitter grammars, the metamodel diagrams and the example corpus. The other Specy repositories build on it as a sibling checkout: `skills` (the Claude Code plugin), `app` (the navigator), `website` (specy.ai) and `synthesis` (synthetic data) all expect this repository at `../metamodels` unless `SPECY_METAMODELS` says otherwise. No skill, app or site code lives here.

## Build Commands

```bash
./build.sh                             # every component whose tooling is present: langium, tree-sitters, diagrams
./build.sh langium                     # one component

# Build the Langium parsers + the specy CLI, validate every example, run the round-trip tests, bundle for the browser
./src/langium/specy-domain/build.sh    # requires: node 20+ and npm

# Convert / validate any model in any encoding (builds the CLI on first use)
./specy.sh convert examples/ecommerce/v2/orders.domain --to markdown
./specy.sh validate examples/url-shortener/url-shortener.prd
./specy.sh validate orders.generation.json             # a generation: schema + document rules

# Instances of a domain model (any encoding) as a generation document, through synthy (looked up at run time)
./specy.sh instances examples/ecommerce/v2/orders.domain --seed 42 -o orders.generation.json

# The executability report of a model (synthy): what runs, what runs with a stub, what does not, and why
./specy.sh report examples/ecommerce/v2/orders.domain
./specy.sh stub-types examples/ecommerce/v2/orders.domain   # the types a stub is written against (orders.stub-types.ts)

# Run the model's operations on a generation (synthy's interpreter); the steps are appended to its log
./specy.sh run orders.generation.json --command '{"command": "ConfirmOrder", "arguments": {"orderId": "…"}}'

# A run exported as acceptance tests (given, when, then), from the generation's exact steps: orders.acceptance.json
./specy.sh tests orders.generation.json --from 28 --to 30

# Build tree-sitter parsers + run smoke tests against examples/
./src/tree-sitters/build.sh            # requires: tree-sitter CLI
./src/tree-sitters/sync-nvim.sh        # register the parsers in Neovim (see TREE-SITTER.md)

# Regenerate the generated metamodel diagrams (repo root specy-*-metamodel.svg, EA-metamodel.svg)
./src/diagrams/build.sh                # requires: python3 + network on first run (fonts, fontTools)
```

## Source of Truth

- **Grammars**: `src/grammars/*.ebnf` are the canonical grammars (`domain.ebnf`, `architecture.ebnf`, `prd.ebnf`, `sysreq.ebnf`, `data-operation.ebnf`, `synth.ebnf`). The tree-sitter grammars under `src/tree-sitters/` and the Langium grammars under `src/langium/specy-domain/src/language/` are faithful translations and must be updated with them. The `skills` repo copies the EBNF files into the skills that need them at build time.
- **Metamodels**: `src/metamodels/*.md` document each layer's concepts and constraints (`DOMAIN-METAMODEL.md` for the v3 domain model, `SOFTWARE-ARCHITECTURE-METAMODEL.md` for `.arch`, incl. its level 0, `SYNTH-METAMODEL.md` for `.synth` scenarios written against a `.domain`, their pins (the individuals a story is about) and copies (projections and re-entries between contexts) included, `PRODUCT-REQ-METAMODEL.md`, `SYSTEM-REQ-METAMODEL.md`, `DATA-OPERATION-METAMODEL.md`, the draft `ENTERPRISE-ARCHITECTURE-METAMODEL.md`, `GENERATION-METAMODEL.md` for the generation document, instances of a `.domain`, and `ACCEPTANCE-METAMODEL.md` for acceptance tests exported from a run). They are published verbatim on specy.ai (`website/scripts/sync-metamodels.sh`), so their heading texts are stable anchors: add headings, do not rename them.
- **Schemas**: `src/schemas/*.schema.json` are the JSON Schemas of the five model documents stored as JSON or YAML (`domain-model`, `prd`, `sysreq`, `architecture`, `synth-scenario`); each `$id` (`https://specy.ai/schemas/<name>/1.json`) carries the format's major version and the website serves them there (`website/scripts/sync-schemas.sh`). `synth-scenario.schema.json` describes a `.synth` scenario as a document; synthy vendors a copy (`npm run sync:fixtures` there) and its `test/schema.test.ts` pins the loader and the schema together, so change the schema, the normalizer (`src/langium/specy-domain/src/cli/synth-model.ts`) and synthy's loader together. A rate's predicate is written in one spelling by both tools (`ratePredicate` in synth-model.ts, `renderPredicate` in synthy's `src/scenario/predicate.ts`): keep them equal; a copy's `where` uses the same spelling with paths read on the source row (`copyWhere`). The name of an aggregate's unnamed child collection (GENERATION-METAMODEL.md, Individual) is derived by one algorithm in both tools: `src/language/owned-collections.ts` here, `ownedCollectionName` in synthy's `src/edits/slots.ts`; change them together. The rules of pins and copies that need the model but not the generator (SYN-E027, E028, E029, W018, W019) are in `src/language/specy-synth-story-validator.ts`; `examples/conformance/bakery.domain` and `bakery-story.synth` are their conformance pair. The schemas are embedded into the Langium package by `scripts/embed-schemas.mjs` (`npm run schemas`, run by the build and before the tests).
- **Generations**: `src/schemas/generation.schema.json` (`https://specy.ai/schemas/generation/1.json`, prose in `GENERATION-METAMODEL.md`) is the sixth schema and the only one that is not a language: a generation is one JSON document (`<name>.generation.json`, YAML read too) holding instances of a domain model with their provenance, log, patches and view. It has no DSL, no Markdown form and no codec. `src/formats/generation/document.ts` recognises one (file name, `$schema`, members) and validates it: the schema, then the rules of the document the schema cannot express (codes `GEN-*`, source `document`), those of the hand edits included (edit steps and their patches, the carried and the recipe form, what a step `removed`). It has no model: whether a patch's slot exists or its value is of the slot's kind is for the tools that apply patches (synthy, the app). Errors for the page's numbered rules and for what no model could make true; warnings for what the document may explain in a way the validator cannot follow. The fixtures `test/fixtures/orders.generation.json` (every section) and `test/fixtures/garden.generation.json` (carried form, one patch of each `op` with its edit step, one skipped patch) must stay valid. The kit's Ajv knows `format: date-time` (`isDateTime` in `kit/schema.ts`); plain strict Ajv does not. `specy validate`, `detect` and `convert` (JSON ↔ YAML only) handle it; `specy instances` (`src/cli/instances.ts`) writes one from a `.domain` in any encoding by delegating to synthy's `generation` command. synthy is a separate repository and never a dependency of this one: it is looked up at run time (`--synthy`, `$SYNTHY_CLI`, `synthesis` on the PATH, `../synthesis/dist/cli.js`), gets the model as key-sorted canonical JSON (so the four encodings give it the same bytes) plus `--model-file`/`--model-sha256` of the user's file (and `--scenario-file` for a scenario, both relative to the user's `--out` folder, since synthy writes to a temporary one), and its output is validated before it is written. `test/instances.test.ts` pins that contract with a fake synthy (`test/fixtures/fake-synthy.mjs`) and runs it against the real `../synthesis/dist/cli.js` when that one knows `generation`. `specy run` (`src/cli/run.ts`) delegates to synthy's `run` command the same way (`synthesis run <domain.json> <generation.json> --out F --model-file P --model-sha256 H (--command J | --steps N | --until-idle) [--at I]`, `J` being `{ command, arguments?, operation?, from? }`), checks that what comes back validates and only appended steps, and replaces the generation file unless `--out` says otherwise; `test/run.test.ts` pins it with the same fake, and runs it against the real `../synthesis/dist/cli.js` when that one knows `run`. `specy report <model>` (`src/cli/report.ts`) delegates to synthy's `report` the same way (`synthesis report <domain.json> [--stubs DIR] [--all] [--json]`, the report passed through on stdout); `test/report.test.ts`. `specy stub-types <model>` (`src/cli/stub-types.ts`) the same way (`synthesis stub-types <domain.json> --out F --model-file <model>`), and `specy run --stubs DIR` and `specy report --stubs DIR` hand synthy the folder that holds the written stubs (`<stem>.stubs/`), or that folder itself, as given; without it, the folder synthy would look in among the user's files (beside the generation, else the model), since it is handed copies elsewhere; `test/stub-types.test.ts`, and the real-binary tests of `run.test.ts` and `report.test.ts`.
- **Acceptance tests**: `src/schemas/acceptance.schema.json` (`https://specy.ai/schemas/acceptance/1.json`, prose in `ACCEPTANCE-METAMODEL.md`) is the seventh schema, a JSON document like a generation (`<name>.acceptance.json`, YAML read too): a run exported as tests, given (a state, a subset of the generation's individuals), when (a command or an event), then (what the model decided, with placeholders `$bind`, `$now`, `$today`, `$any` for what a test never asserts as a literal). `src/formats/acceptance/export.ts` (`acceptanceTests`) writes one from a generation alone, no interpreter and no file system, the parsed model only telling which command identities are drawn; `specy tests` (`src/cli/tests.ts`) wraps it, the browser bundle exposes it to the app's instances pane, which must write the same document for the same range. `src/formats/acceptance/document.ts` validates one (codes `ACC-*`). The given is the read set when every exported step records `reads` (a generation's exact steps; GEN rule 17), else the neighbourhood of what the steps touch (`complete: false`), or the whole state. The example `examples/ecommerce/v2/tests/checkout.acceptance.json` is what `specy tests` writes from `checkout.generation.json` beside it, and `test/acceptance.test.ts` checks that byte for byte: re-export it when the exporter changes. Examples hold no personal-looking data: the customers of that generation were renamed and their e-mail addresses removed.
- **A model in several files**: an organization written in several files is one model. `specy-domain parse <files...>` merges them (`mergeDomains` in `src/cli/domain-model.ts`); `specy validate` and `specy convert` read a `.domain` with the files of its organization beside it, and `specy instances` and `specy run` hand synthy the organization merged (`src/cli/organization.ts`: `organizationSiblings`, `readOrganization`; `siblings` of the parse context, built with it), so the validator's advisories (an undeclared type name, a one-segment name that names nothing) see the whole model. `examples/conformance/lending.domain` pins the language of operation semantics (`raising`, a reaction's argument map, `sourced-from Context.Entity { … }` with a refresh clause, a transition's `emits`, `scale(n)`) in the four encodings.
- **Model formats**: `src/metamodels/MODEL-FORMATS.md` is the contract of the four encodings of every model (DSL, JSON, YAML, Markdown) and of the Markdown conventions each language's reader understands and writer produces. The converters live in `src/langium/specy-domain/src/formats/` (one codec per language on a shared kit; see its README.md), behind the `specy` CLI (`specy convert`, `specy validate`; root wrapper `./specy.sh`) and the browser bundle. Reading JSON, YAML or Markdown always ends in the Langium parser (the Markdown reader transpiles to DSL), so there is one set of semantics. `test/formats.test.ts` round-trips every example file through the three other encodings and must stay green; `jsonDiff` in it names what differs. The JSON of `.domain` and `.synth` is consumed by synthy: an additive change goes with a minor `PARSER_VERSION` bump (`src/cli/version.ts`), a change its readers must follow with a major one, its shapes sent to synthy before it lands (2.0.0: quoted texts, named arguments and compact durations in expressions, MODEL-FORMATS.md, Expressions in the parsed form).
- **RDF projection**: `src/rdf/` holds the hand-written W3C trio of the domain metamodel — `specy.ttl` (vocabulary, `https://specy.ai/ns/domain#`), `specy.shacl.ttl` (its rules as SHACL), `specy.context.jsonld` — plus demonstration SPARQL queries, an invalid fixture and `check.sh` (the acceptance run, pySHACL in a git-ignored `.venv-rdf`). `src/rdf/DESIGN.md` is the design record: IRI scheme (`https://specy.ai/m/<org>/<ctx-shortname>/<Name>`, pinned across renames by `meta { iri = "…" }`), what is derived and never stored, severities, what is kept as text only. The projector is `src/langium/specy-domain/src/rdf/` behind `specy rdf` (Turtle, TriG, JSON-LD); it reads the Langium AST and records what it reads, so `test/rdf.test.ts` fails when an AST property reaches no triple. A change to the vocabulary's properties goes with `specy.context.jsonld` (the test compares them); the context is embedded into the package by `scripts/embed-schemas.mjs`.
- **Examples**: `examples/` contains complete Specy projects (business-loan, url-shortener, ride-now, ecommerce, retail-media, conformance) used as documentation, as the acceptance corpus of every parser build and as fixtures by the other repos (`skills` copies `examples/ecommerce/v2/orders.*` into the synth-design skill; synthy regenerates its parsed fixtures from every `.domain` here). Examples are fictional: no client names, no people, no e-mail addresses.

## Langium Parsers

Five Langium grammars in `src/langium/specy-domain/src/language/` (`specy-domain`, `specy-synth`, `specy-prd`, `specy-sysreq`, `specy-architecture`) on one shared service set (`specy-module.ts`), so a `.synth` resolves into its `.domain`. The new grammars import the domain grammar for the shared terminals and prefix their rules (`Prd…`, `Req…`, `Arch…`): the five generate one `src/generated/ast.ts`. A grammar change goes with the EBNF in `src/grammars/` and the tree-sitter grammar; `npm run langium:generate` then `npx tsc`; every example must validate (`./specy.sh validate <file>`) and the round-trip tests must pass. `npm run build:browser` writes `out/browser/specy-domain-langium.js` (IIFE, `window.SpecyDomainLangium`), which the `app` repo vendors.

## Tree-Sitter Parsers

Five parsers in `src/tree-sitters/`: specy-domain, specy-prd, specy-sysreq, specy-architecture, specy-synth. `src/tree-sitters/build.sh` generates, builds, and smoke-tests them against files in `examples/`. `src/tree-sitters/sync-nvim.sh` registers them in Neovim (see `TREE-SITTER.md`); re-run it when a parser is added.

## Metamodel Diagrams

`specy-DDD-metamodel.svg` is hand-built. `specy-PRD-metamodel.svg`, `specy-SysReq-metamodel.svg`, `specy-Arch-metamodel.svg`, `specy-DataOp-metamodel.svg` and `EA-metamodel.svg` are generated by `src/diagrams/build.sh` from declarative specs (`src/diagrams/prd_metamodel.py`, `sysreq_metamodel.py`, `arch_metamodel.py`, `dataop_metamodel.py`, `ea_metamodel.py`) rendered by `metamodel_diagram.py` in the DDD diagram's style; every node carries a `data-anchor` naming the heading of the matching metamodel section (used by the specy.ai site to make nodes clickable). Edit the specs, not the SVGs. The website syncs the SVGs from this repo root.

## Specy v3 Domain DSL

The current domain DSL (v3) uses a hierarchical structure:
```
organization > context (with context map) > module > entities/aggregates/values/...
```

Key v3 constructs: entity (with `identity`, `duplicate detection`, `states { machine }`), aggregate, value, command, query, event, external/error/temporal events, three service types (domain/application/infrastructure), reaction (reactive rule: `triggered-by` event / `effects` command), invariant (with enforcement), precondition/postcondition on operations, agreement/reconciliation, interface.

A context map entry is written by a context about itself: inside `X`, `downstream Y : ACL` means X is downstream of Y and protects itself with an ACL.

## Specy Software Architecture DSL (`.arch`)

A `.arch` file has one of two roots:
```
architecture  > system (one, in focus) > container > component     // C4 levels 1–3, Thrift-typed contracts, ports, connectors, channels, deployment
organization  > area / phase / person / externalSystem / system / dependency > flow   // level 0: the system landscape
```

Level 0: a `system` states its purpose (`::`), product (`technology`), `area`, `used-by`, the concepts it `masters` (source of truth) and `handles`, and its `hotspot`s. `dependency A -> B` reads "A depends on B" — the direction of the need, not of the call — with context-map patterns (`CS | Conformist | ACL` downstream, `OHS` upstream, `SharedKernel | PublishedLanguage | Partnership` both; `Partnership` is written on both dependencies of a mutual pair) and a `criticality`. A `flow` carries numbered domain concepts (`carries X as Y`, `to` when data goes to the upstream side) with a mechanism `over "…" manual | automated`, once or per `phase`. Concept names resolve against the `domain-source`(s) (`Context.Concept` when ambiguous; `// NOTE:` acknowledges a name with no domain element yet). The worked example is `examples/retail-media/`; the Specy app (`../app`) renders both roots.

## DSL Conventions

- Type names: `PascalCase`. Field names and enum values: `camelCase`
- Operation labels: string literals in business language, not identifiers
- Every definition may carry a `// source: path/to/file.ext` comment for traceability
- `// UNCLEAR:` — grammar genuinely cannot express the condition (business-critical)
- `// NOTE:` — infrastructure concern omitted or gap flagged; at `.arch` level 0 it also acknowledges a concept name that has no domain element yet

## Design Review Panels

The panels, the thesis and the commands that apply them live at the root of the private `../app` repository (this repository is public):

- `CORE_TEAM.md` — 7-panellist review for language/grammar changes (Simplicity, DDD Fidelity, Readability, Machine Reasoning, Cross-File Coherence, Skill Experience, Provocateur); `/review <proposal>` applies it
- `VISION_TEAM.md` — the vision brainstorm panel; `/vision <question>` applies it and proposes updates to `VISION.md`
- `CONSTRUCT_CRITERIA.md` — the grid deciding whether a construct deserves a place in a language
- Both panels follow: Present → Respond → Rebut → Synthesise → Verdict

Run `/review` or `/vision` from a session opened in `../app`, passing the proposal or the path of the changed files here as the argument.

## Downstream Checks After a Change

- A grammar or metamodel change: rebuild the `skills` plugin (`../skills/src/skills/build.sh`, it copies from here) and commit its `dist/`.
- A schema or parser-output change: `npm run sync:fixtures` in `../synthesis`, then its tests; `../website/scripts/sync-schemas.sh`.
- Bare or quoted: a printer that writes a text where the grammar takes an identifier rule or a STRING decides with the grammar's own keywords (`src/formats/kit/ident.ts`, `formats/domain/ident.ts`, `formats/synth/ident.ts`), never with the shape of the text alone. A new keyword in a grammar is either listed in its `KeywordAsIdent`/`SynthKeywordAsIdent` rule, so a model may still use it as a name, or deliberately left out of it.
- A change to the generation schema or to `GENERATION-METAMODEL.md`: synthy writes the document and ships a copy of the schema (`npm run sync:fixtures` there, then its tests), the app reads it; `../website/scripts/sync-schemas.sh` (it lists the schemas it serves by name: `generation` must be among them) and `sync-metamodels.sh`. A change to what `specy instances` passes to synthy: synthy's `generation` command must accept it; run `npx vitest run test/instances.test.ts` with `../synthesis` built.
- A change to the acceptance schema or to `ACCEPTANCE-METAMODEL.md`: `../website/scripts/sync-schemas.sh` (`acceptance` must be among the schemas it serves) and `sync-metamodels.sh`; the app's instances pane exports the same document through the browser bundle (copy it to `../app/vendor/`); re-export `examples/ecommerce/v2/tests/checkout.acceptance.json`.
- A metamodel prose or diagram change: `../website/scripts/sync-metamodels.sh`, then deploy the site.
- A browser-bundle change: copy `out/browser/specy-domain-langium.js` to `../app/vendor/`.
