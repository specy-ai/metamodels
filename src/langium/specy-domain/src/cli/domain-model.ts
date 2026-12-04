import type { AstNode, Reference } from 'langium';
import { DOMAIN_MODEL_SCHEMA, PARSER_VERSION } from './version.js';
import * as ast from '../generated/ast.js';
import { collapse } from '../formats/kit/text.js';
import { quote } from '../formats/kit/dsl.js';
import { memberToken, typeNameToken } from '../formats/domain/ident.js';

/**
 * Normalizer: Langium AST -> clean domain model (plain JS objects).
 *
 * The output drops Langium internals ($container, $cstNode, $type, ...) and
 * unwraps references/types into readable strings. Definitions are grouped by
 * kind (entities, values, events, ...) under their owning context/module so the
 * result reads as a tidy domain tree for JSON, YAML, and Markdown emitters.
 *
 * The grammar gives every definition TYPED SLOTS (identity=, fields=, operations=)
 * rather than one polymorphic bodyItems array, so each kind is projected directly.
 * Where a node has no dedicated handling it falls back to `cleanNode`, so no
 * information silently disappears.
 */

// ---------------------------------------------------------------------------
// Model types (the shape every emitter consumes)
// ---------------------------------------------------------------------------

export interface FieldModel {
    name: string;
    type: string;
    optional?: boolean;
    constraints?: string[];
    description?: string;
    satisfies?: string[];
}

export interface OperationModel {
    name: string;
    description?: string;
    metadata?: Record<string, unknown>;
    satisfies?: string[];
    /** Triggering command for command-triggered operations. */
    on?: string;
    trigger?: { command?: string };
    accepts?: string[];
    returns?: string;
    /** safe = no mutation; unsafe = mutates domain state. */
    safety?: string;
    idempotent?: boolean;
    emits?: string[];
    /** Full cleaned clauses, so nothing is lost for JSON/YAML. */
    detail?: unknown[];
}

/** A normalized construct (entity, value, command, event, ...). */
export interface ConstructModel {
    kind: string;
    name: string;
    description?: string;
    satisfies?: string[];
    metadata?: Record<string, unknown>;
    fields?: FieldModel[];
    [key: string]: unknown;
}

export type DefinitionGroups = Record<string, ConstructModel[]>;

export interface RelationModel {
    direction: 'upstream' | 'downstream' | 'symmetric';
    pattern: string;
    target: string;
}

export interface ModuleModel {
    name: string;
    description?: string;
    metadata?: Record<string, unknown>;
    /** API interfaces — the module's public surface. */
    exposes?: string[];
    /** SPI interfaces — the capabilities the module needs from outside. */
    requires?: string[];
    /** Other modules this one depends on. */
    dependencies?: string[];
    definitions?: DefinitionGroups;
}

export interface ContextModel {
    name: string;
    shortname?: string;
    /** The conformance level, when the context states one; absent = strict. */
    level?: 'strict' | 'observed';
    description?: string;
    metadata?: Record<string, unknown>;
    requirementsSource?: string;
    /** The subdomains this context is a model of. */
    models?: string[];
    contextMap?: RelationModel[];
    modules?: ModuleModel[];
    definitions?: DefinitionGroups;
}

export interface SubdomainModel {
    name: string;
    classification: string;
    description?: string;
    metadata?: Record<string, unknown>;
}

export interface OrganizationModel {
    name: string;
    description?: string;
    metadata?: Record<string, unknown>;
    requirementsSource?: string;
    subdomains?: SubdomainModel[];
    contexts?: ContextModel[];
}

export interface DomainModel {
    /** The JSON Schema of this document (src/schemas/domain-model.schema.json); JSON and YAML share it. */
    $schema?: string;
    /** Which parser wrote this JSON, so consumers can pin the minimum shape they understand. */
    parser?: { name: string; version: string };
    organizations?: OrganizationModel[];
    contexts?: ContextModel[];
    modules?: ModuleModel[];
    definitions?: DefinitionGroups;
}

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

function isReference(value: unknown): value is Reference {
    return typeof value === 'object' && value !== null && '$refText' in value;
}

function isAstNode(value: unknown): value is AstNode {
    return typeof value === 'object' && value !== null && '$type' in value;
}

