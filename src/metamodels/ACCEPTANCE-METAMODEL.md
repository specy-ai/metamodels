# Acceptance metamodel

An **acceptance test** says, for one domain model, what the model decides when something happens to a state:
**given** these instances at this instant, **when** a reader invokes this command (or this event arrives),
**then** the command is accepted or refused, and these are its effects. A document of acceptance tests is
exported from a run, a generation's exact steps, so that what a reader saw the model do becomes a test a
project's code must pass. The code skills turn the document into tests of a stack (Java, TypeScript,
Clojure); the document itself names no stack.

Draft 1 of the format (`https://specy.ai/schemas/acceptance/1.json`). Until it is released, it may change;
after that, additive changes only.

## Convention

- A document of acceptance tests is **one JSON document**, in a file named `<name>.acceptance.json` (YAML
  read too). The schema is `src/schemas/acceptance.schema.json`; this page says what the schema cannot.
- It is written **against a model** (`model`, as a generation pins it): every entity, slot, state, command and
  event it names is one the `.domain` declares.
- Its states are a generation's: instances in the generation's individuals shape (GENERATION-METAMODEL.md,
  Individual), references `{ "$ref", "id" }`, slot paths as the generation's Convention spells them.
- A test asserts **what the model decides, and only that**: never an identity the run drew, an instant other
  than the clock or one derived from it, the interpreter's own wording, or a default value the run drew. A
  stub's result is given, not asserted (Given).
  Those are written as placeholders (Placeholders).

## Position in the Specy stack

```
.domain ──► run (specy run, the instances pane) ──► generation ──► specy tests ──► <name>.acceptance.json
                                                                                        │
                                                         code skills (a stack's tests) ◄┘
```

`specy tests <generation>` writes the document from the generation alone: no interpreter runs, since an exact
step already records what the model decided. The instances pane exports the same document with the same
function (`acceptanceTests` in the browser bundle).

## Document

| Property | Meaning |
|---|---|
| `name` | The document's name |
| `model` | The model the tests are written against, as the generation pins it (its `file` relative to this document) |
| `source` | The generation they were exported from (`generation`, its `sha256`), the steps exported (`from`, `to`), and, for a fork, its `parent` (`name`, `step`) |
| `stubs` | The written stubs that acted in the steps exported, as the generation lists them (their `file` relative to this document): a test runs with them |
| `tests` | The tests |

## Test

A test is a `name`, a `given`, and its `steps`, each a `when` and its `then`, with the `step` of the generation
it was exported from. Exported one per step (the default), a test is independent: its given is the state just
before its step. Exported as a sequence, one test holds every step in order, and each step starts from where
the ones before it left the state.

### Given

| Property | Meaning |
|---|---|
| `at` | The clock: the first step's instant |
| `individuals` | The instances the steps read, as they stood before the first step: a subset of the generation's state |
| `complete` | True when `individuals` holds everything the steps read |
| `notKnown` | The slots whose value before the step is not known (`target`, `path`): a later step of the history did not record exactly what it set |
| `answers` | What each stub the steps call answered, written or default: `target`, `arguments`, `result`. A test of the code answers its ports with them, by target and arguments, and runs no stub |
| `run` | The run options (GENERATION-METAMODEL.md, Run) |

The given has no log: nothing is due but what the steps make due. A stub's result is the stub's, not the
model's: it is given (`answers`), never asserted, and what the model makes of it is written literally, in the
then as in the answer. Its individuals are, in order of preference:

1. **The read set.** When every step records what it read (`reads`, GENERATION-METAMODEL.md, Exact steps):
   the instances the steps and their causes read, and the populations they read whole, each with its owner.
   `complete` is true. An instance a value of a step only names (an argument, a payload, a call's argument) is
   not in it: the then asserts the value as written, and nothing reads the instance. What a step changes or
   removes it has read, since it resolved it.
2. **The whole state**, when asked for (`specy tests --whole-state`). `complete` is true.
3. **The neighbourhood**, otherwise: the instances the steps touch (what they are about, their targets, the
   instances their arguments, payloads and calls name), each with its owner, plus every instance one of those
   references and every instance that references one of those. `complete` is false: a step that counts or
   quantifies over a population may read more.

The values of the given's individuals are literal: a placeholder is never in them.

Steps that the history does not record exactly do not spoil the given of a step that it does. The state before
an exact step is computed back from the individuals through the steps after it, and the slots an inexact step
after it may have set are listed as `notKnown` (then `complete` is false), the same slots a fork at that point
does not hold exactly. They are read from the model: what its operation may set (its `sets`, the state field
of each transition it takes) and what each operation or service it calls may set, on the instance the step is
about, or on every instance of the class when the log does not say which; a change the step lists with its
`from` is known, one it lists without it is not, and a transition it logs is a change of the state field
listed with its `from`: that field is known, and the given holds its `from`. Without the model, every slot of the instance it is about
that it does not list with its `from` is listed.

### When

One of:

- **A command**: `command`, its `arguments` as a reader gives them, the `operation` it runs (its label), the
  instance it is invoked `from` when that matters. A command identity that designates no instance (a
  `commandId`, the command's idempotence key) is left out: the model draws it.
- **An event**: `event`, its `context`, its `payload`, the instance it is `about`: an external event that
  arrives, or a temporal event that falls due.
- **A run to an instant**, in a sequence only: `runUntil`, an instant. The clock is run to it, and what the
  agenda brings due up to it runs: the reactions an earlier step made due after a latency, a deadline. Its then
  is its `causes` only, the steps that ran, in order.

`at` is the instant the step runs at, written only when the clock has moved since the given or the step before.
`runUntilQuiet: true` says that, after the step, what it made due runs until nothing is due now: the then's
`causes` are what ran, and with no `causes` nothing ran.

### Then

| Property | Meaning |
|---|---|
| `outcome` | `accepted` or `rejected`, for a command. An event has none |
| `rejection` | Why it was refused: `kind`, and the rule that refused it by kind (`precondition` with its `reason`, the model's `rejects` text; `invariant`; `field` and `constraint`; `machine`, its `from` states and the `state` the instance stood in), `unknown` when the precondition was not decided, `also` the other preconditions that failed |
| `transitions` | Each transition taken: `about`, `machine`, `from`, `to` |
| `created`, `removed` | The instances that exist from the step on, and those that no longer do |
| `changes` | Each slot set: `target`, `path`, `from`, `to` |
| `events` | Each event emitted: `name`, and the `payload` the model computes |
| `calls` | Each call to an operation the model gives no body: `target` and `arguments` (what the port received) |
| `returned` | What the operation returned |
| `defects` | The codes of the contradictions the model has in what the step ran (OPS-D…) |
| `alerts` | The alert-level invariants that do not hold after the step: `invariant`, `about` |
| `causes` | The steps the agenda ran because of this one (its reactions, and theirs) at its instant, in order, each a `step`, the `when` the agenda issued and its `then`. A step made due for a later instant is a test of its own; a refresh is not a cause |

**A then is closed.** Every list is matched whole: the step did what it lists, and nothing else. A list left
out is empty. A rejected step changes nothing: it has no `transitions`, `changes`, `created`, `removed`,
`returned` or `alerts`. Checks are not asserted.

A rejection's `reason` is asserted for a precondition only, since only that text is the model's; for the other
kinds the interpreter writes its own words, which a test never asserts. Neither are the bindings a precondition
could not resolve, or the paths it read that the state did not hold: they describe the state, not the rule.

### Placeholders

A value of a then (or of a when the agenda issued) that a test cannot write as a literal is one object with
one member:

| Placeholder | Stands for |
|---|---|
| `{ "$bind": "order1" }` | An identity the run drew: a created instance's. The name is bound where it first appears, and stands for the same value wherever it appears after, in this test |
| `{ "$now": "+2d" }` | An instant: the step's clock plus this offset (`+0s` for the clock itself) |
| `{ "$today": "+0d" }` | A date: the step's date plus this offset |
| `{ "$any": true }` | A value not asserted: a default value the run drew for a required slot no clause assigns (a change `by: "default"`). A stub's result, written or default, is not one: it is given, in `answers` |

The step's own clock is always `{ "$now": "+0s" }` (its date `{ "$today": "+0d" }`), so that a then does not
change with what the given happens to hold. Another instant or date the given holds, the when gives, or a stub
answered, is written as it is. One neither holds is written relative to the step's clock, whether the model derived it from
the clock (`now()`, a deadline's offset) or not: under the given clock both read the same value. An event's own
identifier is not written. Offsets compare by their length: `+0s` and `+0d` are one.

### Example

The orders example, three steps of a run (`examples/ecommerce/v2/tests/checkout.acceptance.json`, exported
from `checkout.generation.json` beside it): confirming a draft order is refused, since its payment is not
captured; the payment is captured; the order is then confirmed. The second test, its given shortened:

```json
{ "name": "Capture a payment: accepted",
  "given": { "at": "2026-10-31T14:21:52Z", "complete": false,
             "individuals": [ { "$entity": "Customer", "…": "…" }, { "$entity": "Order", "status": "draft", "…": "…" },
                              { "$entity": "Payment", "$id": "ace6fe03-…", "status": "pending", "…": "…" },
                              { "$entity": "Product", "…": "…" } ] },
  "steps": [ { "step": 29,
    "when": { "command": "CapturePayment", "operation": "Capture a payment", "arguments": { "paymentId": "ace6fe03-…" } },
    "then": { "outcome": "accepted",
              "transitions": [ { "about": { "$ref": "Payment", "id": "ace6fe03-…" }, "machine": "PaymentLifecycle", "from": "pending", "to": "captured" } ],
              "changes": [ { "target": { "$ref": "Payment", "id": "ace6fe03-…" }, "path": "status", "from": "pending", "to": "captured" } ],
              "events": [ { "name": "PaymentCaptured", "payload": { "paymentId": "ace6fe03-…", "orderId": "2758c65d-…", "capturedAt": { "$now": "+0s" } } } ] } } ] }
```

The first test's then is `{ "outcome": "rejected", "rejection": { "kind": "precondition", "precondition":
"paymentMustBeCaptured", "reason": "An order is only confirmed once its payment has been captured" } }`.

## Export

`specy tests <generation> [--from k] [--to n] [--sequence] [--whole-state] [--model F] [--out F]` exports the
steps `from` to `to` (by default: the steps after a fork's point, else from the first step a reader added, to
the last). Of those steps:

- a `command` step becomes a when, and so does an `event` step;
- an `edit` step is not a test: its patch is part of the state the later steps start from;
- a `refresh` step is neither a test nor a cause: it copies what its source's step decided, and that step's
  then asserts it;
- a step the agenda ran because of an exported one, at its instant, is that one's cause, and, exported one per
  step, also a test of its own, whose when is the command the agenda issued. One the agenda ran at a later
  instant (a reaction with a latency, a deadline) is a test of its own only, with its `at`; in a sequence, the
  steps the agenda ran in a row at later instants are one run to the last of those instants (`runUntil`),
  whose then lists them: written as commands, they would run twice, once from the agenda and once as given. A
  step the agenda ran because of a step before the sequence stays a when of its own, at its instant: the given
  holds no agenda, so it could not fall due in the test.

A step that cannot be run again is named and not exported: a step that is not exact (`exact: false`), and a
command step that does not record its arguments. The exact steps around it are. When none is left, nothing is
written (exit 1).

## Rules of the document

1. The steps of a test, and the causes of each, follow the source's order, within `source.from` to
   `source.to`.
2. A command's then has an `outcome`; an event's has none. A `rejection` is on a rejected step only; a
   rejected step has no `transitions`, `changes`, `created`, `removed`, `returned` or `alerts`; a `reason` is
   on a rejection of kind `precondition` only.
3. A then with `causes` is the then of a when that runs until quiet (`runUntilQuiet`), or of a run to an
   instant (`runUntil`), whose then has nothing but its `causes`.
4. A given's individuals hold no placeholder. A reader's when holds none but a `$bind` a then before it
   bound.
5. A given whose `complete` is true has no `notKnown`.
