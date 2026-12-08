/**
 * Version of the parser and of the clean JSON it emits. Bumped whenever the
 * shape of `specy-domain parse` output changes in a way consumers must know
 * about (1.1.0: `kind` discriminators on ambiguous expression and clause nodes,
 * and this header; 1.2.0: the `specy-synth` scenario parser; 1.3.0: scenario JSON
 * opens with `$schema`, and `specy-synth parse -f yaml`; 1.4.0: compound rate
 * predicates, share `given`, reaction-latency and rejections; 1.5.0: given
 * columns, `vocabulary` and `distributions`; 1.6.0: vocabulary `bindings`,
 * `Type as <kind>`; 1.7.0: the domain JSON opens with `$schema`, keeps the
 * `metadata` of operations, states, transitions and scoped invariants, marks
 * `null` literals and negated `contains` with a `kind`, and collapses the line
 * breaks of multi-line strings; the `specy` CLI converts every language between
 * DSL, JSON, YAML and Markdown; 1.8.0: conditional distribution rules (`when`),
 * the `among` shape and vocabulary `grammars`; 1.9.0: the `from` shape (a copy
 * through one declared reference, `source` in the JSON), and conditions and
 * grammar `by` that read through one declared reference; 1.10.0: a scenario's
 * `pins` (the individuals a story is about) and `copies` (projections and
 * re-entries between contexts), and a locale spelled like any identifier;
 * 2.0.0, breaking for consumers that read expressions: a quoted text in an
 * expression is `{ kind: 'string', value }`, never a one-segment `{ path }` (and
 * `true`, `false`, `null` are literals, never paths), a
 * named argument is `{ kind: 'named', name, value }` among a call's `args`,
 * never a comparison, and a compact duration (`24h`) is one token, so that `d`,
 * `h`, `s`, `w`, `y` and `ms` are names; every model's digest changes; 2.1.0:
 * the language of operation semantics, additive: a precondition's `raising`, a
 * reaction's `arguments`, a read-only entity's `sourceEntity`, `sourceMap` and
 * `refresh`, a transition's `emits`, a decimal's `scale(n)`; `specy-domain parse`
 * of several files writes the files of one organization as one model; 2.2.0: the
 * `observed` conformance level, additive: a context's `level`, an expression
 * `{ kind: 'opaque', text }` and a type `opaque "…"`, and, in an observed context
 * only, an entity, aggregate, read-only entity or command with no `identity`, a
 * read-only entity with no `sourcedFrom`, a query with no `readsFrom` or
 * `returns`, an enforcement `compensation` with no command, a repository with
 * no `for`, an external event with no `from`, a temporal event with no
 * `anchor`, an enum whose `values` are empty; a name that needs
 * quoting stays quoted (`@"…"`) inside a type's or a parameter's text); 2.3.0:
 * the guard of an effect, additive: a `creates`, `sets`, `emits` or
 * `serviceCall` clause (a transition's `emits` included) may carry `when`, the
 * predicate it happens under; a consumer that runs a model evaluates it, or
 * refuses the model).
 * Consumers such as synthy pin the minimum they accept.
 */
export const PARSER_VERSION = '2.3.0';

/**
 * The JSON Schema of the scenario document (`src/schemas/synth-scenario.schema.json`
 * at the root of specy-skill). The trailing number is the format's major version.
 */
export const SYNTH_SCENARIO_SCHEMA = 'https://specy.ai/schemas/synth-scenario/1.json';

/** The JSON Schemas of the other model documents (same folder, same versioning rule). */
export const DOMAIN_MODEL_SCHEMA = 'https://specy.ai/schemas/domain-model/1.json';
export const PRD_SCHEMA = 'https://specy.ai/schemas/prd/1.json';
export const SYSREQ_SCHEMA = 'https://specy.ai/schemas/sysreq/1.json';
export const ARCHITECTURE_SCHEMA = 'https://specy.ai/schemas/architecture/1.json';

/**
 * The JSON Schema of a generation: instances of a domain model with their
 * provenance (`src/schemas/generation.schema.json`, described in
 * GENERATION-METAMODEL.md). A JSON document, not one of the five languages.
 */
export const GENERATION_SCHEMA = 'https://specy.ai/schemas/generation/1.json';

/**
 * The JSON Schema of acceptance tests exported from a run (`src/schemas/acceptance.schema.json`,
 * described in ACCEPTANCE-METAMODEL.md): given, when, then. A JSON document, not a language.
 */
export const ACCEPTANCE_SCHEMA = 'https://specy.ai/schemas/acceptance/1.json';