/** Recursively clean any value into a plain JSON-friendly form (no $-props). */
function cleanValue(value: unknown): unknown {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        return value;
    }
    if (Array.isArray(value)) {
        const arr = value.map(cleanValue).filter(v => v !== undefined);
        return arr.length > 0 ? arr : undefined;
    }
    if (isReference(value)) {
        return value.$refText;
    }
    if (ast.isFieldType(value)) {
        return typeToString(value);
    }
    if (ast.isDescription(value)) {
        return collapse(value.text);
    }
    if (ast.isDotPath(value)) {
        return dotPathToString(value);
    }
    if (ast.isLiteralValue(value)) {
        return literalScalar(value);
    }
    if (isAstNode(value)) {
        return cleanNode(value);
    }
    return undefined;
}

/** Resolve a literal node to its JS scalar (true/false, number, or string). */
function literalScalar(lit: ast.LiteralValue): string | number | boolean {
    if (ast.isBooleanLiteral(lit)) return lit.value === 'true';
    if (ast.isNumberLiteral(lit)) return Number(lit.value);
    return lit.value;
}

/**
 * Discriminators for nodes whose cleaned shape would otherwise be ambiguous.
 * A number literal keeps the text of its NUMBER token, so `{ value: "0" }` would
 * be a string without its `kind`; `x is defined`, `x is not defined` and a bare `x` all reduce to `{ path }`;
 * `in` / `not in` share `{ path, values }`; `sets` / `creates` share
 * `{ type, assignments }`. Consumers that evaluate or invert expressions (the
 * synthetic-data generator, for one) must tell them apart, so the node kind is
 * kept as `kind` — the property QuantifierExpr already uses for exists/forall.
 * Nodes not listed here are unambiguous from their own properties.
 */
const NODE_KIND: Record<string, string> = {
    StringLiteralExpr: 'string',
    NumberLiteralExpr: 'number',
    BooleanLiteralExpr: 'boolean',
    NullLiteralExpr: 'null',
    IsDefinedExpr: 'isDefined',
    IsNotDefinedExpr: 'isNotDefined',
    IsNullExpr: 'isNull',
    IsNotNullExpr: 'isNotNull',
    InExpr: 'in',
    NotInExpr: 'notIn',
    EveryExpr: 'every',
    IfExpr: 'if',
    ConditionalExpr: 'conditional',
    MatchesExpr: 'matches',
    ContainsExpr: 'contains',
    DurationLiteral: 'duration',
    CallExpr: 'call',
    NamedArg: 'named',
    UnaryExpr: 'not',
    ParenExpr: 'paren',
    SetsClause: 'sets',
    CreatesClause: 'creates',
    ResolvesClause: 'resolves',
    PreconditionClause: 'precondition',
    PostconditionClause: 'postcondition',
    EmitsClause: 'emits',
    ForeachClause: 'foreach',
    ServiceCallClause: 'serviceCall',
    ReturnsClause: 'returns',
    OpaqueExpr: 'opaque',
};

/** Clean a node to a plain object, dropping every `$`-prefixed property. */
function cleanNode(node: AstNode): Record<string, unknown> {
    // a compact duration (`24h`) is one token: the same amount and unit as the spaced form
    if (ast.isDurationLiteral(node) && node.compact !== undefined) {
        const [, amount, unit] = /^(-?\d+(?:\.\d+)?)(.*)$/.exec(node.compact) ?? [];
        return { kind: 'duration', amount, unit };
    }
    const result: Record<string, unknown> = {};
    const kind = NODE_KIND[node.$type];
    if (kind) result.kind = kind;
    for (const [key, value] of Object.entries(node)) {
        if (key.startsWith('$')) continue;
        const cleaned = cleanValue(value);
        if (cleaned !== undefined) result[key] = cleaned;
    }
    return result;
}

/**
 * A type as its DSL text: the parsed form keeps types as text (`list<Money>`),
 * so a name that needs quoting stays quoted (`list<@"Basket.Line">`) and an
 * opaque type keeps its words (`opaque "java.lang.StringBuilder"`).
 */
function typeToString(ft: ast.FieldType | undefined): string {
    // The AST may be partial (error recovery), so a type node can be missing.
    if (!ft) return 'unknown';
    if (ast.isOpaqueType(ft)) return `opaque ${quote(ft.text)}`;
    if (ast.isPrimitiveType(ft)) return ft.value;
    if (ast.isCollectionType(ft)) {
        if (ft.kind === 'map' && ft.valueType) {
            return `map<${typeToString(ft.elementType)}, ${typeToString(ft.valueType)}>`;
        }
        return `${ft.kind}<${typeToString(ft.elementType)}>`;
    }
    if (ast.isGenericType(ft)) {
        const inner = ft.valueType
            ? `${typeToString(ft.elementType)}, ${typeToString(ft.valueType)}`
            : typeToString(ft.elementType);
        return `${typeNameToken(ft.typeName)}<${inner}>`;
    }
    return typeNameToken(ft.typeName);
}

