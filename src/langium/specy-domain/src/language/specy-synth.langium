// =============================================================================
// Specy Synthetic-Data Scenario Grammar (.synth)
//
// Mirrors src/grammars/synth.ebnf — the normative grammar derived from
// src/metamodels/SYNTH-METAMODEL.md. Keep the three in sync.
//
// A scenario says what generated data must ADD UP TO for one .domain model: how
// many rows, which revenue curve, which lifecycle mix, which payment split. It
// never restates the domain. Every domain element it names is a cross-reference
// into the .domain it declares with `domain-source`, resolved against that file's
// AST by SpecySynthScopeProvider — so an unknown entity, field, state or enum
// member is red in the editor, before any row exists.
//
// The grammar imports the domain grammar for two reasons: the reference types
// (EntityDef, FieldDecl, StateDef, ...) and the shared rules (Description,
// SatisfiesDecl, terminals). It calls none of the domain's parser rules except
// those two, so the domain's keywords stay ordinary identifiers in a .synth file.
//
// The JSON this parses to (specy-synth parse) is the interchange format the
// synthy engine consumes; the engine never sees .synth text.
// =============================================================================

grammar SpecySynth

import "./specy-domain";

// -----------------------------------------------------------------------------
// Top-level: one scenario per file.
// -----------------------------------------------------------------------------

entry SynthFile:
    scenario=ScenarioDef;

// Header clauses come in a fixed order, like the slots of a domain definition:
// satisfies first (the convention of every Specy body), then provenance, then
// the three knobs of the whole run — seed, horizon, observation instant.
ScenarioDef:
    'scenario' name=ScenarioName
    description=Description?
    '{'
        satisfies=SatisfiesDecl?
        domainSource=DomainSourceDecl
        requirementsSource=RequirementsSourceDecl?
        seed=SeedDecl?
        horizon=HorizonDecl?
        asOf=AsOfDecl?
        populations=PopulationsBlock
        outcomes=OutcomesBlock?
        givens=GivensBlock?
        pins=PinsBlock?
        copies=CopiesBlock?
        vocabulary=VocabularyBlock?
        distributions=DistributionsBlock?
        options=OptionsBlock?
    '}';

ScenarioName returns string:
    ID | TYPE_NAME;

// The .domain this scenario is written against, relative to the .synth file.
// One model per scenario: synthy generates one model at a time.
DomainSourceDecl:
    'domain-source' path=STRING;

// Same seed, same files: same bytes.
SeedDecl:
    'seed' (number=NUMBER | text=STRING);

// Clocks fall in [from, to). Dates are written bare (2025-01-01) or quoted.
HorizonDecl:
    'horizon' from=DateLiteral '..' to=DateLiteral;

// The instant the snapshot tables are observed at. Defaults to the horizon's end.
AsOfDecl:
    'as-of' instant=InstantLiteral;

DateLiteral returns string:
    DATE | STRING;

InstantLiteral returns string:
    DATE_TIME | DATE | STRING;

// -----------------------------------------------------------------------------
// Populations — how many rows of each row source.
//
//   Customer   count 200                — a fixed number of rows
//   OrderLine  per Order 1..5           — k rows per parent row, k drawn in [1, 5]
//   Payment    per Order exactly 1
//   Customer   count 300 since 2023-01-01   — clocks from that date, not the horizon's start
//
// `clock` names the date/datetime field that places a row in time; it is
// inferred from the start transition of the state machine when omitted.
// -----------------------------------------------------------------------------

PopulationsBlock:
    'populations' '{' (populations+=PopulationDecl)* '}';

PopulationDecl:
    entity=[DomainRef:TypeName]
    (   'count' count=NUMBER ('since' since=DateLiteral)?
      | 'per' parent=[DomainRef:TypeName] ('exactly' exactly=NUMBER | range=CARDINALITY)
    )
    ('clock' clock=[DomainRef:SynthIdent])?
    description=Description?;

// -----------------------------------------------------------------------------
// Outcomes — what the data must add up to. Six kinds, each a hard fact the
// certificate verifies. An outcome may carry a camelCase name (for the
// certificate) and `satisfies` ids (traceability to the requirement that
// states the business figure).
// -----------------------------------------------------------------------------

OutcomesBlock:
    'outcomes' '{' (outcomes+=OutcomeDecl)* '}';

