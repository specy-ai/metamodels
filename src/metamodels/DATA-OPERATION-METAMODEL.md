<!-- START doctoc generated TOC please keep comment here to allow auto update -->
<!-- DON'T EDIT THIS SECTION, INSTEAD RE-RUN doctoc TO UPDATE -->
**Table of Contents**

- [Data & Operation model metamodel](#data--operation-model-metamodel)
  - [Convention](#convention)
  - [Conformance levels](#conformance-levels)
    - [Findings](#findings)
  - [Model](#model)
  - [Module](#module)
  - [Composition: declarations as trait bundles](#composition-declarations-as-trait-bundles)
    - [Relations as edge kinds](#relations-as-edge-kinds)
  - [Data](#data)
    - [Type](#type)
    - [Struct](#struct)
      - [State](#state)
    - [External declaration](#external-declaration)
    - [Lineage](#lineage)
  - [Global Binding](#global-binding)
  - [Operation](#operation)
    - [Attachment](#attachment)
    - [Entry point](#entry-point)
    - [External use](#external-use)
    - [Write through a parameter](#write-through-a-parameter)
    - [Error signature](#error-signature)
    - [Describing processing](#describing-processing)
      - [Level 0 — Description](#level-0--description)
      - [Level 1 — Contract](#level-1--contract)
      - [Level 2 — Flow](#level-2--flow)
    - [Dependency graph](#dependency-graph)
  - [Traceability to the Domain model](#traceability-to-the-domain-model)
  - [Worked example: a designed model (strict)](#worked-example-a-designed-model-strict)
  - [Worked example: an extracted model (observed)](#worked-example-an-extracted-model-observed)

<!-- END doctoc generated TOC please keep comment here to allow auto update -->




# Data & Operation model metamodel

This file defines a foundational representation for describing data structures, operation signatures, global variable bindings, and the contracts and call flows that connect them. It is a **description language**, not a programming language: operations have no bodies — no statements, no branching on the happy path, no loops, no computed expressions. A Data & Operation model describes *what data exists*, *what operations exist over that data*, *what each operation needs* — other operations, global state — and *what each operation guarantees*. How an operation computes its result is deliberately out of scope; a flow, when present, says which declared operations it calls and in what order, never how the values in between are computed.

Conditions appear in exactly three places, all written in the same small predicate language: the named [states](#state) of a struct or of a module (predicates over one or several struct instances), an operation's [contract](#level-1--contract) (predicates over its arguments, its result and the globals it touches), and the guards on a flow's failure exits. None of them is a computation — each is a boolean statement about data.

The Data & Operation model is the "how substrate" beneath the domain model (see DOMAIN-METAMODEL.md). Where the domain model captures business intent — entities, aggregates, commands, events — the Data & Operation model captures the structural skeleton of an implementation: concrete data shapes and the dependency graph of the operations that realize domain behavior. The two models are linked through optional, traceable `implements` relations (see [Traceability to the Domain model](#traceability-to-the-domain-model)).

The model serves two directions. **Designed forward**, by a person or an agent, it is written under the `strict` [conformance level](#conformance-levels): its three graphs (struct references, struct [lineage](#lineage) and operation dependencies) are acyclic and its effect declarations are closed-world, so topological ordering, impact analysis, dead-code detection and effect propagation are all decidable by simple graph traversal. **Extracted backward**, from an existing codebase (for instance by lowering a code graph), it is written under the `observed` level: the same syntax, but the rules that real code routinely violates — cycles, unresolved dispatch, types outside the closed type language — are reported as findings instead of rejected. One file format, two confidence levels.

## Convention

Every concept in this metamodel carries a name, a description, and a metadata map (a set of arbitrary key/value pairs). These attributes are implicit and not repeated in each definition below.

**Naming**: struct names use `PascalCase` (`Money`, `PriceEntry`). Operation names, global binding names, field names, and the names a state gives its instances use `camelCase` (`reserveStock`, `exchangeRates`, `unitPrice`, `entry`). Error signature names use `PascalCase` (`InsufficientStock`), mirroring the domain model's error event naming. State labels are free-text string literals in business language (`"a pending task"`). The casing is a convention, not syntax: it is checked on the unquoted names of a `strict` model, and not at all under `observed`, where a name is the one the code uses.

**Names and quoting**: a bare name is made of letters, digits and `_`, and does not start with a digit (`reserveStock`, `find_price_entry`, `__init__`). `_` alone is not a name: it denotes the receiver. Any other name is written **quoted**, as a string literal prefixed with `@`: `@"valid?"`, `@"src/pricing/quote.ts"`, `@"<=>"`. A quoted name is legal wherever a name is, in a declaration and in a reference alike, and it is the same name as its bare spelling when it has one: `@"total"` and `total` name the same element. Three things follow from the prefix:

- A quoted name is **one segment**, whatever it contains: the dots and slashes of `@"src/pricing/quote.ts"` qualify nothing.
- A quoted name is **never a keyword**: a parameter called `result` is written `@"result"` where bare `result` is the returned value.
- A name is **never mistaken for a text**: `_.status = "pending"` compares with the text, `_.status = @"pending"` with whatever `pending` names. The reverse slip is silent, since a forgotten `@` still parses; a validator reports a bare string that equals a name in scope.

A string literal may hold any character but a line break. `\"` and `\\` write a double quote and a backslash, and there is no other escape: a string here is a one-line label or a verbatim signature (`opaque "Record<\"a\" | \"b\", number>"`). Two names, or two labels, are compared once unescaped.

**Identity**: an element is identified by the structured key *(module, symbol, disambiguator?)*. The symbol is the dotted path below the module (`Money`, `PriceEntry.effectivePrice`, `vatRate`). The disambiguator exists only for overloaded operations and is the parameter type list, written in parentheses (`addLine(OrderLine)` vs `addLine(string, number)`). A rendered qualified name — `pricing.PriceEntry.effectivePrice` — is a display and reference form of that key; two elements are the same exactly when their keys are equal component by component.

**Implicit implementation by naming**: when a Data & Operation model element and a domain model element share the same name (compared word by word, ignoring case and case style: `reserveStock`, `ReserveStock` and `reserve_stock` are one name) within corresponding modules, the `implements` relation is presumed without being declared. An explicit `implements` declaration is only needed when names diverge — and it always wins over the naming presumption.

**Evidence**: a declaration may carry a `// source: path:start-end` comment naming the source location it was written from or extracted from. It is the same convention as every other Specy artifact. Under `observed` every declaration should carry one; under `strict` it is optional. It is a comment to the grammar and a source anchor to the tooling. Two refinements serve an extraction. The anchor may end with how the extractor came to know a fact it did not read written as such: `// source: src/Order.java:12-12 generated` for a member a macro or an annotation processor produced, `derived` for one an analysis computed. No rule reads the word; it tells a reviewer what to check first. And an anchor may follow one item of a clause (a dependency, an error) to name its call site or its throw site. What an extraction could not express at all is recorded as a [finding](#findings).

Concrete syntax appears throughout in fenced blocks. The normative grammar for it is `src/grammars/data-operation.ebnf`, which pairs with this document section by section: every production there carries a `(metamodel: <Section>)` back-reference to the section below that defines it. Constraints stated here as "shall" but not expressible in a context-free grammar (the acyclicity rules, the closed-world declaration rule, type conformance of initial values, flow/clause agreement) are listed as semantic rules at the foot of the grammar file, each tagged with the conformance level it applies to. The artifact extension is `.dataop`.

## Conformance levels

A model declares its conformance level in its header: `model pricing-engine strict { … }` or `model order-service observed { … }`. When omitted, the level is `strict`.

| | `strict` (default) | `observed` |
|---|---|---|
| Who writes it | a designer or a design agent | an extraction from code |
| Struct reference graph | shall be acyclic | cycles are findings |
| Lineage graph | shall be acyclic; every edge declared | cycles are findings; `derived` and `candidate` edges allowed |
| Operation dependency graph | shall be acyclic | cycles are findings |
| Effect declarations | closed-world, complete | complete as far as static analysis could see; blind spots are findings |
| Operation with no observable effect | rejected | a finding |
| Declared errors | everything a caller can see, propagated errors included | the operation's own raise sites; propagated errors are computed, as an upper bound |
| Write through a parameter | not allowed | allowed, and a finding |
| Uncertain dependency, external use, lineage source or entry (`?`) | not allowed | allowed |
| `opaque` type, `opaque` initial value | not allowed | allowed |
| External declarations, external use (`uses`) | allowed | allowed |
| Flow guards on the happy path | never | never — a body's branching that the flow cannot express is a finding, not a guard |
| Naming convention | checked on unquoted names | not checked |
| Evidence comments | optional | expected on every declaration |
| Findings | none to write | written where only the extractor knows the fact |

Every syntactic construct is legal at both levels; the levels differ only in which semantic rules reject a model and which merely report on it. A model that passes `strict` validation also passes `observed` validation with no findings. Lowering a code graph into an `observed` model and then tightening it into a `strict` one is the intended path from "what the code does" to "what the design says".

Relations:
- 1..1 "governs" relation with a model

### Findings

A finding is what an `observed` model says where the code does something the model cannot state, or something a `strict` model would reject. It is not an error: an `observed` model with findings is valid, and the count of its findings is its distance to `strict`.

Findings are of two kinds, and only one of them has to be written.

- A **recomputable** finding follows from the text of the model: a cycle, a `?`, an `opaque`, an operation no entry reaches. A validator reports it each time it runs, whether or not the file says so. An extractor may still write one, to say why: which interface a dispatch went through, which operation suggested a lineage.
- A **testimony** is a fact about the code that the text does not hold: a body that branches where a flow is straight-line, a call the extractor knows it could not see. Only the extractor can give it, so it shall be written.

A finding is written as a comment after the declaration, or the clause item, it is about:

```
operation total(): Money
  // source: src/main/java/com/acme/order/Order.java:52-61
  // FINDING: branching: iterates over `_.lines` (cyclomatic 2)
```

The form is `// FINDING: <code>: <text>`. The code comes from a closed list and the text after it is free. Like an evidence anchor, it is a comment to the grammar and a record to the tooling.

| Code | Kind | Reported when |
|---|---|---|
| `cycle` | recomputable | a struct reference, lineage, operation dependency or module cycle |
| `candidate-dependency` | recomputable | a dependency or an [external use](#external-use) marked `?` |
| `candidate-lineage` | recomputable | a lineage source marked `?` |
| `candidate-entry` | recomputable | an `entry?` |
| `opaque` | recomputable | an `opaque` type or initial value |
| `no-observable-effect` | recomputable | an operation with no return, no declared error, no external use and no write, its own or through its dependencies (see [Operation](#operation)) |
| `argument-mutation` | recomputable | a [write through a parameter](#write-through-a-parameter) |
| `dead` | recomputable | an operation no [entry](#entry-point) reaches |
| `missing-evidence` | recomputable | a declaration with no `// source:` anchor |
| `branching` | testimony | a body whose success path branches or loops, which no [flow](#level-2--flow) can show |
| `blind-spot` | testimony | something the extractor knows it could not see: reflection, a call site it dropped, generated code it did not expand |

Two extractions of the same code write the same testimonies in the same form, so they can be compared, and tightening can be followed by counting what is left. A `strict` model has no finding to write.

Relations:
- 1..1 "is about" relation with a declaration or a clause item
- 1..1 "has" relation with a code, from the closed list
- 1..1 "is of" relation with a kind: recomputable or testimony

## Model

A Data & Operation model is the top-level container. It groups modules and external declarations, fixes the conformance level, and optionally anchors the whole model to the domain layer it implements.

Relations:
- 1..1 "has" relation with a conformance level (`strict` by default)
- 1..n "contains" relation with modules
- 0..n "declares" relation with external declarations
- 0..1 "implements" relation with a domain bounded context or organization (the domain scope this model realizes)

## Module

A module is the unit of decomposition, mirroring the domain model's module concept. A module groups structs, global bindings, and operations that belong together, and the [states](#state) that hold between instances of its structs. References that cross a module boundary shall be qualified with the module name (`pricing.Money`).

A module's dependencies are **derived**, never declared: module A depends on module B when any struct, state, global binding, or operation of A references an element of B, or when an operation of A [uses](#external-use) B or an external struct of B. Under `strict` the derived module dependency graph shall be acyclic — this follows from, and is checked alongside, the acyclicity of the struct reference graph and the operation dependency graph. Under `observed` a module cycle is a finding.

Relations:
- 1..1 "belongs to" relation with a model
- 0..n "declares" relation with structs
- 0..n "declares" relation with states (those written at module level)
- 0..n "declares" relation with global bindings
- 0..n "declares" relation with operations
- 0..n "declares" relation with external declarations
- 0..n "depends on" relation with other modules (derived from element references)
- 0..1 "implements" relation with a domain module (implicit by naming or explicit)

## Composition: declarations as trait bundles

The surface syntax has a handful of keywords — `module`, `struct`, `global`, `operation`, `external` — and the writer never sees anything else. Behind each keyword, however, a declaration is not a node in a class hierarchy but a **sum of traits**: a small closed set of micro-capabilities, each contributing its attributes. The keyword picks the base bundle; the position of the declaration, the shape of its type and the `entry` modifier can add traits to it. This is what lets one construct be several things at once without a hierarchy having to place it — a global whose type is a function is a value holder *and* invocable; an operation written inside a struct is invocable *and* attached to that struct.

| Trait | Attributes contributed | Meaning |
|---|---|---|
| `Named` | `name` | has a name of its own |
| `Module` | `external` | is a unit of decomposition |
| `Type` | `external` | is a named data shape that other declarations can reference |
| `WithChildren` | *(marker)* | lexically contains declarations |
| `ChildOf` | `parent` | is lexically contained in a declaration |
| `AttachedTo` | `attachedTo` | semantically belongs to a struct (a method); may differ from `parent` |
| `Structural` | *(marker)* | holds a value; legal target of an access |
| `Typed` | `type` | has a declared type |
| `WithValue` | `initialValue` | has a declaration-site value |
| `Invocable` | `parameters`, `returnType`, `errors` | can be called |
| `WithStates` | `states` | holds named derived conditions, over its own instance or over named instances |
| `WithContract` | `requires`, `ensures` | has a contract |
| `WithFlow` | `flow` | has an ordered call flow |
| `Entry` | *(marker)* | has a caller outside the model |

| Declaration | Traits |
|---|---|
| `module` | Named, Module, WithChildren, WithStates |
| `struct` | Named, Type, WithChildren, WithStates |
| schema field | Named, Structural, Typed, ChildOf |
| `global`, at module level or written in a struct | Named, Structural, Typed, WithValue, ChildOf (`parent` is the module, or the struct) |
| `global` whose type is a function type | the above **plus Invocable** |
| `operation` at module level | Named, Invocable, WithContract, WithFlow, ChildOf |
| `operation` nested in a struct, or with `on` a struct | the above **plus AttachedTo** |
| `operation` nested in a struct with `on module` | the module-level bundle: `parent` is the struct, and it is attached to nothing |
| `entry operation`, at module level or attached | its bundle **plus Entry** |
| `external module` | Named, Module, with `external = true` |
| `external struct` | Named, Type, with `external = true` |

The trait vocabulary is closed and canonical. It is the level at which this model and a code graph extracted by static analysis meet: a lowering from such a graph maps each of its entities to the bundle above whose traits it carries, and a keyword is chosen from the bundle, never the other way round.

### Relations as edge kinds

Every relation between declarations is one of seven edge kinds. The clauses of the surface syntax each emit exactly one kind, so the relation graph of a model is fully determined by its text.

| Edge kind | From → To | Emitted by |
|---|---|---|
| `contains` | WithChildren → ChildOf | lexical nesting |
| `references` | Typed → Type | a field, parameter, return, global or function type naming a struct; a state's named instance |
| `invokes` | Invocable → Invocable, or → an external struct or module | `depends on`; a flow's call steps; `uses`, the call folded onto the external declaration (see [External use](#external-use)) |
| `accesses` (read, write, or both) | Invocable → Structural (a global, a receiver field, a field reached through a parameter) | `reads`, `writes`; a flow's write steps |
| `throws` | Invocable → error signature | `errors`; a flow's raise steps |
| `implements` | any → domain element | `implements`, `represents`, `corresponds to`, or the naming presumption |
| `derives from` | Type → Type (a struct of the model → a struct or an external struct) | `derives from`, one edge per source (see [Lineage](#lineage)) |

An edge may carry a **provenance**: `declared` (written in the model), `derived` (computed from other declared facts, such as a module dependency, or a lineage implied by a level-0 flow of the architecture model), or `candidate` (an uncertain dependency, external use or lineage source marked `?`, see [Dependency graph](#dependency-graph), [External use](#external-use) and [Lineage](#lineage)). Under `strict` every stored edge is `declared`. The `Entry` trait carries a provenance the same way: `declared`, or `candidate` when it is written `entry?` (see [Entry point](#entry-point)).

Edges are stored in the outgoing direction only. Inverse views — the callers of an operation, the readers of a global, the operations attached to a struct, the structs derived from a struct — are derived and never written.

## Data

Data in a Data & Operation model is JSON-like: the same scalar values as JSON, composed with arrays and maps. There are exactly seven type constructors and no others — no unions, no inheritance, no generics beyond the array element type.

### Type

A type is one of the following constructors:

| Constructor | Form | Meaning |
|---|---|---|
| Scalar | `string`, `number`, `boolean` | The JSON scalar values. `number` covers integers and decimals alike, as in JSON. |
| Array | `array<T>` | An ordered sequence, as a JSON array, whose elements all conform to the single element type `T`. Arrays are homogeneous — an array shall not mix element types. |
| Map | `{ field: T, … }` | A record of named fields, each with its own type. **Every field is required** — there are no optional fields. |
| Struct reference | `StructName` | A reference to a defined [struct](#struct) or [external struct](#external-declaration), possibly qualified (`pricing.Money`). |
| Function | `(T, U) -> R`, `(T) -> void` | A value that can be called: the parameter types in order and the return type, or `void` for a function that exists for its effects. This is what lets a [global binding](#global-binding) hold an operation. |
| Opaque | `opaque "…"` | A type the closed type language cannot express, carried as the verbatim signature string of the source it was extracted from (`opaque "java.util.Map<String, Object>"`). **`observed` only.** Nothing can be checked about an opaque value except that it is passed around whole. |
| Nullable marker | `T?` | Admits `null` in addition to the values of `T`. `null` is not a standalone type — it exists only through this marker. Applicable to any type. |

Constraints:
- A type shall not be a union: a field, argument, return, or array element has exactly one type.
- Absence of a value shall be expressed with the nullable marker, never by omitting a field: a map value always carries all declared fields, some of which may hold `null` when their type is nullable.
- `opaque` shall not appear in a `strict` model. Tightening an `observed` model into a `strict` one means replacing every opaque type with a struct that describes the shape actually used.

The type language is deliberately closed. Its purpose is to make every data shape in the model fully explicit and structurally comparable — two types are the same exactly when their constructor trees are the same. Opaque is the one escape hatch, and it is confined to extracted models precisely so that designed ones stay comparable.

### Struct

A struct is a **named data structure**: the model's unit of vocabulary. Arguments, returns, error payloads, and global bindings refer to data shapes by struct name rather than repeating structural types. A struct groups its data shape, the named conditions of an instance, and the operations that belong to it:

- a mandatory **`schema` block** — the fields, each a name and a [type](#type). This is the shape (a map type), the same field-list machinery as an inline map, given a name.
- an optional **`derives from` clause** — the structs its data is derived from: its [lineage](#lineage).
- an optional **`state` block** — zero or more named [states](#state), each a boolean predicate over an instance, alone or together with named instances of other structs.
- zero or more **nested operations** — [operations](#operation) written inside the struct, which are thereby [attached](#attachment) to it. Within a nested operation `_` denotes the receiver instance, exactly as it does in a state predicate. One written `on module` is the exception: it is contained in the struct and attached to nothing.
- zero or more **nested global bindings** — [global bindings](#global-binding) written inside the struct. Each holds one value for the whole model, not one per instance: it is not a field, the schema does not list it, and `_` does not reach it.

Constraints:
- Under `strict`, a struct's `schema` block shall only reference **previously defined** structs. There are no forward references and no recursion — a struct shall not reference itself directly or transitively. The struct reference graph is therefore a DAG, and every value described by the model is finite by construction. Under `observed` a cycle in the struct reference graph is a finding.
- The previous-definition rule applies to the `schema` block only. A nested operation's signature and a state's named instances may reference any struct of the model.
- A struct name shall be unique within its module.
- The operations written in a struct have names unique within it, overloads apart, and so do the global bindings written in it.

**Example.**

```
struct Money {
  schema {
    amount:   number
    currency: string
  }
}

struct Task {
  schema {
    name:   string
    status: string
  }

  state {
    "a pending task"   : _.status = "pending"
    "a completed task" : _.status = "done"
  }

  operation complete()
    writes { _.status }
    requires { _.status = "pending" }
    ensures  { _.status = "done" }
}

struct PriceList {
  schema {
    name:    string
    entries: array<PriceEntry>
  }
}
```

Relations:
- 1..1 "belongs to" relation with a module
- 1..1 "is shaped by" relation with a schema block (a map type)
- 0..n "declares" relation with states
- 0..n "owns" relation with attached operations (nested without `on module`, or declared elsewhere with `on`)
- 0..n "contains" relation with operations and global bindings written in it (containment, whatever they are attached to; a contained global is not a field)
- 0..n "references" relation with structs (under `strict`: previously defined ones only, forming a DAG)
- 0..n "derives from" relation with structs and external structs (one [lineage](#lineage) per source; the lineage graph is a DAG)
- 0..1 "represents" relation with a domain entity, value type, or enum (implicit by naming or explicit)

#### State

A state is a **named, derived condition** of one or several struct instances: a business-language label bound to a boolean predicate evaluated against the instances' own data. It is written in a `state` block, in one of two places:

- **in a struct** — the state is about an instance of that struct, which `_` denotes; `_.field` (a dot-path) reaches its fields. It may name further instances, of any struct, in parentheses after its label.
- **at module level** — the state is about several instances and none of them is the subject: every instance is named in parentheses after the label, each with its struct, and `_` is not in scope.

A named instance is a root of the predicate, as `_` is (`product.productId`). A state that names several instances holds, or does not hold, for a given combination of them. What relates one instance to another is said in the predicate itself, by comparing two paths (`entry.productId = product.productId`). There is no quantifier: a state names each instance it is about, so "an order all of whose lines are shipped" is not a state.

The predicate language is small and total — comparisons (`=`, `!=`, `>`, `<`, `>=`, `<=`) between a path and a literal or between two paths, `is null` / `is not null`, membership (`in { … }`), and the boolean connectives `and` / `or` / `not`. It has no function calls, no arithmetic, and — in a state — no reference to anything outside its instances: no global, no argument. The same predicate language, with more roots in scope, is what an operation's [contract](#level-1--contract) uses.

States are **derived, not stored**. A struct has no mutable "current state" field, no transitions, and no start state — a state simply *holds* or *does not hold* for given instances, computed from their data. Two states may hold at once; they need not partition the instance space. This is the deliberate difference from the domain model's Entity state machine (see DOMAIN-METAMODEL.md, State machine), which models stored, mutually exclusive lifecycle states connected by guarded transitions. Here, states are a read-only vocabulary for talking about data.

**Example.**

```
struct PriceEntry {
  schema {
    productId:    string
    unitPrice:    Money
    discountRate: number?
  }

  state {
    "discounted" : _.discountRate is not null
    "the entry of a product" (product: Product) : _.productId = product.productId
  }
}

state {
  "a product on discount" (product: Product, entry: PriceEntry) :
    entry.productId = product.productId and entry.discountRate is not null
}
```

Constraints:
- A named instance shall be typed by a struct of the model, qualified when it crosses a module boundary. The previous-definition rule of the `schema` block does not apply to it; a struct of another module is a reference and makes the module depend on that module (see [Module](#module)).
- A state written at module level shall name at least one instance. `_` shall appear only in a state written in a struct.
- A state label shall be unique within its struct, or within its module for a state written at module level. An instance name shall be unique within its state.

Relations:
- 1..1 "belongs to" relation with a struct or a module
- 0..n "names" relation with struct instances (each a name and a struct; 1..n at module level)
- 1..1 "is defined by" relation with a boolean predicate over its instances (`_` and the named ones)

### External declaration

An external declaration names a struct or a module that the model **references but does not describe**: a library type, a platform package, a service owned by another model. It is the closure device — every reference in the model resolves to something declared, and an external declaration is the honest way to declare what lies outside the model's scope.

- `external struct java.util.List` declares a struct with a name and nothing else: no schema, no states, no lineage, no operations. It can be referenced wherever a struct reference is legal and nothing can be said about its shape — it behaves as a nominal type. A struct described by another Data & Operation model is declared the same way, under its own module name (`external struct catalog.Product`); when the two models are analysed together it is identified with that model's struct by its key *(module, symbol)* (see [Convention](#convention)).
- `external module java.util` declares a module with a name and no declarations. It exists so that external structs have a module to belong to, and so that derived module dependencies on it are visible.

Exactly two things are external-declarable: types and modules. An external *operation* or *global* is deliberately not expressible: a call into a library is not a fabricated operation with an invented signature. It is recorded by the calling operation's `uses` clause, which names the external struct or module called into and nothing more (see [External use](#external-use)); the module dependency on the library is derived from it.

External declarations are legal at both conformance levels. A designed model may honestly depend on a library type; an extracted one always does.

Relations:
- 1..1 "belongs to" relation with a model or a module
- 0..n "referenced by" relation with typed declarations (derived)
- 0..n "used by" relation with operations (derived: the inverse of [external use](#external-use))
- 0..n "source of" relation with structs (derived: the inverse of [lineage](#lineage))

### Lineage

A lineage states that a struct's data is **derived from** data held elsewhere: a reporting table built from orders, a search index over products, the local copy of a read-only entity mastered in another context. It is written in the derived struct, after its schema, as a `derives from` clause listing the sources:

```
external module catalog
external struct catalog.Product

module pricing {

  struct Product {
    schema {
      productId: string
      name:      string
    }
    derives from { catalog.Product via "flow 12" }
  }

  struct ProductRevenue {
    schema {
      productId: string
      revenue:   Money
    }
    derives from { Product, ordering.Order via OrderEvents }
  }
}
```

Each source is one lineage: a `derives from` edge, stored outgoing from the derived struct (see [Relations as edge kinds](#relations-as-edge-kinds)). A source is either:

- a **struct of the model**, unqualified within its module and qualified across a module boundary (`ordering.Order`, `ordering` being another module of the same model);
- an **external struct**, which is how a struct described by another model is named (`catalog.Product`, see [External declaration](#external-declaration)). The other model is not named, only the struct's key; when the models are analysed together, the key joins them and the lineage graph continues across the boundary.

A source may name its **carrier** with `via`:

- a string, for a carrier this model has no element to name: conventionally a level-0 flow of the architecture model, cited by its number (`via "flow 12"`, see SOFTWARE-ARCHITECTURE-METAMODEL.md, Flow), or a medium (`via "nightly CSV export"`);
- a name, for an interface or a channel of the architecture model (`via OrderEvents`), resolved when that model is analysed alongside.

Lineage is **struct-level**. Which field comes from which field is out of scope, as it is in the architecture model: a field mapping would need a construct that assigns, where the [predicate language](#state) only states conditions, and as soon as a field is computed rather than copied (a revenue summed over order lines) it would need an expression, which nothing in this metamodel has.

**Provenance.** A lineage edge carries the [provenance](#relations-as-edge-kinds) every edge carries:

- Under `strict` every lineage is `declared`. A designer commits to where data comes from, and a tool never adds lineage to a designed model: that `quotePrice` returns a `Money` computed from a `PriceEntry` does not make that `Money` a copy of a `PriceEntry`.
- Under `observed` an extraction may write a **candidate** lineage, marked `?` like an uncertain dependency: `derives from { Order? }`. The usual evidence is an operation that receives or reads a value of one struct and writes a global or a receiver field that holds another. A [flow](#level-2--flow) makes the inference mechanical: a flow has no expressions, so the value of a `write` step leads back through the bind steps to the names it was made from, and each of those typed by another struct is a candidate source. Two structs are excluded: the written struct itself (an update from its previous value is not a derivation) and the structs its schema references (`Money` in `Invoice.total` is shape, not origin). What the flow shows is evidence of a derivation, not proof of a copy; hence `candidate`, and an evidence comment naming the operation.
- A lineage is `derived` when it follows from facts declared in other models: a level-0 flow `carries X as Y` into the system this model details, a struct of this model represents `Y`, and a struct of the model or an external struct corresponds to `X`, by `represents` or by naming. Under `observed` a tool may add such an edge. Under `strict` a level-0 flow with no matching declared lineage is a traceability gap, reported by audit.

**Constraints.**

- No struct shall derive from itself, directly or transitively: the lineage graph is a DAG. Under `strict` a cycle is rejected; under `observed` it is a finding, typically a two-way synchronisation, which means two places where the same truth can be changed.
- A source shall resolve to a struct of the model or to an external struct, never to an external module, a global binding or an operation. A source appears at most once in a clause.
- An external struct may be a source, never a derived struct: it has no body to write a lineage in, and where its data comes from is said by the model that describes it.
- `?` on a source shall not appear in a `strict` model.
- The lineage graph is separate from the struct reference graph: a struct may derive from a struct its schema does not reference, and sources are exempt from the previous-definition rule of the `schema` block. A source in another module is still a reference: it makes the deriving module depend on that module (see [Module](#module)).

**Checks enabled.** Each check is a query over the lineage graph, the [domain links](#traceability-to-the-domain-model) and, where one exists, the enterprise model (ENTERPRISE-ARCHITECTURE-METAMODEL.md, Data package). None is a parse-time rule. Under `observed` each runs on the declared and derived edges, then again with the candidates, so that a result resting on a candidate shows as one.

- **Impact.** The impact set of a struct is every struct that derives from it, directly or transitively, together with every operation that references, reads or writes one of them (the reverse reachability of the [dependency graph](#dependency-graph)). Across models, the walk continues through external structs, matched by key.
- **Classification propagation.** The Data & Operation model carries no classification; the enterprise model classifies schemas. When it does, unless a decision says otherwise, a derived struct is at least as sensitive as the most sensitive struct it derives from, and `personal` as soon as one of them is (the two parts of the enterprise classification); a derived struct classified differently with no such decision is reported.
- **Provenance.** Every struct that has identity (it represents an entity, an aggregate or a read-only entity) and every struct a global binding holds (as its type or as its array element type) is expected to have a system of record: it represents an entity or an aggregate of the context the model implements, other than a read-only entity, or it derives, directly or transitively, from a struct that does. An external source ends the walk inside the model: it is presumed mastered where it is described, and the walk continues there when that model is analysed alongside. A struct with neither a master nor a lineage is reported: nothing says where its truth lives.

**Traceability.** Two other metamodels state the same fact at a coarser grain:

- The domain model's read-only entity (DOMAIN-METAMODEL.md, Read-only Entity) is a lineage seen from the consumer's side, one hop long, between contexts: `sourced-from` names the upstream context or external system, not a struct. A struct that represents a read-only entity is therefore a derived struct: it should derive from at least one struct, and its sources should belong to the upstream that `sourced-from` names. Both are audited, not presumed. Lineage continues where `sourced-from` stops, since the upstream struct may itself be derived.
- The architecture model's level-0 flow (SOFTWARE-ARCHITECTURE-METAMODEL.md, Flow) states it between systems and between domain concepts: `flow 2 "Accounts" carries Account as Customer` says that customers are made from accounts. A lineage states it between structs and may cite the flow as its carrier (`via "flow 2"`). When it does, the two should agree: the source corresponds to the concept the flow carries, and the derived struct to the concept it becomes (the `as` target, or the carried concept itself when there is no `as`).

Relations:
- 1..1 "belongs to" relation with a struct of the model (the derived struct; never an external struct)
- 1..1 "derives from" relation with a source: a struct of the model or an external struct
- 0..1 "carried by" relation with a carrier: a label, or an interface or a channel of the architecture model
- 1..1 "has" relation with a provenance: `declared`, `derived` or `candidate`

## Global Binding

A global binding is a **named, mutable, typed variable**, written at module level or inside a struct. It declares a piece of shared state that operations may read or write. A global binding has exactly one type and exactly one **initial value** that shall conform to the declared type:

- for any type but a function type, the initial value is a literal, written in JSON notation;
- for a **function type**, the initial value is the name of an operation whose signature conforms to the function type. The global then holds that operation: it is a value holder *and* invocable, and it may be called through the binding by any operation that declares it in `reads`;
- under `observed`, the initial value may be **`opaque`**: the value is not known as a literal (see below).

A `strict` model therefore fully describes the starting state of the world, including which operation each function-valued global initially holds.

Global bindings are mutable, but mutation is never ambient: a global binding changes only through operations that explicitly declare it in their `writes` list (see [Operation](#operation)). Which operations touch which globals is thus a total, declared fact — the read/write access matrix of the model is closed and analyzable. A function-valued global is how the model expresses a swappable strategy without giving up that closure: rebinding it is a `write`, calling it is a `read`, and the effective dependency at the initial state is derivable from the declared initial value.

**Example.**

```
global standardPriceList: PriceList = {
  "name": "standard",
  "entries": []
}

global vatRate: number = 0.20

global rounding: (Money) -> Money = roundHalfUp
```

**Written in a struct.** A global binding may be written inside a struct, after its schema and its states: a class-level constant, a static field, a counter every instance shares.

```
struct Order {
  schema {
    id:     string
    status: string
  }

  global maxLines: number = 100
}
```

Its lexical parent is the struct, and nothing else changes: it holds one value for the whole model, it is not part of the schema, and operations read and write it through `reads` and `writes` like any global. It is referenced by `Struct.name` (`Order.maxLines`), qualified by module across a module boundary, and by its bare name inside the struct. Keeping it where it is written keeps its key *(module, symbol)* the one the code gives it, and lets two structs each have a `maxLines`.

**Unknown initial value.** An extraction often cannot give the initial value as a literal. Under `observed` it is then written `opaque`, in one of two forms:

```
global retryPolicy: RetryPolicy = opaque "RetryPolicy.exponential(3)"
global invoices: array<Invoice> = opaque
```

- `opaque "…"`: an initializer is written at the declaration and is not a literal of the type language. Its text is carried verbatim.
- bare `opaque`: nothing at the declaration gives the value. It is assigned in an initializer block, injected, or computed at start-up.

An `observed` model then describes the starting state only as far as its globals are not opaque. A predicate over an opaque global stays legal, but nothing can be evaluated at the initial state, and conformance to the declared type is not checked. When the global has a function type, the operation it holds is unknown, so every call through it is an [uncertain dependency](#dependency-graph). An `opaque` initial value shall not appear in a `strict` model: tightening writes the literal.

Relations:
- 1..1 "belongs to" relation with a module
- 0..1 "written in" relation with a struct (its lexical parent; it is not a field of it)
- 1..1 "is typed by" relation with a type
- 1..1 "is initialized with" relation with a literal value, or an operation when the type is a function type (shall conform to the type), or, under `observed`, `opaque`
- 0..n "read by" relation with operations (derived from operations' `reads` declarations)
- 0..n "written by" relation with operations (derived from operations' `writes` declarations)

## Operation

An operation is a **signature with declared needs and guarantees**: a name, typed arguments, at most one typed return, declared error signatures, and — beyond the signature — a complete declaration of what it needs:

- **depends on** — the other operations it calls upon to do its job;
- **uses** — the external structs and modules it calls into (see [External use](#external-use));
- **reads** — the global bindings whose value it consults, and, for an attached operation, the receiver fields it reads;
- **writes** — the global bindings it mutates, and, for an attached operation, the receiver fields it mutates.

These declarations are **closed-world**: an operation shall declare *every* operation it directly depends on, *every* external struct or module it directly calls into, and *every* global binding or receiver field it directly reads or writes. Nothing is accessed that is not declared. Transitive access is not re-declared — it is derivable by walking the dependency graph, which is the point: the direct declarations plus the graph give complete effect information for free.

An operation carries no body. What it may carry instead is a description of its processing at one of three levels — prose, contract, flow — defined in [Describing processing](#describing-processing). None of the three is a computation.

An operation shall have an **observable effect**: a return, a declared error, an external use, or a write. The write may be its own or that of an operation it depends on, directly or transitively. An orchestrator that returns nothing and only delegates declares no write of its own, since transitive access is never re-declared, and is observable through what it calls; a validator that returns nothing and only raises is observable through its errors. An operation with none of the four does nothing a caller could notice. Under `strict` it is rejected. Under `observed` it is a finding (`no-observable-effect`): either the code does nothing, or its effect lies where the extraction could not see.

Relations:
- 1..1 "belongs to" relation with a module
- 0..1 "attached to" relation with a struct (see [Attachment](#attachment))
- 0..1 "marked as" relation with an entry point (see [Entry point](#entry-point))
- 0..n "has" relation with arguments (each argument: a name and a type)
- 0..1 "returns" relation with a type
- 0..n "declares" relation with error signatures
- 0..n "depends on" relation with other operations (`declared` or `candidate`; under `strict`, shall form a DAG — see [Dependency graph](#dependency-graph))
- 0..n "uses" relation with external structs and modules (`declared` or `candidate`; see [External use](#external-use))
- 0..n "reads" relation with global bindings and receiver fields
- 0..n "writes" relation with global bindings and receiver fields, and, under `observed`, with fields reached through a parameter (see [Write through a parameter](#write-through-a-parameter))
- 0..n "requires" relation with preconditions
- 0..n "ensures" relation with postconditions
- 0..1 "describes its processing with" relation with a flow
- 0..1 "implements" relation with a domain operation (implicit by naming or explicit)

**Example.**

```
operation quotePrice(productId: string, quantity: number): Money
  errors {
    UnknownProduct
  }
  depends on { findPriceEntry, applyVat }
  reads { vatRate }
  requires { quantity > 0 }

operation registerDiscount(productId: string, rate: number)
  errors {
    UnknownProduct
    InvalidRate(min: number, max: number)
  }
  depends on { findPriceEntry }
  writes { standardPriceList }
  requires { rate >= 0 and rate <= 1 else InvalidRate }
  implements pricing.GrantProductDiscount
```

### Attachment

An operation may be **attached** to a struct: it is then a method of that struct, and within its clauses and predicates `_` denotes the receiver instance. Attachment is declared in one of two ways:

- **by nesting** — the operation is written inside the struct's block. Its lexical parent and its attachment are the same struct.
- **by the `on` clause** — the operation is written at module level (or inside another struct) with `on StructName` after its return type. Its lexical parent is where it is written; its attachment is the named struct. This is how an extension method, a receiver method declared in a separate file, or a Clojure `extend-type` is described without moving it.

A nested operation without `on` is attached to its enclosing struct. A nested operation *with* `on` is attached to the named struct, not the enclosing one — this is the one case where containment and attachment diverge, and the model keeps both.

A nested operation written **`on module`** is attached to nothing: a static method, a factory, a function that a class merely namespaces. It is contained in the struct and has no receiver, so `_` is not in scope in its clauses and predicates. `on module` is legal on a nested operation only; an operation written at module level is already attached to nothing.

```
struct Order {
  schema {
    id:     string
    status: string
  }

  operation create(id: string): Order on module
}
```

**Identity follows containment.** An operation's symbol is the path to where it is written, whatever it is attached to: attachment says whose instance `_` is, not what the operation is called. An operation written in a struct is referenced from elsewhere by `Struct.operation` (`PriceEntry.effectivePrice`, `Order.create`), qualified by module when it crosses a module boundary; inside that struct, the unqualified name suffices. An operation attached with `on` from elsewhere keeps the name of the place it is written in (`render`, written at module level `on Invoice`); in a [flow](#level-2--flow) it may also be called on a value of the struct it is attached to (`invoice.render()`).

An attached operation may declare receiver fields in `reads` and `writes` as `_.field` paths. Under the closed-world rule, an attached operation that mutates its receiver shall say so, field by field.

Relations:
- 0..1 "attached to" relation with a struct (none for a module-level operation without `on`, and for a nested one written `on module`)
- 1..1 "lexically contained in" relation with a module or a struct

### Entry point

An operation may be marked as an **entry point** by writing `entry` before its keyword:

```
entry operation quotePrice(productId: string, quantity: number): Money
  errors { UnknownProduct }
  depends on { findPriceEntry, applyVat }
  reads { vatRate }
```

The mark states one fact: the operation has a **caller outside the model** — a request handler, a message consumer, a scheduled job, a command line, a function a library exports. It says that the outside calls it, not how: the route, the topic or the schedule belongs to the interfaces and channels of the architecture model (see SOFTWARE-ARCHITECTURE-METAMODEL.md). A module-level operation and an attached one may both be entries.

`entry` is **declared, never derived**. "No operation of the model calls it" is a position in the [dependency graph](#dependency-graph), computable at any time, and it is not what the mark means. An operation that nothing calls and that is not an entry is dead; and an entry may also be a dependency of other operations — the same operation exposed to the outside and called from inside.

**Reachability.** Entries are where a walk of the dependency graph starts. The reachable set of an entry is everything it depends on, directly or transitively: what the outside can set in motion through it. Its effective reads, writes and errors are what that caller can cause and has to handle. An operation that no entry reaches, and that is not an entry itself, is reported as **dead**. This is an audit, not a validation rule, and it needs somewhere to start: on a model that marks no entry, it is not run.

**Uncertain entries.** A code graph does not carry the fact. It is read from what wires the code to the outside: an annotation, a route registration, a `main`. Under `observed`, an entry established on the declaration itself by a rule of the framework is written `entry`, with its evidence comment. One that a reader of the code inferred is written `entry?` and carries the `candidate` provenance, as an uncertain dependency does. The audit then runs on the firm entries, and again with the candidates, so that an operation kept alive only by a candidate shows as one. `entry?` shall not appear in a `strict` model.

**Domain link.** The mark is independent of `implements`. An entry need not implement a domain operation (a health check), and an operation that implements one need not be an entry (the handler that calls it is).

Relations:
- 1..1 "marks" relation with an operation (module-level or attached)
- 1..1 "has" relation with a provenance: `declared` or `candidate`
- 0..n "reaches" relation with operations (derived: the transitive closure of `depends on`)

### External use

An operation may call into what the model does not describe: a library, a platform API, a service another model owns. It says so with a `uses` clause, listing the [external structs and modules](#external-declaration) it calls into:

```
operation notifyCustomer(order: Order)
  depends on { renderReceipt }
  uses { mail.Mailer, java.time }
```

The clause states one fact per target: this operation calls into it. It does not say which operation of the target, how many times or with what, for the reason an external operation is not declarable: the model would have to invent a signature it does not own. A target is an **external struct** when the call is made on a type (`mail.Mailer`), and an **external module** when the code names no type (`Enum.map`, `os.path.join`) or the type could not be resolved.

`uses` is to the outside what `depends on` is to the inside, and the mirror of [`entry`](#entry-point): an entry is called from outside the model, an external use calls out of it. Each target emits an `invokes` edge from the operation to the external declaration, the call folded onto the type or the module that owns the callee (see [Relations as edge kinds](#relations-as-edge-kinds)).

**Closed world.** The clause falls under the same rule as the others: an operation shall list every external struct or module it directly calls into. A module's dependencies on external modules are derived from it (see [Module](#module)).

**Open effects.** What an external call reads, writes or raises is outside the model. The effective reads, writes and errors of an operation that reaches an external use, directly or through its dependencies, are therefore a **lower bound**, and a tool that reports them says so. An external use counts as an observable effect (see [Operation](#operation)): `notifyCustomer` returns nothing and writes nothing the model holds, and it is not a no-op.

**Flows.** A [flow](#level-2--flow) calls operations of the model only, so it does not show external calls: `uses` is declared, never derived from a flow, and the agreement between a flow and the clauses leaves it aside. A value obtained from an external call has no name in a flow. Where a flow needs one, the call is wrapped in a named operation of the model, which is the one that `uses` the external.

**Uncertain use.** Under `observed`, a target may be marked `?` when the call site was seen and its target could not be settled (`uses { java.time? }`). It carries the `candidate` provenance and shall not appear in a `strict` model.

`uses` is legal at both conformance levels: a designed model may honestly send an e-mail through a library.

Relations:
- 1..1 "belongs to" relation with an operation
- 1..1 "calls into" relation with an external struct or an external module
- 1..1 "has" relation with a provenance: `declared` or `candidate`

### Write through a parameter

Data in this model is value-like: an argument denotes a value, and an operation changes the world only through the globals and the receiver fields it declares in `writes`. Code is often written otherwise. A function receives an object, assigns one of its fields, and the caller sees the change:

```
operation markPaid(order: Order)
  // source: src/billing/payments.py:40-47
  writes { order.status }
  ensures { order.status = "paid" }
```

Under `observed`, a `writes` target may therefore be a **path through a parameter**: the parameter's name, then the fields that lead to the one written. No new syntax is involved. A target whose first segment names a parameter is such a path, a parameter being resolved before a global or a module.

- It states that the operation mutates the instance the caller passed, and that the caller sees the mutation. Caller and callee share the instance: this is the one place where an argument is not a value.
- It emits an `accesses` (write) edge to the field of the parameter's struct, the edge that `writes { _.status }` emits from an operation attached to `Order`. Effective writes are counted per struct field, not per instance: which instance was passed is known only where a [flow](#level-2--flow) shows the call.
- In `ensures`, the path denotes the field after the call, and `old(order)` the instance before it.
- It is an observable effect (see [Operation](#operation)).
- Only `writes`, and the `write` steps of a flow, take such a path. Reading an argument is not an effect and is not declared.

A write through a parameter shall not appear in a `strict` model, and under `observed` it is a finding (`argument-mutation`). Tightening decides where the mutation belongs: in an operation attached to the struct, which writes `_.status`, or in an operation that returns the new value and leaves its argument alone.

Relations:
- 1..1 "belongs to" relation with an operation
- 1..1 "goes through" relation with a parameter, typed by a struct of the model or by a map
- 1..1 "writes" relation with a field of that parameter's type

### Error signature

An error signature declares a named failure mode of an operation, with an optional data payload describing what accompanies the failure. Errors are part of the signature — a caller knows every way an operation can fail by reading its declaration, without any body to inspect.

The payload, when present, is a map of named typed fields (or a struct reference), following the same type language as everything else.

An error signature may be **bound to a precondition**: `requires { p else E }` states that the violation of `p` is signalled as `E` (see [Level 1 — Contract](#level-1--contract)). An error not bound to any precondition is raised on a condition the contract does not express — typically a failure discovered by a dependency, such as `UnknownProduct` surfacing from `findPriceEntry`.

What the declared errors cover depends on the conformance level. In a `strict` model they are everything a caller can see, the errors propagated from dependencies included. In an `observed` model they are the errors the operation's own body raises, each with the anchor of its throw site; what its dependencies may add is computed, not written (see [Dependency graph](#dependency-graph)).

When an operation implements a domain operation, its error signatures correspond to the domain's error events: an error raised by the implementing operation surfaces as the matching Error Event in the domain model (see DOMAIN-METAMODEL.md, Error Event). The correspondence follows the same implicit-by-naming rule as `implements`.

Relations:
- 1..1 "belongs to" relation with an operation
- 0..1 "carries" relation with a payload type
- 0..n "signals the violation of" relation with preconditions
- 0..1 "corresponds to" relation with a domain error event (implicit by naming or explicit)

### Describing processing

An operation never has a body, but it does need to say what it does. The metamodel offers three levels, each optional, each strictly more constrained than the previous, and each analyzable to the degree it is constrained. Pseudo-code is deliberately absent: it has no grammar to check against, no semantics two readers agree on, and it duplicates the real body one abstraction level up.

| Level | Construct | Checkable | Says |
|---|---|---|---|
| 0 | `:: "description"` | no | why the operation exists and the rationale behind its rules |
| 1 | `requires` / `ensures` | yes | what must hold before the call and what is guaranteed after |
| 2 | `flow` | yes | which declared operations are called with what, in what order, and where the failure exits are |

**Level 1 is the default.** Every operation that implements a domain operation, and every operation that writes, should carry a contract. Level 2 is for orchestrating operations — those whose value lies in the sequence of calls they make, typically application-service operations with several dependencies. Level 0 is for the reason behind a rule, which no predicate expresses. A leaf operation such as `applyVat` may legitimately carry none of the three: its signature and its `reads` already say everything a description language should.

#### Level 0 — Description

The description every concept carries (the `::` operator). One or two sentences of intent: *"Rounds half-up because the ledger does."* It is the right place for rationale and the wrong place for sequence — *"first we look up the entry, then we apply VAT"* is a flow written in a form nothing can check, and belongs at level 2.

#### Level 1 — Contract

A contract is a set of **preconditions** (`requires`) and **postconditions** (`ensures`), each a predicate in the [state predicate language](#state) with a wider set of roots in scope:

| Root | In scope in | Denotes |
|---|---|---|
| an argument name | `requires`, `ensures`, flow guards | the argument's value at the call |
| `_` | attached operations only | the receiver instance (its state after the call, in `ensures`) |
| a global in `reads` or `writes` | `requires`, `ensures`, flow guards | the global's value (after the call, in `ensures`) |
| `result` | `ensures` only | the returned value |
| `old(_)`, `old(g)` | `ensures` only | the receiver's or the global's value before the call |
| `old(p)` | `ensures` only, `observed` only | the instance passed as `p` before the call, for a parameter [written through](#write-through-a-parameter); a path through `p` then denotes the field after the call |

A **precondition** is an obligation on the caller. It may be bound to an error signature with `else`: `requires { rate >= 0 and rate <= 1 else InvalidRate }` states that the operation checks the condition and signals `InvalidRate` when it fails. A precondition without `else` is a pure contract — its violation is a caller defect, not a signalled failure. Every error named by an `else` shall be declared in the operation's `errors`.

A **postcondition** is a guarantee. It relates the result, the receiver and the written globals after the call to the arguments and to the `old` values before it. It may only mention globals the operation declares in `reads` or `writes`, and `old` may only be applied to `_`, to a global in `writes` or, under `observed`, to a parameter written through — there is no "before" to speak of for anything else.

Contracts mirror the domain model's preconditions and postconditions on operations (see DOMAIN-METAMODEL.md, Precondition and postcondition). When an operation implements a domain operation, the two contracts should be compatible: the implementing precondition no stronger, the implementing postcondition no weaker. Contract compatibility is a traceability audit, not a parse-time rule.

**Example.**

```
operation registerDiscount(productId: string, rate: number)
  errors {
    UnknownProduct
    InvalidRate(min: number, max: number)
  }
  depends on { findPriceEntry }
  writes { standardPriceList }
  requires {
    rate >= 0 and rate <= 1 else InvalidRate
  }
  ensures {
    standardPriceList.name = old(standardPriceList).name
  }
```

Relations (precondition):
- 1..1 "belongs to" relation with an operation
- 1..1 "is defined by" relation with a predicate over the arguments, the receiver and the readable globals
- 0..1 "signals" relation with an error signature (`else`)

Relations (postcondition):
- 1..1 "belongs to" relation with an operation
- 1..1 "is defined by" relation with a predicate over the result, the arguments, the receiver, the declared globals and their `old` values

#### Level 2 — Flow

A flow is an **ordered list of steps** describing the calls an operation makes. It is a sequence diagram in text, not an algorithm. Every step is one of exactly four forms:

| Step | Form | Meaning |
|---|---|---|
| bind | `name = callee(args)` | call a declared dependency and name its result |
| write | `write target = value [when p]` | store a value into a global or a receiver field (under `observed`, also a field reached through a parameter) |
| raise | `raise Error(payload) [when p]` | signal a declared error |
| return | `return value` | end with the named value |

Where `callee` is an operation of the model — module-level, `Struct.op`, `binding.op(…)` for a method on a bound value, `_.op(…)` for a method on the receiver, or a function-valued global — and every argument, value or payload field is a **name in scope** (a parameter, an earlier binding, `_`, a global in `reads`), a dot-path from one, or a literal.

Two rules keep a flow a description rather than a program:

- **No expressions.** A flow computes nothing: there is no arithmetic, no comparison outside a guard, no construction of values except by calling an operation that returns one. If a computation matters enough to mention, it gets a name and becomes an operation. This is a feature: it forces the decomposition into the open, where the dependency graph can see it.
- **The happy path is straight-line.** A `when` guard is legal only on `write` and `raise` steps. A bind step is never conditional and there is no branch, loop or alternative on the success path. If the success path genuinely branches, the branch lives inside a callee. Guarded failure exits are the one piece of control flow worth keeping, because they are exactly what a `throws` edge with a source anchor is evidence of.

**Agreement with the clauses.** When a flow is present, the operation's `depends on`, `reads`, `writes` and `errors` are **derivable from it**: every callee is a dependency, every `write` target is a write, every name read is a read, every `raise` is an error. The declared clauses and the flow shall agree — a callee absent from `depends on`, or a declared dependency the flow never calls, is a defect. In practice the writer keeps the clauses and lets the tool check them, or omits them and lets the tool fill them in. `uses` is the one clause a flow does not derive: a flow calls operations of the model only, so an [external use](#external-use) is always declared.

**Extraction.** A flow is what static analysis can honestly recover from a body: the outgoing invocations in source order give the bind steps, the assignments to globals and fields give the write steps, the throw sites give the raise steps. What it cannot recover — the branching of the success path — is what the `observed` level reports as a `branching` [finding](#findings) rather than smuggles into the flow as a guard.

**Example.**

```
operation quotePrice(productId: string, quantity: number): Money
  errors { UnknownProduct }
  depends on { findPriceEntry, PriceEntry.effectivePrice, scale, applyVat }
  reads { vatRate }
  requires { quantity > 0 }
  ensures  { result.currency = "EUR" }
  flow {
    entry = findPriceEntry(productId)
    unit  = entry.effectivePrice()
    gross = scale(unit, quantity)
    net   = applyVat(gross, vatRate)
    return net
  }

operation registerDiscount(productId: string, rate: number)
  errors { UnknownProduct, InvalidRate(min: number, max: number) }
  depends on { findPriceEntry, withDiscount }
  reads { standardPriceList }
  writes { standardPriceList }
  requires { rate >= 0 and rate <= 1 else InvalidRate }
  flow {
    raise InvalidRate(min: 0, max: 1) when rate < 0 or rate > 1
    entry = findPriceEntry(productId)
    write standardPriceList = withDiscount(standardPriceList, entry, rate)
  }
```

Reading the second flow: `UnknownProduct` never appears in a `raise`, yet it is a declared error — it surfaces from `findPriceEntry`. A flow declares the failures the operation *itself* signals; failures propagated from dependencies are declared in `errors` and derivable from the callees' signatures.

Relations (flow):
- 1..1 "belongs to" relation with an operation
- 1..n "consists of" relation with steps, ordered
- 0..n "calls" relation with operations (derived: one `invokes` edge per bind step)
- 0..n "writes" relation with globals and receiver fields (derived: one `accesses` edge per write step)
- 0..n "raises" relation with error signatures (derived: one `throws` edge per raise step)

### Dependency graph

The `depends on` declarations of all operations — together with the callees of every flow, which shall agree with them — form the model's dependency graph.

A dependency may be marked **uncertain** with a trailing `?`: `depends on { render?, renderHtml?, renderPdf? }`. An uncertain dependency records that the call site was observed but its target could not be resolved to a single operation — dispatch through an interface, a dynamic call, a function-valued global whose current value is unknown. Its edge carries the `candidate` provenance. Uncertain dependencies are **`observed` only**: a designed model commits to what it calls. An [external use](#external-use) may be uncertain the same way (`uses { java.time? }`).

Under `strict` the graph shall be **acyclic**: no operation depends on itself, directly or transitively — recursion and mutual recursion are not expressible. Together with the closed-world declaration rule, acyclicity makes the model fully analyzable by topological traversal:

- **Effective reads/writes** of an operation = its declared reads/writes ∪ the effective reads/writes of everything it depends on. When an [external use](#external-use) is reachable, the set is a lower bound.
- **Effective errors** of an operation = its declared errors, which shall include every error its dependencies can surface that it does not itself handle. The model does not express handling; the declared set is the caller's contract. This holds for a `strict` model; an `observed` one reads its declared errors differently (see below).
- **Impact of changing a struct or global** = the reverse reachability set in the graph.
- **Build/evaluation order** = any topological order of the graph.
- **Reachable set of an [entry](#entry-point)** = everything it depends on, directly or transitively. An operation in no entry's reachable set, and not an entry itself, is dead.

Under `observed` a cycle is a **finding**, reported with the operations on it, and the analyses above are computed on the condensation of the graph (strongly connected components collapsed) so that they remain well-defined.

**Errors under `observed`.** An extraction sees where an error is raised, not where it is caught, so it cannot write the caller's contract. The declared errors of an operation are then its **own raise sites**: facts, each with the anchor of its throw site. The union of the effective errors of its dependencies is computed and reported beside them, never written. The first set is a lower bound of what a caller sees and the second an upper bound; what separates them is the handling the model does not express. Tightening chooses, in the upper bound, the errors that do propagate, and declares them.

Constraints:
- Under `strict`, the operation dependency graph shall be acyclic; under `observed`, a cycle is a finding.
- An operation shall declare every operation it directly depends on (no undeclared calls).
- An operation shall declare every external struct or module it directly calls into (no undeclared call out of the model).
- An operation shall declare every global binding and receiver field it directly reads or writes (no ambient state access), and, under `observed`, every field it writes through a parameter.
- An operation shall have an observable effect: a return, a declared error, an external use, or a write, its own or that of a dependency. Under `strict` its absence is rejected; under `observed` it is a finding.
- Under `strict`, the declared errors of an operation shall include every error its dependencies can surface that it does not handle; under `observed`, they are its own raise sites.
- When a flow is present, its callees, write targets, read names and raised errors shall agree with the declared clauses.
- `?` shall not appear in a `strict` model.

## Traceability to the Domain model

The Data & Operation model is linked to the domain model through optional, per-element `implements`/`represents`/`corresponds to` relations. Each relation is implicit when names match (see [Convention](#convention)) and explicit otherwise; explicit declarations always override the naming presumption. All links are optional — a model may describe purely technical machinery with no domain counterpart.

| Data & Operation concept | Domain concept | Relation | Implicit rule |
|---|---|---|---|
| Model | Bounded context / organization | implements | model name matches context shortname |
| Module | Module | implements | same module name |
| Struct | Entity, value type, or enum | represents | same name (`Money` ↔ value `Money`) |
| Lineage | Read-only entity's `sourced-from` | agrees with | none: a struct that represents a read-only entity derives from a struct of the upstream its `sourced-from` names; audited, not presumed (see [Lineage](#lineage)) |
| Operation | Operation | implements | same name, compared word by word with case and case style ignored (`reserveStock` ↔ `ReserveStock` ↔ `reserve_stock`); an attached operation matches an operation owned by the represented entity |
| Precondition / postcondition | Precondition / postcondition | refines | via the enclosing operation's `implements`; compatibility audited, not presumed |
| Error signature | Error event | corresponds to | same name |

Traceability is directional: the Data & Operation model points at the domain model, never the reverse — the domain model remains free of implementation concerns. Coverage questions ("which domain operations have no implementing operation?") are answered by inverting the links mechanically. Because an `observed` model carries the same links, the same inversion answers "which domain operations does the code not implement?" directly from an extraction.

## Worked example: a designed model (strict)

A single-module model implementing part of a pricing domain module. The level is `strict` by default; the header could equally say so.

```
model pricing-engine implements pricing {

  external module catalog
  external struct catalog.Product

  module pricing {

    struct Money {
      schema {
        amount:   number
        currency: string
      }
    }

    struct Product {
      schema {
        productId: string
        name:      string
      }
      derives from { catalog.Product via "flow 12" }
    }

    struct PriceEntry {
      schema {
        productId:    string
        unitPrice:    Money
        discountRate: number?
      }

      state {
        "discounted" : _.discountRate is not null
        "full price" : _.discountRate is null
      }

      operation effectivePrice(): Money
        :: "The unit price after discount, before VAT."
        depends on { discount }
        reads { _.unitPrice, _.discountRate }
        ensures { result.currency = _.unitPrice.currency }
    }

    struct PriceList {
      schema {
        name:    string
        entries: array<PriceEntry>
      }
    }

    state {
      "a product on discount" (product: Product, entry: PriceEntry) :
        entry.productId = product.productId and entry.discountRate is not null
    }

    global standardPriceList: PriceList = {
      "name": "standard",
      "entries": []
    }

    global vatRate: number = 0.20

    global rounding: (Money) -> Money = roundHalfUp
      :: "Rounds half-up because the ledger does."

    operation roundHalfUp(price: Money): Money
      ensures { result.currency = price.currency }

    operation discount(price: Money, rate: number?): Money
      ensures { result.currency = price.currency }

    operation scale(price: Money, factor: number): Money
      requires { factor > 0 }
      ensures  { result.currency = price.currency }

    operation applyVat(price: Money, rate: number): Money
      depends on { roundHalfUp }
      reads { rounding }
      ensures { result.currency = price.currency }

    operation findPriceEntry(productId: string): PriceEntry
      errors { UnknownProduct }
      reads { standardPriceList }
      ensures { result.productId = productId }

    operation withDiscount(list: PriceList, entry: PriceEntry, rate: number): PriceList
      ensures { result.name = list.name }

    entry operation quotePrice(productId: string, quantity: number): Money
      errors { UnknownProduct }
      depends on { findPriceEntry, PriceEntry.effectivePrice, scale, applyVat }
      reads { vatRate }
      requires { quantity > 0 }
      flow {
        entry = findPriceEntry(productId)
        unit  = entry.effectivePrice()
        gross = scale(unit, quantity)
        net   = applyVat(gross, vatRate)
        return net
      }

    entry operation registerDiscount(productId: string, rate: number)
      errors {
        UnknownProduct
        InvalidRate(min: number, max: number)
      }
      depends on { findPriceEntry, withDiscount }
      reads { standardPriceList }
      writes { standardPriceList }
      requires { rate >= 0 and rate <= 1 else InvalidRate }
      ensures  { standardPriceList.name = old(standardPriceList).name }
      flow {
        raise InvalidRate(min: 0, max: 1) when rate < 0 or rate > 1
        entry = findPriceEntry(productId)
        write standardPriceList = withDiscount(standardPriceList, entry, rate)
      }
      implements pricing.GrantProductDiscount
  }
}
```

Reading the graph: `quotePrice` never declares `standardPriceList` or `rounding`, yet its effective reads include both — derived through `findPriceEntry` and `applyVat`. `applyVat` reads `rounding` and depends on `roundHalfUp`: the read is the call through the function-valued global, the dependency is the operation the global initially holds, and the two agree. `UnknownProduct` raised by `quotePrice` is its own declared error even though the underlying failure originates in `findPriceEntry`: every operation declares the full set of errors it can surface. `quotePrice` and `registerDiscount` are the model's two entries: every other operation is reached from one of them, so none is dead, and `findPriceEntry` is set in motion by both. `registerDiscount` is the only operation that can change any state, and the model says so explicitly — its flow, its `writes` and its postcondition all say the same thing from three angles. `"a product on discount"` is a state of the module, not of a struct: it holds for a product and a price entry together, and the comparison of their `productId` is what says they go together. `Product` is the pricing engine's copy of the catalog's product: its lineage names the source by its key, `catalog.Product`, declared external because this model does not describe it, and cites the level-0 flow that carries it. If the pricing domain declares `Product` as a read-only entity sourced from the catalog context, the struct represents it by naming, the provenance check is satisfied through the lineage, and the catalog model, analysed alongside, says which aggregate masters the product.

## Worked example: an extracted model (observed)

The same syntax, lowered from a Java codebase by static analysis. Everything the `strict` level forbids is legal here and becomes a finding: the opaque field, the opaque initial value of `invoices`, the uncertain dispatch, the guessed lineage of `Invoice`, the cycle between `bill` and `render`. Every declaration carries its evidence, and every finding its code.

```
model order-service observed implements ordering {

  external module java.util
  external struct java.util.List
  external struct java.util.Map

  module com.acme.order {

    struct Money {
      // source: src/main/java/com/acme/order/Money.java:8-40
      schema {
        amount:   number
        currency: string
      }
    }

    struct OrderLine {
      // source: src/main/java/com/acme/order/OrderLine.java:10-52
      schema {
        productId: string
        qty:       number
        unitPrice: Money
      }

      operation subtotal(): Money
        // source: src/main/java/com/acme/order/OrderLine.java:38-44
        reads { _.qty, _.unitPrice }
    }

    struct Order represents ordering.Order {
      // source: src/main/java/com/acme/order/Order.java:14-88
      schema {
        id:    string
        lines: array<OrderLine>
        meta:  opaque "java.util.Map<String, Object>"
      }

      operation total(): Money
        // source: src/main/java/com/acme/order/Order.java:52-61
        depends on { OrderLine.subtotal }
        reads { _.lines }
        // FINDING: branching: body iterates over `_.lines` (cyclomatic 2); no straight-line flow can show it

      operation addLine(line: OrderLine)
        // source: src/main/java/com/acme/order/Order.java:63-67
        writes { _.lines }

      operation addLine(productId: string, qty: number)
        // source: src/main/java/com/acme/order/Order.java:69-74
        depends on { addLine(OrderLine) }
        writes { _.lines }
    }

    struct Invoice {
      // source: src/main/java/com/acme/order/Invoice.java:9-33
      schema {
        orderId: string
        total:   Money
      }
      derives from { Order? }
      // FINDING: candidate-lineage: inferred from `bill`: it receives an Order and writes `invoices`, which holds Invoices
    }

    global invoices: array<Invoice> = opaque "new ArrayList<>()"
      // source: src/main/java/com/acme/order/OrderService.java:22

    entry operation bill(order: Order): Invoice
      // source: src/main/java/com/acme/order/OrderService.java:40-77
      errors { PaymentDeclined corresponds to ordering.PaymentRefused }
      depends on { Order.total, render? }
      uses { java.util.List }
      reads { invoices }
      writes { invoices }
      flow {
        amount  = order.total()
        // FINDING: candidate-dependency: `Renderer.render` dispatched through an interface; two implementations in scope
        raise PaymentDeclined when amount.amount > 10000
      }
      // FINDING: cycle: bill -> render -> bill

    operation render(invoice: Invoice): string on Invoice
      // source: src/main/java/com/acme/order/InvoiceRenderer.java:18-45
      depends on { bill? }
  }
}
```

A validation of this file recomputes most of its [findings](#findings) from the text: the cycle, the two `candidate` dependencies, the `candidate` lineage of `Invoice`, the two `opaque`. One it could not find by itself: the loop in `total`, which only the extractor saw, and that is why the `branching` finding has to be written. `bill` also `uses` `java.util.List`: appending to `invoices` is a call on a type the model does not describe, so the write is declared by `bill` itself, the call is recorded as an external use, and what the model knows of `bill`'s effects is a lower bound. Its one declared error is the one its own body raises; whatever `Order.total` and `render` could add would be computed, not written. Tightening the model into `strict` means resolving each finding — replacing the interface dispatch with the concrete callee or a function-valued global, breaking the cycle, confirming the lineage (an invoice is made from an order, so the `?` goes) or dropping it, replacing each `opaque` with what it stands for (the shape of `meta` actually used, the literal `[]` that `invoices` starts from), and lifting the loop into a named operation (`sumSubtotals(lines: array<OrderLine>): Money`) so the flow can call it. Each of those is a design decision the extraction surfaced rather than made. The audit adds one more. `bill` is the only entry, marked on the evidence of its declaration; it is also, if the candidate edge from `render` holds, called from inside, and the two do not conflict. Nothing it reaches calls either `addLine`: both are reported as dead, which here means code to delete or an entry the extraction did not see.