function dotPathToString(dp: ast.DotPath | undefined): string {
    return (dp?.segments ?? [])
        .map(seg => seg.value)
        .filter(Boolean)
        .join('.');
}

function nameOf(value: unknown): string {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return value;
    if (isReference(value)) return value.$refText;
    return String(value);
}

function descOf(d?: ast.Description): string | undefined {
    return collapse(d?.text);
}

function metaOf(m?: ast.MetadataBlock): Record<string, unknown> | undefined {
    if (!m || m.entries.length === 0) return undefined;
    const out: Record<string, unknown> = {};
    for (const e of m.entries) {
        out[nameOf(e.key)] = cleanValue(e.value);
    }
    return out;
}

function satisfiesOf(s?: ast.SatisfiesDecl): string[] | undefined {
    return s && s.ids.length > 0 ? s.ids : undefined;
}

/** Drop undefined-valued keys so emitted JSON/YAML stays tidy. */
function compact<T extends object>(obj: T): T {
    const rec = obj as Record<string, unknown>;
    for (const k of Object.keys(rec)) {
        if (rec[k] === undefined) delete rec[k];
    }
    return obj;
}

function nonEmpty<T>(arr: T[]): T[] | undefined {
    return arr.length > 0 ? arr : undefined;
}

// ---------------------------------------------------------------------------
// Fields, references, constraints
// ---------------------------------------------------------------------------

function constraintToString(c: ast.Constraint): string {
    const kind = c.kind ?? 'constraint';
    const arg =
        c.strValue ??
        c.numValue ??
        (c.value !== undefined ? String(literalScalar(c.value)) : undefined) ??
        (c.low !== undefined && c.high !== undefined ? `${c.low}..${c.high}` : undefined);
    return arg !== undefined ? `${kind}(${arg})` : kind;
}

function fieldOf(f: ast.FieldDecl): FieldModel {
    return compact({
        name: nameOf(f.name),
        type: typeToString(f.type),
        optional: f.optional || undefined,
        constraints: nonEmpty(f.constraints.map(constraintToString)),
        description: descOf(f.description),
        satisfies: satisfiesOf(f.satisfies),
    });
}

function fieldsOf(block?: ast.FieldsBlock): FieldModel[] | undefined {
    return block ? nonEmpty(block.fields.map(fieldOf)) : undefined;
}

function referencesOf(block?: ast.ReferencesBlock) {
    if (!block) return undefined;
    return nonEmpty(
        block.refs.map(r =>
            compact({
                name: nameOf(r.name),
                target: nameOf(r.target),
                cardinality: r.cardinality,
                description: descOf(r.description),
            }),
        ),
    );
}

function identityOf(id?: ast.IdentityDecl) {
    return id ? { name: nameOf(id.name), type: typeToString(id.type) } : undefined;
}