OutcomeDecl:
    CurveOutcome | TotalOutcome | ShareOutcome | MixOutcome | RateOutcome | RollupOutcome;

OutcomeName returns string:
    ID;

// SUM(measure) per period of `by` equals the declared value, exactly, in cents.
// Row counts per period follow the values proportionally unless `over n rows`
// pins them. `alpha` is the Dirichlet concentration of the split: lower, more skewed.
CurveOutcome:
    'curve' name=OutcomeName? measure=SynthPath 'by' by=SynthPath 'per' period=SynthPeriod
    ('alpha' alpha=NUMBER)?
    description=Description?
    '{'
        satisfies=SatisfiesDecl?
        (points+=CurvePoint)*
    '}';

CurvePoint:
    key=PeriodKey ':' value=NUMBER ('over' rows=NUMBER 'rows')? ','?;

// SUM(measure) over the whole population equals the declared value.
TotalOutcome:
    'total' name=OutcomeName? measure=SynthPath '=' value=NUMBER
    ('alpha' alpha=NUMBER)?
    description=Description?
    satisfies=SatisfiesDecl?;

// Fraction of rows per member of an enum field, or per truth value of a boolean
// field. Counts are made exact; the fractions must sum to 1. With `given`, one
// split per value of another column of the same rows — the state, or a column
// another share sets:
//
//   share Payment.method given Payment.status {
//       captured: { creditCard: 70%, paypal: 30% }
//       refunded: { bankTransfer: 100% }
//   }
ShareOutcome:
    'share' name=OutcomeName? dimension=SynthPath ('given' given=SynthPath)?
    description=Description?
    '{'
        satisfies=SatisfiesDecl?
        (shares+=ShareEntry | groups+=ShareGroup)*
    '}';

ShareEntry:
    (member=[EnumValue:SynthIdent] | literal=BooleanKw) ':' value=Fraction ','?;

ShareGroup:
    (member=[EnumValue:SynthIdent] | literal=BooleanKw) ':' '{' (shares+=ShareEntry)* '}' ','?;

// Fraction of rows whose state-machine walk ends in each state. `Entity` means
// the entity's first machine; `Entity.Machine` names one.
MixOutcome:
    'mix' name=OutcomeName? machine=SynthPath
    description=Description?
    '{'
        satisfies=SatisfiesDecl?
        (states+=MixEntry)*
    '}';

MixEntry:
    state=[StateDef:SynthIdent] ':' value=Fraction ','?;

// Fraction of rows satisfying a predicate over enum and boolean columns of one
// entity — `Entity.booleanField`, `Entity.booleanField = false`, `Entity.enumField = member`,
// `!=` — combined with `and`, `or`, `not` and parentheses, over the population or per
// period. A column the state machine drives may be read, never set: the rate splits
// the other columns.
RateOutcome:
    'rate' name=OutcomeName? predicate=RateExpr
    (   ':' value=Fraction description=Description? satisfies=SatisfiesDecl?
      | 'by' by=SynthPath 'per' period=SynthPeriod description=Description?
        '{'
            satisfies=SatisfiesDecl?
            (points+=RatePoint)*
        '}'
    );

RateExpr:
    RateOr;

RateOr infers RateExpr:
    RateAnd ({infer RateBinary.left=current} op='or' right=RateAnd)*;

RateAnd infers RateExpr:
    RateUnary ({infer RateBinary.left=current} op='and' right=RateUnary)*;

RateUnary infers RateExpr:
    {infer RateNot} 'not' operand=RateUnary | RatePrimary;

RatePrimary infers RateExpr:
    '(' RateOr ')' | RatePredicate;

RatePredicate:
    path=SynthPath (op=('=' | '!=') (member=[EnumValue:SynthIdent] | literal=BooleanKw))?;

RatePoint:
    key=PeriodKey ':' value=Fraction ','?;

// A parent measure equals the sum of a child measure over the child's rows.
RollupOutcome:
    'rollup' name=OutcomeName? total=SynthPath 'from' parts=SynthPath
    description=Description?
    satisfies=SatisfiesDecl?;

// -----------------------------------------------------------------------------
// Givens — reference data supplied rather than generated: catalogues, master
// data, the instances of an `enum X of ValueType`. Rows inline, or a CSV/JSON
// file next to the scenario. The block after the source says where a path takes
// its values when the file spells it otherwise; columns the file does not supply
// are generated (an identity, a clock, a default):
//
//   Product csv "catalogue.csv" {
//       name          from "title"
//       price.amount  from "price_eur"
//   }
// -----------------------------------------------------------------------------

