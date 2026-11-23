# Generation metamodel

A **generation** is a set of instances of one domain model, kept with what reproduces it, what happened to
it and how it is shown. It is the document every tool that deals with instances reads and writes: the
generator, the `specy` CLI, the instance diagrams, the timeline, the interpreter.

Draft 1 of the format (`https://specy.ai/schemas/generation/1.json`). Until it is released, it may change;
after that, additive changes only.

## Convention

- A generation is **one JSON document**, in a file named `<name>.generation.json`. The schema is
  `src/schemas/generation.schema.json`; this page says what the schema cannot.
- It is always **synthetic** (`"synthetic": true`). A generation never holds data about real people.
- It is written **against a model**: every entity, slot, state, command and event it names is one the
  `.domain` declares. The schema checks the shape; the tools check the names against the model.
- Property names starting with `$` belong to the format (`$entity`, `$id`, `$ref`, …). Every other property of
  an instance is one of its slots, named as the model names it.
- A **slot path** names a slot or a part of one: the members of a value joined by dots
  (`totalAmount.amount`), an element of a list by its position in brackets, counted from 1 (`lines[2]`,
  `lines[2].total`). It is the one spelling used wherever the document points inside an instance: `$text`,
  a step's `changes`, a check's `path`, the `pairs` of a same value, a patch's `path`, `view.hide`.
- The instants of the document itself (`createdAt`, a step's `at`, a patch's `at`, `recipe.asOf`, the two ends
  of `recipe.horizon`) are RFC 3339 date-times with their offset (`2025-06-08T03:12:14Z`), the schema's
  `format: date-time`, which a validator must check.

## Position in the Specy stack

```
.domain ──┐
          ├──► generate ──► generation ──► instance diagram
.synth  ──┘        ▲             │  ▲
                   │             ▼  │
              (regenerate)   step / invoke / edit
```

A `.domain` says what can exist and what can happen. A `.synth` scenario says how many, over which period,
with which outcomes. A generation is one result: these instances, with this history. It is the only one of
the three that holds values.

## Generation

| Property | Meaning |
|---|---|
| `name` | The name it is stored and picked under; its file stem |
| `title`, `description` | For a reader |
| `kind` | `dataset`: instances generated from a scenario, usually many. `story`: a few named instances chosen to tell a journey |
| `synthetic` | Always `true` |
| `createdAt`, `createdBy` | When, and by whom or what |
| `model` | The model the instances are instances of: see Provenance |
| `recipe` | What reproduces the generation: see Provenance |
| `parent` | The generation it was forked from, and at which step |
| `warnings` | What the generator could not make hold or could not read |
| `individuals` | The instances: see Individual |
| `log` | What happened, in order: see Log |
| `checks` | Rules evaluated on instances: see Check |
| `sameValues` | Values held as copies rather than through a reference: see Same value |
| `patches` | Hand edits: see Patch |
| `stubs` | Code that stood in for what the model does not express: see Stub |
| `run` | How an interpreter ran the operations: its options and its scheduled injections; see Run |
| `view` | How it is displayed: see View |

## Provenance

`model` identifies the model in two ways; at least one is required.

- `sha256` is the SHA-256 of the model **file** as read. It changes with the encoding: the same model as DSL
  and as Markdown has two.
- `digest` is the SHA-256, in hexadecimal, of the model's **canonical JSON**: the parsed model (what
  `specy-domain parse` emits) without its top-level `$schema` and `parser` members, with the keys of every
  object sorted, arrays in their order, and no whitespace. It is the same for every encoding of a model and
  for every tool that computes it.

A generation whose model no longer has that `digest` (or, when it has none, that `sha256`) is **stale**: its
instances may no longer be instances of the model.

`model.file` is relative to the folder of the generation file; for a generation written to standard output,
to the working directory.