function paramsOf(list?: ast.ParamList): string[] | undefined {
    if (!list) return undefined;
    return nonEmpty(list.params.map(p => `${memberToken(nameOf(p.name))} : ${typeToString(p.type)}${p.optional ? '?' : ''}`));
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** `emits` is the concrete syntax of an event's 1..1 "raised by" relation. */
function collectEmits(clauses: ast.OperationClause[]): string[] {
    const emits: string[] = [];
    for (const c of clauses) {
        if (ast.isEmitsClause(c)) emits.push(nameOf(c.event));
        else if (ast.isForeachClause(c)) emits.push(...collectEmits(c.body));
    }
    return emits;
}

function bodyToModel(body: ast.OperationBody | undefined, model: OperationModel): void {
    if (!body) return;
    model.satisfies = satisfiesOf(body.satisfies);
    model.safety = body.safety ?? undefined;
    model.idempotent = body.idempotent || undefined;
    model.emits = nonEmpty(collectEmits(body.clauses));
    model.detail = nonEmpty(body.clauses.map(cleanValue).filter(v => v !== undefined));
}

function summarizeOperation(op: ast.OperationDef): OperationModel {
    const model: OperationModel = { name: '' };

    if (ast.isCommandTriggeredOp(op)) {
        model.name = op.label;
        model.on = nameOf(op.command);
        model.trigger = { command: nameOf(op.command) };
        model.description = descOf(op.description);
        model.metadata = metaOf(op.metadata);
        bodyToModel(op.body, model);
    } else {
        model.name = nameOf(op.name);
        model.accepts = paramsOf(op.params);
        model.returns = op.returnType ? typeToString(op.returnType) : undefined;
        model.description = descOf(op.description);
        model.metadata = metaOf(op.metadata);
        bodyToModel(op.body, model);
    }

    return compact(model);
}

function operationsOf(block?: ast.OperationsBlock): OperationModel[] | undefined {
    return block ? nonEmpty(block.ops.map(summarizeOperation)) : undefined;
}

/** A signature-only operation: interface members, infra services, repositories. */
function summarizeSignature(op: ast.OperationSignature): OperationModel {
    return compact({
        name: nameOf(op.name),
        accepts: paramsOf(op.params),
        returns: op.returnType ? typeToString(op.returnType) : undefined,
        description: descOf(op.description),
        metadata: metaOf(op.metadata),
        satisfies: satisfiesOf(op.satisfies),
        detail: nonEmpty(op.conditions.map(cleanValue).filter(v => v !== undefined)),
    });
}

function summarizeValueOp(op: ast.ValueOpDef): OperationModel {
    const model: OperationModel = {
        name: nameOf(op.name),
        accepts: paramsOf(op.params),
        returns: typeToString(op.returnType),
        description: descOf(op.description),
        metadata: metaOf(op.metadata),
    };
    bodyToModel(op.body, model);
    return compact(model);
}

/** Read-only entities admit only safe operations — no sets / creates / emits. */
function summarizeSafeOp(op: ast.SafeOpDef): OperationModel {
    return compact({
        name: nameOf(op.name),
        accepts: paramsOf(op.params),
        returns: op.returnType ? typeToString(op.returnType) : undefined,
        description: descOf(op.description),
        metadata: metaOf(op.metadata),
        satisfies: satisfiesOf(op.satisfies),
        safety: op.safe ? 'safe' : undefined,
        detail: nonEmpty(op.clauses.map(cleanValue).filter(v => v !== undefined)),
    });
}

// ---------------------------------------------------------------------------
// Invariants, states
// ---------------------------------------------------------------------------

function enforcementToString(e?: ast.EnforcementStrategy): string | undefined {
    if (!e) return undefined;
    return e.kind === 'compensation' && e.type ? `compensation(${nameOf(e.type)})` : e.kind;
}

function invariantsOf(block?: ast.InvariantsBlock) {
    if (!block) return undefined;
    return nonEmpty(
        block.invariants.map(inv =>
            compact({
                name: nameOf(inv.name),
                description: descOf(inv.description),
                metadata: metaOf(inv.metadata),
                satisfies: satisfiesOf(inv.satisfies),
                params: paramsOf(inv.params),
                expression: cleanValue(inv.expr),
                enforcement: enforcementToString(inv.enforcement),
            }),
        ),
    );
}

function statesOf(block?: ast.StatesBlock) {
    if (!block) return undefined;
    return nonEmpty(
        block.machines.map(m =>
            compact({
                name: nameOf(m.name),
                description: descOf(m.description),
                metadata: metaOf(m.metadata),
                satisfies: satisfiesOf(m.satisfies),
                states: nonEmpty(
                    m.members.filter(ast.isStateDef).map(s =>
                        compact({
                            name: nameOf(s.name),
                            kind: s.kind,
                            description: descOf(s.description),
                            metadata: metaOf(s.metadata),
                            satisfies: satisfiesOf(s.satisfies),
                            invariants: invariantsOf(s.invariants),
                        }),
                    ),
                ),
                transitions: nonEmpty(
                    m.members.filter(ast.isTransitionDef).map(t =>
                        compact({
                            from: nameOf(t.source),
                            to: nameOf(t.target),
                            on: nameOf(t.trigger),
                            description: descOf(t.description),
                            metadata: metaOf(t.metadata),
                            satisfies: satisfiesOf(t.satisfies),
                            conditions: nonEmpty(t.conditions.map(cleanValue).filter(v => v !== undefined)),
                            emits: nonEmpty(t.emits.map(cleanValue).filter(v => v !== undefined)),
                        }),
                    ),
                ),
            }),
        ),
    );
}

// ---------------------------------------------------------------------------
// Interface — a port. The role is the discriminator.
// ---------------------------------------------------------------------------

function normalizeInterface(def: ast.InterfaceDef): ConstructModel {
    const exposes: string[] = [];
    const operations: OperationModel[] = [];
    let describes: string | undefined;

    for (const m of def.members) {
        if (ast.isExposesClause(m)) exposes.push(dotPathToString(m.path));
        else if (ast.isDescribesClause(m)) describes = nameOf(m.provider);
        else operations.push(summarizeSignature(m));
    }

    return compact({
        kind: 'interface',
        // api = driving port (the domain is called); spi = driven port (the domain calls out).
        role: def.role,
        name: nameOf(def.name),
        description: descOf(def.description),
        metadata: metaOf(def.metadata),
        satisfies: satisfiesOf(def.satisfies),
        // API selects operations that already exist; SPI defines the contract a
        // provider must fulfil.
        exposes: nonEmpty(exposes),
        describes,
        operations: nonEmpty(operations),
    }) as ConstructModel;
}

// ---------------------------------------------------------------------------
// Definition normalization
// ---------------------------------------------------------------------------

interface KindSpec {
    kind: string;
    group: string;
}

const KIND_BY_TYPE: Record<string, KindSpec> = {
    EntityDef: { kind: 'entity', group: 'entities' },
    ReadOnlyEntityDef: { kind: 'read-only-entity', group: 'entities' },
    AggregateDef: { kind: 'aggregate', group: 'aggregates' },
    ValueDef: { kind: 'value', group: 'values' },
    EnumDef: { kind: 'enum', group: 'enums' },
    CommandDef: { kind: 'command', group: 'commands' },
    QueryDef: { kind: 'query', group: 'queries' },
    EventDef: { kind: 'event', group: 'events' },
    ExternalEventDef: { kind: 'external-event', group: 'events' },
    ErrorEventDef: { kind: 'error-event', group: 'events' },
    TemporalEventDef: { kind: 'temporal-event', group: 'events' },
    DomainServiceDef: { kind: 'domain-service', group: 'services' },
    ApplicationServiceDef: { kind: 'application-service', group: 'services' },
    InfrastructureServiceDef: { kind: 'infrastructure-service', group: 'services' },
    RepositoryDef: { kind: 'repository', group: 'repositories' },
    InterfaceDef: { kind: 'interface', group: 'interfaces' },
    ReactionDef: { kind: 'reaction', group: 'reactions' },
    InvariantDef: { kind: 'invariant', group: 'invariants' },
    AgreementDef: { kind: 'agreement', group: 'agreements' },
};

function normalizeDefinition(def: ast.Definition): { group: string; construct: ConstructModel } {
    const spec = KIND_BY_TYPE[def.$type] ?? { kind: def.$type, group: 'other' };
    const d = def as unknown as Record<string, unknown>;

    const base: ConstructModel = {
        kind: spec.kind,
        name: nameOf(d.name),
        description: descOf(d.description as ast.Description | undefined),
        metadata: metaOf(d.metadata as ast.MetadataBlock | undefined),
        satisfies: satisfiesOf(d.satisfies as ast.SatisfiesDecl | undefined),
    };

    if (ast.isEnumDef(def)) {
        // `of ValueType` — the enum holds instances of a value type, which must
        // then declare a `code` field.
        base.valueType = def.valueType ? nameOf(def.valueType) : undefined;
        base.values = def.values.map(v =>
            compact({
                name: nameOf(v.name),
                value: v.value ? literalScalar(v.value) : undefined,
                description: descOf(v.description),
            }),
        );
    } else if (ast.isValueDef(def)) {
        base.fields = fieldsOf(def.fields);
        base.operations = nonEmpty((def.operations?.ops ?? []).map(summarizeValueOp));
        base.invariants = invariantsOf(def.invariants);
    } else if (ast.isEntityDef(def)) {
        base.identity = identityOf(def.identity);
        base.duplicateDetection = def.duplicateDetection ? cleanValue(def.duplicateDetection.expr) : undefined;
        base.fields = fieldsOf(def.fields);
        base.references = referencesOf(def.references);
        base.operations = operationsOf(def.operations);
        base.stateMachines = statesOf(def.states);
        base.invariants = invariantsOf(def.invariants);
    } else if (ast.isReadOnlyEntityDef(def)) {
        // Master data: state owned upstream. Observable here, not mutable here.
        // absent only under `observed` (the finding no-source)
        base.sourcedFrom = def.sourcedFrom ? nameOf(def.sourcedFrom.source) : undefined;
        base.sourceEntity = def.sourcedFrom?.entity ? nameOf(def.sourcedFrom.entity) : undefined;
        base.sourceMap = nonEmpty((def.sourcedFrom?.map ?? []).map(m => ({ slot: nameOf(m.slot), field: nameOf(m.field) })));
        base.syncedVia = def.syncedVia?.pattern;
        base.refresh = def.syncedVia?.onChange ? { mode: 'on-change' } : def.syncedVia?.schedule !== undefined ? { mode: 'every', schedule: def.syncedVia.schedule } : undefined;
        base.projectedBy = def.projectedBy ? nameOf(def.projectedBy.adapter) : undefined;
        base.identity = identityOf(def.identity);
        base.fields = fieldsOf(def.fields);
        base.references = referencesOf(def.references);
        base.operations = nonEmpty((def.operations?.ops ?? []).map(summarizeSafeOp));
        base.invariants = invariantsOf(def.invariants);
    } else if (ast.isAggregateDef(def)) {
        // The aggregate IS its root; `entities` lists the non-root children.
        base.identity = identityOf(def.identity);
        base.duplicateDetection = def.duplicateDetection ? cleanValue(def.duplicateDetection.expr) : undefined;
        base.fields = fieldsOf(def.fields);
        // absent only in an AST recovered from a syntax error: best-effort output, never a crash
        base.entities = (def.entities?.entities ?? []).map(nameOf);
        base.references = referencesOf(def.references);
        base.operations = operationsOf(def.operations);
        base.stateMachines = statesOf(def.states);
        base.invariants = invariantsOf(def.invariants);
    } else if (ast.isCommandDef(def)) {
        // A command always carries an identifier — the correlation id.
        base.identity = identityOf(def.identity);
        base.fields = fieldsOf(def.fields);
    } else if (ast.isQueryDef(def)) {
        // either absent only under `observed` (the findings no-repository, no-return)
        base.readsFrom = def.readsFrom ? nameOf(def.readsFrom.repository) : undefined;
        base.fields = fieldsOf(def.fields);
        base.returns = def.returnType ? typeToString(def.returnType) : undefined;
    } else if (ast.isEventDef(def) || ast.isErrorEventDef(def)) {
        base.about = def.about ? nameOf(def.about.entity) : undefined;
        base.causedBy = def.causedBy ? nameOf(def.causedBy.cause) : undefined;
        base.fields = fieldsOf(def.fields);
    } else if (ast.isExternalEventDef(def)) {
        // Consumed through a reaction, never straight into a command.
        // absent only under `observed` (no-source)
        base.from = def.source === undefined ? undefined : nameOf(def.source);
        base.about = def.about ? nameOf(def.about.entity) : undefined;
        base.fields = fieldsOf(def.fields);
    } else if (ast.isTemporalEventDef(def)) {
        base.about = def.about ? nameOf(def.about.entity) : undefined;
        // absent only under `observed` (no-anchor)
        base.anchor = def.anchor ? anchorOf(def.anchor) : undefined;
        base.guard = def.guard ? cleanValue(def.guard.expr) : undefined;
        base.fields = fieldsOf(def.fields);
    } else if (ast.isDomainServiceDef(def)) {
        base.calls = def.calls ? def.calls.services.map(nameOf) : undefined;
        base.operations = operationsOf(def.operations);
    } else if (ast.isApplicationServiceDef(def)) {
        base.exposedBy = def.exposedBy ? nameOf(def.exposedBy.interface) : undefined;
        base.operations = operationsOf(def.operations);
    } else if (ast.isInfrastructureServiceDef(def)) {
        base.describedBy = def.describedBy ? nameOf(def.describedBy.interface) : undefined;
        base.operations = nonEmpty(def.operations.ops.map(summarizeSignature));
    } else if (ast.isRepositoryDef(def)) {
        base.for = def.entity === undefined ? undefined : nameOf(def.entity); // absent only under `observed` (no-entity)
        base.readOnly = def.readOnly || undefined;
        base.describedBy = def.describedBy ? nameOf(def.describedBy.interface) : undefined;
        base.operations = nonEmpty(def.ops.map(summarizeSignature));
    } else if (ast.isInterfaceDef(def)) {
        return { group: spec.group, construct: normalizeInterface(def) };
    } else if (ast.isReactionDef(def)) {
        // The sole event -> command edge, uniform across all four event types.
        base.triggeredBy = def.triggeredBy.events.map(nameOf);
        base.guard = def.guard ? cleanValue(def.guard.expr) : undefined;
        base.effects = nameOf(def.effects.command);
        base.arguments = nonEmpty(def.effects.assignments.map(a => cleanNode(a)));
    } else if (ast.isInvariantDef(def)) {
        base.on = dotPathToString(def.scope);
        base.must = cleanValue(def.must.expr);
        base.enforcement = enforcementToString(def.enforcement);
    } else if (ast.isAgreementDef(def)) {
        base.participants = def.participants.participants.map(nameOf);
        base.predicate = cleanValue(def.predicate.expr);
        base.reconciliation = reconciliationOf(def.reconciliation);
    }

    return { group: spec.group, construct: compact(base) as ConstructModel };
}

function anchorOf(a: ast.TemporalAnchor): Record<string, unknown> {
    if (ast.isRelativeAnchor(a)) {
        return compact({ kind: 'relative', reference: nameOf(a.event), offset: cleanValue(a.offset) });
    }
    if (ast.isAbsoluteAnchor(a)) {
        return { kind: 'absolute', instant: dotPathToString(a.instant) };
    }
    return { kind: 'recurring', schedule: a.schedule };
}

function reconciliationOf(r: ast.ReconciliationDef): Record<string, unknown> {
    const trigger = r.trigger.schedule
        ? { schedule: r.trigger.schedule }
        : { events: r.trigger.events.map(nameOf) };
    return compact({
        name: nameOf(r.name),
        description: descOf(r.description),
        metadata: metaOf(r.metadata),
        satisfies: satisfiesOf(r.satisfies),
        trigger,
        detection: r.detection,
        compensation: r.compensation.commands.map(nameOf),
        coordination: r.coordination ?? undefined,
        // The chain must terminate: the final action is alert / suspend / manual.
        escalation: r.escalation
            ? compact({
                  description: descOf(r.escalation.description),
                  metadata: metaOf(r.escalation.metadata),
                  satisfies: satisfiesOf(r.escalation.satisfies),
                  steps: nonEmpty(
                      r.escalation.steps.map(s =>
                          compact({
                              name: nameOf(s.name),
                              description: descOf(s.description),
                              metadata: metaOf(s.metadata),
                              satisfies: satisfiesOf(s.satisfies),
                              when: cleanValue(s.when),
                              action: cleanValue(s.action),
                          }),
                      ),
                  ),
              })
            : undefined,
    });
}

function groupDefinitions(defs: ast.Definition[]): DefinitionGroups | undefined {
    const groups: DefinitionGroups = {};
    for (const def of defs) {
        if (!def || typeof def.$type !== 'string') continue;
        // Isolate each definition: a malformed node from a partial/recovered AST
        // degrades to a placeholder instead of aborting the whole serialization.
        try {
            const { group, construct } = normalizeDefinition(def);
            (groups[group] ??= []).push(construct);
        } catch {
            const d = def as unknown as Record<string, unknown>;
            (groups.other ??= []).push({
                kind: def.$type,
                name: nameOf(d.name),
                _unparsed: true,
            });
        }
    }
    return Object.keys(groups).length > 0 ? groups : undefined;
}

// ---------------------------------------------------------------------------
// Container normalization (organization / context / module)
// ---------------------------------------------------------------------------

function normalizeModule(mod: ast.ModuleDef): ModuleModel {
    return compact({
        name: nameOf(mod.name),
        description: descOf(mod.description),
        metadata: metaOf(mod.metadata),
        satisfies: satisfiesOf(mod.satisfies),
        // The two interface relations are NOT symmetric: `exposes` is the public
        // surface; `requires` is what the module needs given to it.
        exposes: mod.exposes ? nonEmpty(mod.exposes.interfaces.map(nameOf)) : undefined,
        requires: mod.requires ? nonEmpty(mod.requires.interfaces.map(nameOf)) : undefined,
        dependencies: mod.dependsOn ? nonEmpty(mod.dependsOn.modules.map(nameOf)) : undefined,
        definitions: groupDefinitions(mod.members),
    }) as ModuleModel;
}

function normalizeRelations(map?: ast.ContextMapBlock): RelationModel[] | undefined {
    if (!map || map.relations.length === 0) return undefined;
    return map.relations.map(r => {
        const direction = ast.isUpstreamRelation(r)
            ? 'upstream'
            : ast.isDownstreamRelation(r)
              ? 'downstream'
              : 'symmetric';
        return { direction, pattern: (r as { pattern: string }).pattern, target: nameOf(r.target) };
    });
}

function normalizeContext(ctx: ast.ContextDef): ContextModel {
    const modules = ctx.members.filter(ast.isModuleDef);
    const defs = ctx.members.filter((m): m is ast.Definition => !ast.isModuleDef(m));
    return compact({
        name: nameOf(ctx.name),
        shortname: ctx.shortname ? nameOf(ctx.shortname.value) : undefined,
        level: (ctx.level as ContextModel['level']) || undefined,
        description: descOf(ctx.description),
        metadata: metaOf(ctx.metadata),
        satisfies: satisfiesOf(ctx.satisfies),
        requirementsSource: ctx.requirementsSource?.path,
        models: nonEmpty((ctx.models?.subdomains ?? []).map(nameOf)),
        contextMap: normalizeRelations(ctx.contextMap),
        modules: nonEmpty(modules.map(normalizeModule)),
        definitions: groupDefinitions(defs),
    }) as ContextModel;
}

function normalizeSubdomain(sub: ast.SubdomainDecl): SubdomainModel {
    return compact({
        name: nameOf(sub.name),
        classification: sub.classification,
        description: descOf(sub.description),
        metadata: metaOf(sub.metadata),
    }) as SubdomainModel;
}

function normalizeOrganization(org: ast.OrganizationDef): OrganizationModel {
    return compact({
        name: nameOf(org.name),
        description: descOf(org.description),
        metadata: metaOf(org.metadata),
        satisfies: satisfiesOf(org.satisfies),
        requirementsSource: org.requirementsSource?.path,
        subdomains: nonEmpty(org.subdomains.map(normalizeSubdomain)),
        contexts: nonEmpty(org.contexts.map(normalizeContext)),
    }) as OrganizationModel;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * The files of one organization as one model (R1.1 of the operation semantics):
 * organizations of one name merge, their contexts and subdomains in file order;
 * a file with no organization (a shared kernel's `context Shared { … }`) joins
 * the organization when the files declare exactly one, and stays at the root
 * otherwise; modules and loose definitions stay at the root. A model of one file
 * is that file's.
 */
export function mergeDomains(models: DomainModel[]): DomainModel {
    if (models.length === 1) return models[0];
    const organizations: OrganizationModel[] = [];
    const contexts: ContextModel[] = [];
    const modules: ModuleModel[] = [];
    const definitions: DefinitionGroups = {};
    for (const m of models) {
        for (const o of m.organizations ?? []) {
            const same = organizations.find(x => x.name === o.name);
            if (!same) {
                organizations.push({ ...o, subdomains: o.subdomains ? [...o.subdomains] : undefined, contexts: o.contexts ? [...o.contexts] : undefined });
                continue;
            }
            for (const key of ['description', 'metadata', 'requirementsSource'] as const) if (same[key] === undefined && o[key] !== undefined) (same as unknown as Record<string, unknown>)[key] = o[key];
            for (const sd of o.subdomains ?? []) if (!(same.subdomains ??= []).some(x => x.name === sd.name)) same.subdomains.push(sd);
            (same.contexts ??= []).push(...(o.contexts ?? []));
        }
        contexts.push(...(m.contexts ?? []));
        modules.push(...(m.modules ?? []));
        for (const [group, list] of Object.entries(m.definitions ?? {})) (definitions[group] ??= []).push(...list);
    }
    // a kernel shared by the contexts of the one organization is one of its contexts
    const loose = organizations.length === 1 ? (organizations[0].contexts = [...(organizations[0].contexts ?? []), ...contexts.splice(0)], []) : contexts;
    return compact({
        $schema: DOMAIN_MODEL_SCHEMA,
        parser: { name: 'specy-domain', version: PARSER_VERSION },
        organizations: nonEmpty(organizations.map(o => compact(o))),
        contexts: nonEmpty(loose),
        modules: nonEmpty(modules),
        definitions: Object.keys(definitions).length ? definitions : undefined,
    });
}

export function normalizeDomain(file: ast.DomainFile): DomainModel {
    const organizations: OrganizationModel[] = [];
    const contexts: ContextModel[] = [];
    const modules: ModuleModel[] = [];
    const looseDefs: ast.Definition[] = [];

    for (const el of file.elements) {
        if (ast.isOrganizationDef(el)) organizations.push(normalizeOrganization(el));
        else if (ast.isContextDef(el)) contexts.push(normalizeContext(el));
        else if (ast.isModuleDef(el)) modules.push(normalizeModule(el));
        else looseDefs.push(el);
    }

    return compact({
        $schema: DOMAIN_MODEL_SCHEMA,
        parser: { name: 'specy-domain', version: PARSER_VERSION },
        organizations: nonEmpty(organizations),
        contexts: nonEmpty(contexts),
        modules: nonEmpty(modules),
        definitions: groupDefinitions(looseDefs),
    });
}