GivensBlock:
    'givens' '{' (givens+=GivenDecl)* '}';

GivenDecl:
    entity=[GivenTarget:TypeName]
    (   'csv' csv=STRING
      | 'json' json=STRING
      | 'rows' '[' (rows+=RowLiteral (','? rows+=RowLiteral)*)? ']'
    )
    description=Description?
    ('{' (columns+=GivenColumn)* '}')?;

// A path within the given's entity (or the enum's value type), and the file column it reads.
GivenColumn:
    steps+=SynthPathStep ('.' steps+=SynthPathStep)* 'from' source=STRING ','?;

// What a given may supply: rows of a row source, or the instances of an enum of a value type.
type GivenTarget = EntityDef | AggregateDef | ReadOnlyEntityDef | ValueDef | EnumDef;

RowLiteral:
    '{' (entries+=RowEntry (','? entries+=RowEntry)*)? '}';

RowEntry:
    key=RowKey ':' value=RowValue;

RowKey returns string:
    SynthIdent | STRING;

RowValue:
      {infer RowString} value=STRING
    | {infer RowNumber} value=NUMBER
    | {infer RowBoolean} value=BooleanKw
    | {infer RowNull} value='null'
    | RowLiteral
    | RowArray;

RowArray:
    '[' (items+=RowValue (','? items+=RowValue)*)? ']';

// -----------------------------------------------------------------------------
// Vocabulary — where text columns take their words: a locale pack (built-in, or a
// pack file that may extend one) and word lists for single text fields. Swapping
// packs changes text columns only; numbers, dates, enums stay byte-identical.
// A binding names the kind of value synthy generates for a value type or a field
// (the kinds are listed in synth-kinds.ts). Word lists and bindings interleave.
//
//   vocabulary {
//       locale fr                                       intl (default), en, fr, de, es, it, nl, "en-GB", ...
//       pack "vocab/fr-ch.json"                         a pack file
//       Product.name words "vocab/wines.txt"            one value per line, or a JSON list
//       Customer.segment words [ "retail", "pro" ]
//       Iban as iban                                    a value type with one text field
//       BankAccount.holder.contact as phone             a field, as word lists name it
//   }
// -----------------------------------------------------------------------------

VocabularyBlock:
    'vocabulary' '{'
        ('locale' locale=LocaleName)?
        ('pack' pack=STRING)?
        (words+=WordListDecl | grammars+=GrammarDecl | bindings+=BindingDecl)*
    '}';

// A generative grammar for one text field: a JSON file next to the scenario,
// each key a symbol, each value a list of texts in which `#symbol#` names
// another symbol (`#noun.capitalize#` applies a modifier). synthy expands
// `origin`, or the symbol the row's value of `by` names (`fantasy`, `scifi`):
//
//   Book.title grammar "vocab/titles.json" by Book.genre
GrammarDecl:
    field=SynthPath 'grammar' file=STRING ('by' by=SynthPath)?
    description=Description?;

// SynthIdent, not ID alone: a locale may be spelled like a keyword of this grammar (`id`) or capitalised.
LocaleName returns string:
    SynthIdent | STRING;

WordListDecl:
    field=SynthPath 'words' (file=STRING | '[' (values+=STRING (','? values+=STRING)*)? ']')
    description=Description?;

// The kind is an identifier, not a keyword per kind: an unknown one is a
// validation error naming the closest kind, not a syntax error.
BindingDecl:
    target=SynthPath 'as' kind=SynthIdent
    description=Description?;

// -----------------------------------------------------------------------------
// Distributions — how one field's values spread: advisory, never a fact. An
// outcome that fixes a column's sum keeps it; the shape only decides the split.
//
//   distributions {
//       Product.price.amount  lognormal median 25 sigma 0.9
//       OrderLine.quantity    zipf 1.6              a bounded int, an enum, a word list
//       Order.customer        zipf 0.8              a reference: the regulars order more
//       Customer.createdAt    uniform
//       Product.price.amount when Product.rating = 5  lognormal median 120 sigma 0.4
//       Order.totalAmount.currency when Order.shippingAddress.country = GB  among [ GBP ]
//       Payment.method when Order.status = cancelled  among [ bankTransfer: 80%, paypal: 20% ]
//       Order.shippingAddress from Order.customer.shippingAddress
//       Order.totalAmount.currency when Order.customer.status = suspended  among [ EUR ]
//   }
//
// A rule with `when` holds on the rows where one field of the same entity (or
// of its per parent) equals a value; the rule without `when` on the others. The
// field a rule reads is drawn before the field it shapes. `among` draws one of
// the listed values, equally likely or by weight. `from` copies the value a
// path through one declared reference reaches (a value type whole); a condition
// reads through one declared reference likewise.
// -----------------------------------------------------------------------------