`recipe` names the `tool` and its `version`, and what the tool read: the `seed`, the `scenario` (a file with
its digest, or the document inline), the instant the instances are a snapshot of (`asOf`), the period
they cover (`horizon`) and whatever else it was given that changes what it writes (`options`, in the
tool's own words). The same recipe on the same model gives the same individuals and the same log.
`version` is the version of the tool that last produced the generation: a tool that produces it again
writes its own.

A generation therefore comes in two forms.

- **Recipe form**: it has neither `individuals`, nor `log`, nor `checks`, nor `sameValues`: nothing that
  is about instances it does not hold. A reader produces them from the recipe, then replays the `patches`
  on the result (Patch, Replay). A `view.cursor` of this form counts the steps the reader ends up with.
- **Carried form**: it has its `individuals`, which are the state after the last step, every patch that
  applies already applied, and may have its `log`. A reader takes them as they are and replays nothing.

Whether `individuals` is present is what tells the two apart. The carried form is required as soon as
something was done that neither the recipe nor the patches know about: a step added by invoking an
operation, or instances written by an author, as in a story.

## Individual

An individual is one instance of an entity, an aggregate or a read-only entity.

```json
{
  "$entity": "Order",
  "$id": "7f3d1ee2-5b0c-4e8a-9f21-6d3c8a7b4e15",
  "status": "delivered",
  "totalAmount": { "amount": 1380.46, "currency": "EUR" },
  "placedAt": "2025-06-07T22:56:42Z",
  "cancelledAt": null,
  "customer": { "$ref": "Customer", "id": "7a7cd291-8f4e-4a2b-b6d1-3c5e9f0a7d82" },
  "lines": [
    { "$entity": "OrderLine", "$id": "0c5e8b31-9d2a-4f6e-a1b7-3e8d5c2f9a40", "quantity": 2,
      "product": { "$ref": "Product", "id": "67f14a04-3b2c-4d9e-8f1a-5c6b7d8e9f01" },
      "productPrice": { "amount": 690.23, "currency": "EUR" },
      "total": { "amount": 1380.46, "currency": "EUR" } }
  ]
}
```

- `$entity` is the class's name, `$id` the identity value. An identity typed by a value type is written as
  that value's compact text: for a value type of one member, that member's value (`"C-1042"` for an
  identity `number : CustomerNumber` whose one member is `code : string`). The way back holds too: a value
  of that type names the same instance as its compact text, so `{ "code": "C-1042" }` and `"C-1042"` are one
  identity, for a reference, a same value, and a slot or a command field that designates the entity.
- `$context` names the bounded context. It is required when two contexts declare an entity of that name,
  and may be left out otherwise. A reference and an individual name the same instance when their entity and
  identity are equal and their `$context` are equal or one of them is left out.
- **Slots** are the other properties, one per field, reference and owned collection of the class, under the
  model's names. A slot the document leaves out is **not held**: the document does not say what its value
  is, which is not the same as saying it is null.
- A **scalar** is written as JSON has it: text, number, boolean. A date is `YYYY-MM-DD`, an instant ISO 8601
  with its offset, a decimal a number with at most six decimals. An enum member is written by its name, as the expressions of the
  model spell it, whatever value the model declares for it (`express`, not the `2` of `express = 2`). An
  absent optional value is `null`.
- A **value type** is an object of its members, nested as deep as the model nests them.
- A **reference** is `{ "$ref": "<Entity>", "id": <identity> }` (with `$context` under the same rule as
  above). A reference that allows one target is that object, or `null` when it points at nothing; one that
  allows several is a list, empty when it points at nothing. Where one string must name an instance, its
  **key** is `<Entity>:<id>`.
- A reference **accepts** the class the model declares for it. When that class is a read-only entity, it
  also accepts an instance of the bounded context the read-only entity is sourced from: a generation need
  not hold the projection, and the reference then goes straight to the source of truth.
- An **owned collection** is a list: of individuals for the child entities of an aggregate, of plain objects
  for a collection of value types. An owned individual appears inside its owner and nowhere else.
- An individual is therefore either **of its own**, one of the top-level `individuals`, or **owned**,
  nested in a collection of its owner.
- The **name of an owned collection** is the name of the reference that declares it (`lines : OrderLine
  1..N`). An aggregate may also list child entities without naming a collection (`entities { Shipment }`):
  a generator then uses the name the model's own expressions use for it when there is one, else the child
  entity's name with a lower-case initial; the author of a story may choose the name. A reader recognises
  such a collection by what it holds, individuals of a child entity the class declares, and not by its name.
- `$count` gives, by slot name, the size of a collection of which the document holds only some elements
  (`"$count": { "lines": 152 }` next to a `lines` list of one). Without it, a list is complete.
- `$label` is a short human handle. Left out, a reader derives one (a name-like field, else the class and
  the start of the identity).
- `$partial: true` marks an instance the generation knows only by identity and label. It is referenced, and
  lies beyond what the generation describes.
- `$description` is a sentence about this instance, for a reader.
- `$text` gives a display text for some slots, by slot path (`"totalAmount": "1 380,46 €"`). The slot keeps
  its raw value: `$text` never replaces it.

Every individual appears once. Two individuals never share `$entity`, `$context` and `$id`. The order of
the `individuals` carries no meaning; a tool keeps it where it can.

## Log

The log is what happened, in order. Each entry is a **step**; `step` numbers start at 1 and increase by one.

| `kind` | A step is |
|---|---|
| `command` | An operation run on an instance, `accepted` or `rejected` (`outcome`), with what it caused |
| `event` | An event no command of this generation raised: a temporal event falling due, an external event arriving |
| `refresh` | A read-only projection brought up to date from its source: `projection` names the read-only entity and the entity it copies; `rejected` (`outcome`) when its projection stub fails |
| `edit` | A hand edit: `patch` is its index in `patches` |

A step says when it happened (`at`, on the generation's clock), which instance it is about (`about`) and,
when another step triggered it, which one (`causedBy`: the step, and the event of that step). A step may be
about an instance the `individuals` no longer hold: that step, or a later one, removed it.

A step of kind `refresh` is about a whole projection, not about one instance: it has no `about` and no
`operation` (no operation of the model ran), names the read-only entity in `projection` (with its `source`
and, in `by`, the service the model names as projecting it), and says what the run did in `created`,
`removed` and `changes`. Until the step that creates it, an instance of a projection does not exist in its context,
whatever its source holds.

A refresh is accepted: it leaves `outcome` out, or says `accepted`. No rule of the copies rejects it, since the
source has decided; the copies' invariants, and the agreements that read them, are evaluated as checks. Only a
projection stub (Stub) can reject one: a stub that fails or breaks its contract rejects the refresh **as a
whole**. The step then records `outcome: rejected`, its `rejection` (kind `service-failure` when the stub
declared the failure, `stub-error` when it broke its contract) and its `calls`, and changes nothing: no
`created`, `removed` or `changes` entry, every copy keeping what it had. The next change of a source makes
another refresh due.

```json
{ "step": 7, "at": "2026-03-02T09:00:00Z", "kind": "refresh", "origin": "agenda",
  "projection": { "entity": "Product", "context": "Storefront", "source": { "entity": "Product", "context": "Ordering" } },
  "outcome": "rejected",
  "rejection": { "kind": "stub-error", "reason": "the stub of Storefront.Product.projection failed: the feed is down" },
  "calls": [ { "target": "Storefront.Product.projection", "arguments": { "$ref": "Product", "id": "a1" },
               "stub": "Storefront.Product.projection" } ],
  "events": [], "causedBy": { "step": 6 } }
```

A step of kind `command` names the `operation` that ran, by its label or name in the model, and the
`command` that triggered it when the model declares one. An operation may run without a command: the step
then has an `operation` and no `command`.

An accepted step carries what the operation did: the `transition` it took in the instance's state machine,
the instances it `created`, the slots it set (`changes`), the `events` it emitted. A rejected one carries the
`rejection`: the precondition, its condition, the state the instance stood in, and the reason the model
gives. A step an interpreter appends says more (Exact steps, below).

```json
{ "step": 3, "at": "2025-06-08T03:12:14Z", "kind": "command", "outcome": "accepted",
  "about": { "$ref": "Order", "id": "7f3d1ee2-5b0c-4e8a-9f21-6d3c8a7b4e15" },
  "operation": "Confirm an order after payment",
  "command": { "name": "ConfirmOrder" },
  "transition": { "machine": "OrderLifecycle", "from": "draft", "to": "confirmed" },
  "changes": [ { "target": { "$ref": "Order", "id": "7f3d1ee2-5b0c-4e8a-9f21-6d3c8a7b4e15" },
                 "path": "confirmedAt", "to": "2025-06-08T03:12:14Z" } ],
  "events": [ { "name": "OrderConfirmed" } ],
  "causedBy": { "step": 2, "event": "PaymentCaptured" } }
```

**State as of a step.** The `individuals` are the state after the last step, and each step starts where the
steps before it left its instances (rule 15). The state after step *k* is
obtained by undoing the steps after *k*, last first: a `changes` entry puts back its `from`, a `created`
instance does not exist yet, a `removed` instance exists again as the step holds it, a `transition` puts
back its `from` state. In an exact step, a change without `from` is of a slot the instance did not hold:
undoing it removes the slot. A `created` instance may be an owned one: it is taken out of the collection
that holds it.

**Exactness.** A step read from a generator's log that does not record everything the command set carries
`"exact": false`: its `changes` may be incomplete, and a slot it does not list keeps, at earlier steps, the
value it has at the end. A step produced by the interpreter is exact.

**Cursor.** A view looks at the generation as of one step (`view.cursor`); 0 is before the first step.
Left out, the view looks at the last step, and keeps doing so when the log grows. A rule evaluated at an
earlier step reads the state as of that step: where a slot's value then is not known (Exactness), the slot
is not held, and a rule that reads it is not decided.

### Exact steps

An interpreter that runs the model's operations appends exact steps, and records in them what a generator
reading its own log may not know:

- **Several transitions.** An operation that takes part in several machines of its instance takes a
  transition in each, and an operation it calls inline on another instance takes that instance's: the step
  lists them all in `transitions`, each with the `about` of its instance when it is not the step's. A step
  has `transition` or `transitions`, never both. Undoing the step puts back the `from` of each, on its
  instance.
- **Why a command was refused.** `rejection.kind` says which rule refused it: `malformed` (an argument
  missing, of the wrong type or breaking a constraint), `no-target`, `not-found`, `not-in-state` (no
  transition leaves the current state on this operation), `precondition`, `transition-precondition` (every
  candidate transition has a failing precondition), `invariant` (a rejection-level invariant), `constraint`
  (a value assigned breaks a field constraint), `callee` (an operation called inline was refused),
  `service-failure` (a stub declared that the capability failed) and `stub-error` (a stub broke its
  contract). Only a precondition's `reason` is the model's `rejects` text; for the other kinds the tool
  writes it. A precondition that was neither true nor false refuses the command too: `unknown: true` says
  so, since the model's reason may not describe that case, `unresolved` names the bindings that could
  not be resolved (`Customer`, for a command naming a customer no instance has) and `notHeld` the paths it
  read that the document does not hold (`Customer.status`). A refusal by an invariant names it
  (`invariant`); one by a field constraint, of a value assigned or of an argument, names the `field` and the
  `constraint` as the model spells it (`max(1000)`). One by the machine (`not-in-state`) names the
  `machine` that refused, the first when several did, and the states it leaves `from` on this operation,
  beside the `state` the instance stood in: a reader words the refusal from them, not from the `reason`. Every precondition is
  evaluated: the first that fails is the rejection, and `also` lists the others that failed, in the order
  they are written.
- **What the model contradicts.** `defects` lists, by code and message, where the model contradicts itself
  in what the step ran (a transition at odds with an assignment, a postcondition that turns out false), and
  the rule that was applied: the step stands as recorded.
- **Alerts.** An invariant declared with enforcement `alert` that does not hold after an accepted step is
  listed in its `alerts` (the invariant and its instance): the step stands, and the instance's check of that
  rule is broken.
- **Calls.** `calls` lists each call the step made to an operation the model gives no body, in the order
  made: its `target` as the model names it, its `arguments`, its `result` and the `stub` that answered. `stub`
  on the step names one stub only; `calls` holds them all.
- **What the operation returned.** `returned` is the value of the operation's `returns` clause, for an
  accepted command.
- **What the step read.** `reads` lists, in the order first read, each instance the step read, as a
  reference: its target, and each instance a `resolves`, a path, a precondition, a rule, a guard or a stub's
  state view reached; a path reads each instance whose reference it follows, but one that reads only a
  reference's identity (`Order.customer.id`) does not read the instance referenced, since the reference holds
  the identity.
  A class the step ranged over whole is one entry, `{ "all": "Product" }`: a quantifier, a count, a
  population, a repository operation other than `getById`, a `resolves` that looks for the instances
  pointing at one, even when it finds none; an instance of such a class is not listed apart. A refused step
  has one too. It is what an acceptance test's given must hold (ACCEPTANCE-METAMODEL.md); left out, it was
  not recorded.
- **Values the model did not compute.** A change's `by` says who gave its value: `default` for the value a
  creation gives a required slot it leaves unassigned (the step's instant for a `datetime`), or the
  operation of the stub that did.

### Who added a step

A step says what added it (`origin`). Left out, it is `recipe`: the generator wrote it from the recipe. The
others are a reader's, named by the action that executed the step:

- `invocation`: a command the reader invoked (from a card, `specy run --command`), accepted or refused;
- `agenda`: an item a run executed (the next steps, until nothing is due, until an instant): a reaction's or
  a call's command, a deadline, a tick, a delivery, a refresh;
- `injection`: an external event the reader raised, now or when its scheduled time came;
- `edit`: a hand edit. Every step of kind `edit` is one, written or not.

The recipe's steps come first: once a step is a reader's, every later step is one too. A generation can be
produced again from its recipe, its patches replayed (Patch, Replay), when its log holds no `invocation`,
`agenda` or `injection` step; one that holds some is extended again by replaying them on what the recipe
gives, and is kept in the carried form, as Provenance says. A fork keeps the origins of the steps it copies.

### Probes

A generator may refuse commands on purpose, to show that a precondition refuses them: negative fixtures, not
history. Such a step is a rejected `command` step marked `probe: true`. It has no consequences: it raises no
error event (`events` is empty), no step is caused by it, and it records nothing a replay would apply (no
`changes`, `created`, `removed`, `transition` or `transitions`, no `returned`). A replay passes over it, and
the state as of a probe is the state before it.

## Check

A check is a rule evaluated on one instance: `about`, a `label` short enough to be drawn on a card, whether
it `holds`, and the `detail` that shows why. `path` narrows it to a slot, or to an element of an owned
collection, which has no identity of its own (`lines[2]`, the index starting at 1). It says what the rule
is about, not where it is drawn: a check stays a check of its instance. `source` names the declaration of the model it comes from: an
`invariant`, an `agreement`, a `precondition`, a `derivation`, a field `constraint`, or a `note` when the
rule is stated by the author of a story and not by the model.

`source.name` is the declaration's name, as the model gives it. A tool may qualify it with what the
declaration is nested in, outermost first and joined by dots: the class, then a state or a field
(`Order.shipped.hasTrackingNumber`). A name and a longer one that ends with it after a dot name the same
declaration: two checks of one instance with the same `source.kind` and such names are checks of the same
rule.

`enforcement` says what the model does when the rule is broken: `rejection`, `compensation` or `alert`,
the strategy an invariant declares; `rejection` for a precondition and for a field constraint. It is left
out when nothing enforces the rule: an agreement, a derivation, a note. A reader may show a broken rule the
model rejects differently from one it only reports.

A rule that compares decimals compares them as they are written: two numbers that differ by half a
millionth or less are equal. A quotient that does not end (43 / 15) is written 2.866667 and still equals
what it was computed from.

A check is written only for a rule the document can decide. A rule that reads a slot the instance does not
hold, or an instance the document does not hold (a `$partial` individual, a reference pointing beyond the
generation, rule 2), is not decided: it gets no check, neither holding nor broken.

A check is about the state after the last step, never about an earlier one: a rule that held before a
step the instance has since taken is not a check of the document. A `precondition` is therefore written
for an operation the instance could run next, one whose transition leaves the state it stands in: the
check says whether that operation would be refused now, and its `source.name` names the operation
(`Order.Ship a confirmed order.addressKnown`). A precondition that reads a value of the command is not
decided: the document holds no command yet.

## Same value

Two instances may hold the same value in two places: a date typed again in another application, an amount a
payment copies from its order. A reference may or may not join the two; what matters is that the value is
held twice. `sameValues` records it: `from` holds a copy of what `to` holds,
and each of `pairs` is a slot path of `from` and the slot path of `to` it equals. Either side may be the
instance's identity, named by the field the model declares as the identity (its value is the `$id`): a
licence number copied into a result line is the same value as the identity of the person. A tool that writes a
`sameValues` entry has checked that the values are equal.

Two values are **the same** when they are equal as JSON values, decimals at the precision they are written
with (Check). A copy often changes the kind of a value on its way: a number kept as a text, a date kept as
a text. So two scalars of different kinds are also the same when they are written the same: `214` and
`"214"`. A value of one member is the same as a scalar when its member is: `{ "code": "C-1042" }` and
`"C-1042"`. `110` and `"110.00"` are not. A number has one writing, the shortest that reads back as that
number (`1.1`, never `1.10`), and `null` is the same as nothing but `null`. The precision of decimals is
between two numbers only: `"214"` and `214.0000001` are not written the same.

## Patch

A patch is one hand edit: what was changed (`op`, `target`, `path`, `value`), when (`at`, the instant on
the editor's clock, not the generation's) and, optionally, by whom or what (`by`). It is made on the state
after the last step.

`patches` holds them in the order the edits were made. That order, the order of the array, is the one every
tool follows, whatever their `at`.

| `op` | Effect |
|---|---|
| `set` | The slot at `path` of `target` takes `value` |
| `relink` | The reference at `path` of `target` points at `value` |
| `add` | `value` is created: an instance of its own, or the last element of the collection at `path` of `target` |
| `remove` | The instance `target` is deleted, or the element at `path` of `target` |

`target` is always an instance, by its reference. An owned individual has an identity and is a target like
any other. An element of a list of values has none and is reached from its owner by a slot path
(`tags[2]`).

### Paths

- A path is read on the state the earlier patches left: it names slots and positions as they stand after
  them.
- A path never enters an owned individual. A slot of a child entity is edited with the child as `target`.
- A path never goes through a member that is null or absent (`shippingAddress.city` when there is no
  shipping address): set the whole value instead.
- A slot the model types as a set (`set<string>`) is written as a list, and its elements are named by
  their position in that list.
- A position is not an identity. After a regeneration, an index may name another element than the one the
  author of the patch saw: a patch on an element of a list of values is the most fragile kind.

### set

`path` names a field, a member of a value (`totalAmount.amount`), an element of a list of values
(`tags[2]`) or a whole list of values. `value` is the new value, in the spelling of an individual.

- `null` empties a slot that holds one value. A list is emptied with `[]`.
- A whole list that is set is complete: the `$count` of that slot, if there was one, is removed.
- `$label` and `$description` are set the same way; `null` removes them.
- A `set` reaches nothing else: not an identity (`$id`, `$entity`, `$context`, or the field the model
  declares as the identity), not a reference (that is `relink`), not a collection of child entities (that
  is `add` and `remove`).
- The `$text` of the instance loses its entry for that path, for every path under it and for every path it
  lies under: a display text is never shown for a value it was not written for.

### relink

`path` names a reference, and nothing but a reference. `value` is a reference or `null` when the model
allows one target, the whole list of references when it allows several (`[]` for none). The instance
pointed at need not be in the generation (rule 2). A list that is relinked is complete: the `$count` of
that slot, if there was one, is removed.

### add

- Without `path`, `value` is an individual of a class that is not owned (an entity, an aggregate, a
  read-only entity). It becomes one of the `individuals`, and `target` is its reference. Its identity is
  one no individual of the class and context holds, except a `$partial` one, which the new individual
  replaces.
- Every individual an `add` brings, the one it creates and those nested in it, comes under an identity no
  individual of its class and context holds. An identity freed by a deletion may be used again.
- With `path`, `path` names an owned collection by its slot, without an index: child entities, or a list
  of values. It never names a reference, whose list changes by `relink`. `value` becomes the last element:
  an individual of the class the collection holds, or a value. When the model types the slot as a set, a
  value it already holds does not apply.
- A `$count` on the collection grows by one.
- An editor adds an individual, or a value, that holds every slot its class declares: a value, or `null`
  where it has none to give. A slot left out would be not held, and the rules that read it could not be
  decided: a required slot that is `null` shows as broken, one that is not held shows nothing.

A duplicate is an `add` whose `value` copies another instance under new identities, its own and those of
the individuals it owns. A reference from the copy to the original, or to an individual the original owns,
points at their copies; every other reference is kept. The copy keeps the `$text` of the original, whose
values it shares, and takes a `$label` that tells it from the original, or none.

### remove

- Without `path`, the instance `target` is deleted with everything it owns, wherever it stands: among the
  `individuals`, or inside its owner. A `remove` has no `value`.
- With `path`, `path` ends with a position in a list of values, and that element is deleted (`tags[2]`).
  A child entity is never removed by its position: it is a target.
- A `$count` on the collection that held it shrinks by one.
- References to a deleted instance are left as they are. They now point at an instance the `individuals`
  do not hold (rule 2). The tool that applies the patch tells its user which references those are; the
  document records nothing more, since they can be found again.

### When a patch applies

An edit is free with the rules and bound by the structure.

- **Structure** is what makes the instances instances of the model. The target exists (for an `add`
  without `path`: does not exist yet, or is `$partial`). The path names a slot the class declares, of the
  kind the operation reaches (see set, relink, add, remove) and, with an index, an element the list holds.
  The value is of the slot's kind: a text, a number, a boolean, a date, a member of the enum, an object
  with members of the value type, a list where the slot is a list. A reference points at a class the
  reference accepts (Individual). The slots of an added individual fit in the same way. A patch that does not fit the
  structure **does not apply**.
- **Rules** are the model's constraints, invariants, multiplicities and agreements: a required slot emptied,
  a bound exceeded, the last line of an order removed. A patch that breaks a rule applies. The checks are
  evaluated again after it, and the rule it broke shows as not holding.

An editor refuses an edit that does not fit the structure: no patch is made. A patch stops applying later,
when the generation is produced again.

### Replay

A generation is produced again from its recipe, with the same model or with a newer one, by a tool that
knows the recipe's `tool`. The patches are then taken in order. Each either applies, and loses its
`skipped` if it had one, or does not, and gets one: the reason, in a sentence. A later patch is tried
whatever happened to the earlier ones.

A skipped patch stays in `patches`, at its place. It changed nothing and has no step. It is never removed
by a tool on its own, only by its author.

A generation whose `log` holds a step that neither its recipe nor its patches produce, an operation invoked
by hand, cannot be produced again. It stays as it is, stale when its model changed.

### What an edit leaves behind

A tool that applies a patch keeps the rest of the document true.

- **Log.** In the carried form, a patch that applied has one step of kind `edit`, appended to the `log`
  when the patch is made: `patch` is its index, `about` its target, `at` the generation's clock at that
  point (the `at` of the step before it; for a first step `recipe.asOf`, or `createdAt` when the recipe
  has none). The step is exact and carries what it takes to undo it, as any step does (State as of a
  step):
  - for a `set` and a `relink`, the change with its `from`;
  - for a child entity or a value added to or removed from a collection, one change of the collection
    slot of the owner, from the list before to the list after, and no `created` or `removed` entry;
  - for an instance of its own that was added, `created`, and, when it replaced a `$partial` individual,
    that individual in `removed`;
  - for an instance of its own that was deleted, `removed`: the individual as it was;
  - `created` and `removed` name the instance of its own only: what it owns comes and goes with it;
  - for a `$count` the edit changed or removed, a change at `$count.<slot>` of the instance, to `null`
    when it was removed.
- **Checks.** An edit removes a check only when it may have changed what the check says. For the
  instances the patch touched, and for those that read them (their owner, the instances that reference
  them):
  - a check the tool can evaluate again is evaluated again, and the result takes its place;
  - a check it cannot evaluate again (a `note`, which is its author's statement about the values as they
    were; a rule the tool cannot read; a kind of rule it does not evaluate) stays when its `path` names a
    slot the patch left alone, and is removed otherwise. A check without a `path` is about the instance as
    a whole, and any change of the instance removes it.

  So the author of a story who wants a statement to outlive unrelated edits says which slot it is about.
  The checks about a deleted instance are removed.
- **Same values.** A pair of `sameValues` whose two values are no longer the same (Same value) is removed,
  and the entry with it when no pair is left. So is an entry about a deleted instance.
- **Positions.** When the membership of a list changes (an owned collection, a list of values or a list of
  references: an element added or removed, the whole list set or relinked), what the document says by
  position under that list no longer names what it named. The `$text` entries of the owner under that
  slot, the same-value pairs naming a path of the owner under it and the checks about the owner with a
  `path` under it are removed; the checks are evaluated again as above.
- **View.** A `cursor` that stood on the last step moves to the new last step. The rest of `view` is left
  as it is; what it says about an instance that no longer exists is ignored.

### Undo

Undo removes the last patch.

- A skipped one is simply removed.
- One that applied, in the carried form: its step is undone first (State as of a step), then removed with
  the patch. This is possible only while that step is the last of the log. Once an operation was invoked
  after the edit, the edit can no longer be undone; an earlier state is reached by a fork.
- One that applied, in the recipe form: the patch is removed, and a reader replays what remains.
- Undo puts back what the step records, and the step records slots and instances. A tool that still holds
  the checks, same values and display texts the edit removed puts them back as well. One that does not
  evaluates the checks again and leaves the rest removed.
- Removing a patch, whichever it is, moves the later ones down by one, and the `patch` of the edit steps
  that name them with them.

### Fork

To edit an earlier state, fork the generation at that step. A fork is a generation in carried form, with
`parent` naming the generation and the step: its `individuals` are the parent's state as of that step, its
`log` the parent's log up to that step, its `patches` the ones the edit steps of that log name, numbered
again from 0, the `patch` of those steps following. Skipped patches are not carried. A fork keeps its
parent's `recipe` as its provenance and cannot be produced again from it (Replay): the recipe gives the
whole of the parent's log, not the log up to the step.

A `parent` without a `step` names the generation a copy was made from, whole: a story saved under another
name before it is edited. It is in carried form too.

## Stub

A stub is code standing in for what the model does not express: an operation the domain does not implement,
a service the loaded model does not declare. `stubs` lists every stub that acted in at least one step:
the `operation` it stands for, as the model names it, its `author` (`agent`, `human`, or `default`, the stub
derived from the operation's declared return type) and, for a written stub, its `file` and its `sha256`. A
default stub has no file. `stubs` lists one entry per version that acted: for an operation, its default stub
at most once, and each written version once (two digests of one file are two entries). A step names the stubs
that acted in it (`stub`, `calls[].stub`, `changes[].by`) by their `operation`, and adds `stubSha256`, the
digest of the version that answered, whenever a written stub did; left out, the operation's default stub
answered. A history grows (a reader's run, a fork): naming the version on every answer keeps each call's
provenance when another version is listed later, and a replay runs again a call whose stub's file now has
another digest. A generation written before `stubSha256` names, for an operation with no default entry, its
only entry. A projection stub that fails or breaks its contract rejects its refresh as a whole (Log).

## Run

`run` records how an interpreter ran the operations: with the model, the recipe, the stubs and the commands a
reader invoked, what makes a replay append the same log. Its `options` are those of the run, each left out
taking its default: `reactionLatency` (a reaction's command is due this long after its event, `0s`),
`deliveryLatency` (an event reaches another bounded context this long after it was raised, `0s`), `refresh`
(by read-only entity, when its asynchronous projection is refreshed: `every` a cron expression, else on
change, after a `lag`), `horizon` (no tick and no deadline beyond it is executed; the recipe's `horizon.to`),
`stepBudget` (the steps one run command may append, 1000), `causalDepth` (64), `inlineCallDepth` (32),
`stubTimeBudget` (`100ms`) and `disabledRecurringEvents` (the recurring temporal events not raised, by name).
A duration is written as the model writes it compactly: `0s`, `100ms`, `30min`, `4h`, `2d`, `1w`.

`injections` are the external events scheduled to arrive at a later instant, in the order they are due: the
`event`, its `at`, its `payload`, and the instance it is `about` when the event declares one. An injection
that came due is a step of kind `event` and is no longer listed.

## View

`view` holds what is about the display and not about the data: the `cursor`, the `lens` (root instances and
how many reference hops around them are drawn), the bounded `contexts` drawn as groups with their titles, the
`locale` values are formatted for, the layout hints (for the whole diagram, for the inside of a context, for
the inside of an aggregate boundary, or for one boundary), the slots folded on a card (`hide`) or drawn as a
card of their own (`explode`), and what a reader arranged by hand (`positions`, `sizes`, `levels`). Two views of one generation show the same instances. A tool that does not draw ignores `view`.

How a value reads is the view's business too, never the data's:

- `timeZone` is the time zone instants are shown in, by its IANA name (`Europe/Paris`). An instant
  written with an offset is shown at its wall time there; a date, or a date-time without an offset, is
  shown as written. The instants of the document keep the offsets they were written with.
- `formats` says how values are shown. A key is a type's name (`Money`, a value type or a scalar type) or
  a slot (`Order.reference`); a value is one of two things:
  - a **template**, a text holding `{member}` or `{member.member}`, over the members of a value:
    `"{street}, {zipCode} {city}"`. Each member is written as it would be on its own, with its own format
    when it has one; a member that is absent writes nothing;
  - a **named format**, `name` or `name:argument`: `duration` (a duration held in milliseconds, written
    `m:ss.mmm`, `h:mm:ss.mmm` past an hour; `duration:s` when it is held in seconds), `money:<currency>`
    (an amount in a currency, by its ISO 4217 code, with the currency's own decimals, written for the
    view's `locale`), `unit:<symbol>` (a quantity followed by its unit). On a value type of one member, a
    named format applies to that member.

  A slot's format wins over its type's, and a `$text` an author wrote for one instance wins over both.
  The slot keeps its raw value: a format is never data. A format that names no type or slot of the model,
  an unknown name, an unknown currency or a member the value does not have is reported by the tool that
  draws, and the value is then shown without it.

A generation made by a generator has no display text of its own: a view gives it one.

## Rules of the document

1. `name`, `kind`, `synthetic`, `createdAt`, `model` and `recipe` are required.
2. A reference names an individual of the document, or an individual marked `$partial`, or nothing the
   `individuals` hold; in the last case it is drawn as lying beyond the generation.
3. `log` steps are numbered from 1 without gaps, and their `at` never decreases.
4. `causedBy.step` is lower than the step that carries it.
5. A `patch` index of an `edit` step exists in `patches`. No two `edit` steps name the same patch, they
   name patches in increasing order, and none names a patch that is `skipped`.
6. Unknown top-level properties are refused. Unknown properties under `view` are kept and ignored.
7. In the carried form, every patch that is not `skipped` has its `edit` step.
8. A `set` and a `relink` have a `path` and a `value`; an `add` has a `value`; a `remove` has none. The
   `value` of an `add` without `path` is an individual whose `$entity`, `$id` and `$context` are those of
   `target`. This holds for a patch whether or not it is `skipped`.
9. A document without `individuals` has no `log`, no `checks` and no `sameValues` (recipe form).
10. A step has `transition` or `transitions`, not both.
11. A `rejection` is on a rejected step, `returned` and `alerts` on an accepted one; `unresolved` and
    `notHeld` go with `unknown: true`, in the rejection and in each of its `also`; a rejection names an
    `invariant` for kind `invariant` only, a `field` and a `constraint` for kinds `constraint` and
    `malformed` only, a `machine` and its `from` states for kind `not-in-state` only.
12. A `probe` step is a rejected `command`, with no `events`, no `changes`, `created`, `removed`,
    `transition`, `transitions` or `returned`, and no step is caused by it.
13. A step's `stub`, a call's `stub` and a change's `by` other than `default` name a stub of `stubs`: with
    their `stubSha256`, the entry of that operation and digest; without it, the operation's default entry, or,
    when the operation has no default entry, its only entry. A stub whose `author` is not `default` has its
    `file` and its `sha256`. `stubs` lists an operation's default stub at most once, and a version (an
    operation and a digest) once.
14. A step's `origin` is `edit` if and only if its kind is `edit`; no `recipe` step follows a reader's step
    (`invocation`, `agenda`, `injection`, `edit`).
15. A step starts where the steps before it left its instances. A transition of an accepted step starts in
    the state the last accepted step on that instance and machine reached, and one from `[*]` comes before
    any other on the instance; a change's `from` is the last change's `to` on the same slot of the same
    instance. Refused steps and probes change nothing; what a step that removes the instance, a step that
    is not exact, or an edit (which may set a state field) leaves is not checked against.
16. A `refresh` step is accepted unless its `outcome` is `rejected`. A rejected refresh changes nothing (no
    `created`, `removed` or `changes` entry), and its `rejection`, when it states a kind, is `service-failure`
    or `stub-error`: only its projection stub rejects a refresh.
17. `reads` is on an exact step only.
