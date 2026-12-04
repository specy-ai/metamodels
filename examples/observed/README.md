# Observed domain models

Two `.domain` files at the `observed` conformance level (DOMAIN-METAMODEL.md, Conformance levels): models extracted from code, where every element says on what basis it stands and what could not be established is a finding, not an invention.

Neither was written by hand. Each is a snapshot that codegraph's lowering printed (a code graph and an LLM's readings of it, lowered into a domain model), copied verbatim from codegraph's fixtures at commit `c574423`:

- `java/orders.domain`: `fixtures/java/expected/model.domain`, a toy Java order and pricing corpus (`com.acme`).
- `typescript/orders.domain`: `fixtures/typescript/expected/model.domain`, the same toy in TypeScript, lowered with a boundaries file (so it holds an implied command and implied queries).

The code they come from is fictional. Their header comments describe the lowering as it stood before Specy ruled the level; the syntax they use is the one ruled here. They are part of the acceptance corpus: every parser build validates them, the round-trip tests carry them through JSON, YAML and Markdown, and with the level word removed they are rejected as `strict` models.