DistributionsBlock:
    'distributions' '{' (distributions+=DistributionDecl)* '}';

DistributionDecl:
    field=SynthPath ('when' when=WhenClause)?
    (   shape='uniform'
      | shape='lognormal' ('median' median=NUMBER)? ('sigma' sigma=NUMBER)?
      | shape='zipf' exponent=NUMBER?
      | shape='among' '[' (values+=AmongValue (','? values+=AmongValue)*)? ']'
      | shape='from' source=SynthPath
    )
    description=Description?;

WhenClause:
    field=SynthPath '=' value=ScalarValue;

AmongValue:
    value=ScalarValue (':' weight=Fraction)?;

// An enum member or a text as an identifier, a quoted text, a number, a boolean.
// A member is read as an identifier: the validator checks it against the field.
ScalarValue:
    text=STRING | bool=BooleanKw | number=NUMBER | member=SynthIdent;

// -----------------------------------------------------------------------------
// Options — knobs of the generator, never facts about the data.
//
//   alpha 2                      default Dirichlet concentration for exact splits
//   decimals 2                   money-like measures are split in units of 10^-decimals
//   null-rate 20%                probability an optional field nothing decides is left null
//   default-dwell 1d             mean dwell per transition when `dwell` says nothing
//   dwell { draft --> confirmed : 4h }   mean dwell per transition, same arrow as the machine
//   reaction-latency 1min        longest delay between an event and the command a reaction issues
//   rejections 3                 commands per precondition that must be refused (negative fixtures)
// -----------------------------------------------------------------------------

OptionsBlock:
    'options' '{' (entries+=OptionEntry)* '}';

OptionEntry:
    AlphaOption | DecimalsOption | NullRateOption | DefaultDwellOption | DwellBlock | ReactionLatencyOption | RejectionsOption | RecurringEventsOption;

AlphaOption:       'alpha' value=NUMBER;
DecimalsOption:    'decimals' value=NUMBER;
NullRateOption:    'null-rate' value=Fraction;
DefaultDwellOption:'default-dwell' value=DurationText;
ReactionLatencyOption: 'reaction-latency' value=DurationText;
RejectionsOption:  'rejections' value=NUMBER;
// all (the default): every occurrence of a recurring temporal event; with-effects: only those that cause a step the document holds.
RecurringEventsOption: 'recurring-events' value=('all' | 'with-effects');

DwellBlock:
    'dwell' '{' (entries+=DwellEntry)* '}';

DwellEntry:
    from=SynthIdent '-->' to=SynthIdent ':' duration=DurationText ','?;

// 4h, 2d, 45min, 30s, 500ms, 1w — or any string synthy's duration parser reads ("PT2H", "3 days").
DurationText returns string:
    DURATION | STRING;

// -----------------------------------------------------------------------------
// Pins — the individuals a story is about (metamodel: Pin). A pin is one row of
// its row source: its identity when given, its label, values, links, history
// and notes are fixed, everything else is still drawn. A value may be taken from
// another pin (`loyaltyCode = regular.loyaltyCode`).
//
//   pins {
//       regular = Customer id "c-0001" label "The regular" :: "comes every morning" {
//           name = "Sample regular"
//           referredBy -> none
//       }
//       saturday = Order label "Saturday's order" {
//           customer -> regular
//           total = { amount: 12.40, currency: "EUR" }
//           history {
//               placed at 2026-03-07T08:10:00Z
//               paid   at 2026-03-07T08:12:00Z on "Pay"
//           }
//           note total "the total is the two lines" "2 × 4.20 + 1 × 4.00"
//       }
//       croissants = OrderLine in saturday.lines { quantity = 2 }
//   }
// -----------------------------------------------------------------------------

PinsBlock:
    'pins' '{' (pins+=PinDecl)* '}';

// `copy of key`: a row of a copy's target, the copy of the pinned source row `key`.
PinDecl:
    key=SynthIdent '=' entity=[DomainRef:TypeName]
    ('copy' 'of' copyOf=SynthIdent)?
    ('id' id=PinId)?
    ('in' owner=SynthIdent '.' slot=SynthIdent)?
    ('label' label=STRING)?
    description=Description?
    ('{' (entries+=PinEntry)* '}')?;

// An identity is a text or a number (a value-typed identity as its compact text).
PinId:
    text=STRING | number=NUMBER;

PinEntry:
    PinValue | PinLink | PinHistory | PinNote;

// A slot of the pin's class (or a member of a value it holds) and its value.
// `:: "…"` labels a value taken from another pin: the pair it makes.
PinValue:
    steps+=SynthPathStep ('.' steps+=SynthPathStep)* '=' value=PinValueExpr description=Description? ','?;

// In a given row's spelling, plus a date, an instant or an enum member written
// bare, `none` for an absent value, and `key.path`: the value another pin holds.
// `none`, a member and a pin key are words, told apart by the normalizer.
PinValueExpr:
      {infer PinText} value=STRING
    | {infer PinNumber} value=NUMBER
    | {infer PinBoolean} value=BooleanKw
    | {infer PinNull} value='null'
    | {infer PinTemporal} value=(DATE_TIME | DATE | DURATION)
    | {infer PinWord} word=SynthIdent ('.' steps+=SynthIdent)*
    | {infer PinObject} row=RowLiteral
    | {infer PinList} list=RowArray;

// A reference of the pin's class and the pins it points at; `none` leaves it empty.
PinLink:
    slot=[DomainRef:SynthIdent] '->' (targets+=SynthIdent | many?='[' (targets+=SynthIdent (','? targets+=SynthIdent)*)? ']') ','?;

// The states the instance went through, the first one reached from [*], each
// at its instant; `on` names the operation when several transitions join two states.
PinHistory:
    'history' '{' (moves+=PinMove)* '}';

// `state`, a state of the class's first machine, or `Machine.state`.
PinMove:
    (machine=SynthIdent '.')? state=SynthIdent 'at' at=InstantLiteral ('on' operation=STRING)? ','?;

// The author's statement about the instance, or one of its slots: a check whose source is a note.
// The author's verdict: it holds, unless the note says `broken`.
PinNote:
    'note' (steps+=SynthIdent ('.' steps+=SynthIdent)*)? label=STRING detail=STRING? broken?='broken'? ','?;

// -----------------------------------------------------------------------------
// Copies — how the rows of one entity mirror the rows of another, field by
// field (metamodel: Copy). A projection follows its source: a read-only entity
// refreshed on a schedule. A re-entry is copied once, some time after its
// source row appears: an entity someone types again. Paths and the condition
// are read on the source row.
//
//   copies {
//       PaidOrder from Order where status = paid refreshed daily at 02:00 {
//           total = total.amount
//       }
//       Invoice from Order where status = paid after 1d .. 5d {
//           amount       = total.amount mistyped 2%
//           customerName = customer.name retyped
//           note         = omitted 70%
//       }
//   }
// -----------------------------------------------------------------------------

CopiesBlock:
    'copies' '{' (copies+=CopyDecl)* '}';

// Without `from` and without a field list: what the model's read-only entity says
// (sourced-from Context.Entity { slot = field }) is the copy's source and mapping.
CopyDecl:
    target=[DomainRef:TypeName] ('from' source=[DomainRef:TypeName])?
    ('where' where=CopyWhere)?
    refresh=CopyRefresh?
    after=CopyAfter?
    description=Description?
    ('{' (fields+=CopyField)* '}')?;

CopyRefresh:
    'refreshed' (daily?='daily' 'at' at=ClockTime | 'every' every=DurationText ('at' at=ClockTime)?);

CopyAfter:
    'after' min=DurationText ('..' max=DurationText)?;

// A field of the target, and the path on the source it copies, with its drift;
// or `omitted`: the field is left empty. `omitted` is tried first: a source
// field of that name cannot be copied.
// `field drift` alone: the field the model maps, with its drift.
CopyField:
    steps+=SynthPathStep ('=' (omitted?='omitted' rate=Fraction? | from=CopyPath drift=CopyDrift?) | drift=CopyDrift) ','?;

CopyPath:
    steps+=SynthPathStep ('.' steps+=SynthPathStep)*;

CopyDrift:
      kind='retyped' rate=Fraction?
    | kind='mistyped' rate=Fraction;

// The source rows that have a copy: a rate's predicate, read on the source row.
CopyWhere:
    CopyOr;

CopyOr infers CopyWhere:
    CopyAnd ({infer CopyBinary.left=current} op='or' right=CopyAnd)*;

CopyAnd infers CopyWhere:
    CopyUnary ({infer CopyBinary.left=current} op='and' right=CopyUnary)*;

CopyUnary infers CopyWhere:
    {infer CopyNot} 'not' operand=CopyUnary | CopyPrimary;

CopyPrimary infers CopyWhere:
    '(' CopyOr ')' | CopyCondition;

CopyCondition:
    path=CopyPath (op=('=' | '!=') (member=SynthIdent | literal=BooleanKw))?;

ClockTime returns string:
    TIME | STRING;

// -----------------------------------------------------------------------------
// Dot-paths into the domain
//
// The root is a row source (entity, aggregate, read-only entity or value type).
// Each step is a member of what the previous segment resolved to: the identity,
// a field, a reference, a state machine; through a value-typed field, the value
// type's fields. The scope provider computes each step's candidates from the
// previous one, so the editor completes `Order.totalAmount.` with `amount` and
// `currency`.
// -----------------------------------------------------------------------------

SynthPath:
    root=[DomainRef:TypeName] ('.' steps+=SynthPathStep)*;

SynthPathStep:
    target=[DomainRef:SynthIdent];

// What a path segment may resolve to. Enum members and states are referenced
// from share, rate and mix entries, with their own scopes.
type DomainRef = EntityDef | AggregateDef | ReadOnlyEntityDef | ValueDef | IdentityDecl | FieldDecl | ReferenceDecl | StateMachineDef;

// -----------------------------------------------------------------------------
// Literals and identifiers
// -----------------------------------------------------------------------------

SynthPeriod returns string:
    'day' | 'week' | 'month' | 'quarter' | 'year';

// 2025-01 (month) · 2025-01-15 (day) · 2025-Q1 · 2025-W03 · 2025 (year)
PeriodKey returns string:
    PERIOD_KEY | DATE | NUMBER;

// 0.72 or 72% — the same number.
Fraction:
    value=NUMBER percent?='%'?;

BooleanKw returns string:
    'true' | 'false';

// Keywords of this grammar that may also name a field, state or enum member.
// `satisfies`, `true`, `false` and `null` are deliberately absent.
SynthKeywordAsIdent returns string:
    'count' | 'per' | 'by' | 'rows' | 'over' | 'csv' | 'json' | 'alpha' | 'decimals' | 'dwell'
    | 'clock' | 'seed' | 'horizon' | 'scenario' | 'populations' | 'outcomes' | 'givens' | 'options'
    | 'curve' | 'total' | 'share' | 'mix' | 'rate' | 'rollup' | 'exactly' | 'from'
    | 'day' | 'week' | 'month' | 'quarter' | 'year' | 'given' | 'rejections'
    | 'vocabulary' | 'locale' | 'pack' | 'words' | 'distributions' | 'uniform' | 'lognormal' | 'median' | 'sigma' | 'zipf'
    | 'since' | 'as' | 'when' | 'among' | 'grammar'
    | 'pins' | 'id' | 'label' | 'in' | 'history' | 'at' | 'on' | 'note' | 'copy' | 'of' | 'broken' | 'all'
    | 'copies' | 'where' | 'refreshed' | 'daily' | 'every' | 'after' | 'retyped' | 'mistyped' | 'omitted';

SynthIdent returns string:
    ID | TYPE_NAME | SynthKeywordAsIdent;

// -----------------------------------------------------------------------------
// Terminals — declared here so they are tried before the domain's NUMBER
// (langium-cli appends imported rules after the importing grammar's own, and the
// lexer takes the first match).
// -----------------------------------------------------------------------------

terminal DATE_TIME: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?/;
// hh:mm, the time of day a refresh runs at
terminal TIME: /\d{2}:\d{2}(?!\d)/;
terminal PERIOD_KEY: /\d{4}-(W\d{2}|Q[1-4])(?!\w)/;
terminal DATE: /\d{4}-\d{2}(-\d{2})?(?!\d)/;
terminal DURATION: /\d+(\.\d+)?(ms|min|s|h|d|w)(?!\w)/;
