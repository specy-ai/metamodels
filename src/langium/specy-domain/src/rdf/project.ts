/**
 * The projector: Specy `.domain` files (Langium AST) → an RDF graph of
 * instances of the Specy metamodel (src/rdf/specy.ttl).
 *
 * Two passes. The first indexes every organization, context and definition, and
 * the members a reference may name (fields, operations, states), so every IRI is
 * known before any name is resolved. The second emits the triples.
 *
 * Name resolution (the grammar's references are plain names, not links):
 *   1. a definition of the expected kind in the referencing element's context;
 *   2. else one of the expected kind elsewhere in the projected files;
 *   3. else a definition of any kind with that name (so the shapes can say
 *      "this trigger is a command, not an event" about the real node);
 *   4. else an IRI in the referencing context's namespace that no triple types:
 *      the shapes report it, and the projector warns.
 *
 * The projector judges nothing: the model's rules are the shapes'
 * (src/rdf/specy.shacl.ttl). It never stores what the metamodel derives
 * (a command's target, an event's raising operation, a machine's start state).
 */
import { CstUtils, isLeafCstNode, type AstNode } from 'langium';
import type * as ast from '../generated/ast.js';
import { collapse } from '../formats/kit/text.js';
import { Coverage, NoCoverage } from './coverage.js';
import { CONTEXT } from './generated/context.js';
import { Graph, RDF_TYPE, SPECY, bool, dec, int, iri, scalar, specy, str, type Term } from './graph.js';
import { DEFAULT_BASE, ELIDED, isAbsolute, lowerFirst, segment, slug, upperFirst } from './iri.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface ProjectInput {
    fileName: string;
    text: string;
    ast: ast.DomainFile;
}

export interface ProjectOptions {
    /** Base of every M1 IRI (default https://specy.ai/m/). */
    base?: string;
    /** Organization segment for files that elide the organization. */
    org?: string;
    /** Context segment for files that elide the context. */
    context?: string;
    /** Record what the projector reads (tests, `specy rdf --coverage`). */
    coverage?: Coverage;
}

export interface ProjectDiagnostic {
    severity: 'error' | 'warning';
    file: string;
    line: number;
    message: string;
}

export interface Namespace {
    prefix: string;
    iri: string;
}

export interface Projection {
    graph: Graph;
    namespaces: Namespace[];
    diagnostics: ProjectDiagnostic[];
}

export function project(inputs: ProjectInput[], options: ProjectOptions = {}): Projection {
    return new Projector(inputs, options).run();
}

// ---------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------

const ENTITY = ['EntityDef', 'ReadOnlyEntityDef', 'AggregateDef'];
const TYPE = ['ValueDef', 'EnumDef', ...ENTITY];
const EVENT = ['EventDef', 'ExternalEventDef', 'ErrorEventDef', 'TemporalEventDef'];
const COMMAND = ['CommandDef'];
const CAUSE = ['CommandDef', 'QueryDef'];
const REPOSITORY = ['RepositoryDef'];
const INFRA = ['InfrastructureServiceDef', 'RepositoryDef'];
const INTERFACE = ['InterfaceDef'];
const OWNER = [...ENTITY, 'ValueDef', 'DomainServiceDef', 'ApplicationServiceDef', 'InfrastructureServiceDef', 'RepositoryDef'];

const CLASS_OF: Record<string, string> = {
    EnumDef: 'Enum',
    ValueDef: 'ValueType',
    EntityDef: 'Entity',
    ReadOnlyEntityDef: 'ReadOnlyEntity',
    AggregateDef: 'Aggregate',
    CommandDef: 'Command',
    QueryDef: 'Query',
    EventDef: 'InternalEvent',
    ExternalEventDef: 'ExternalEvent',
    ErrorEventDef: 'ErrorEvent',
    DomainServiceDef: 'DomainService',
    ApplicationServiceDef: 'ApplicationService',
    InfrastructureServiceDef: 'InfrastructureService',
    RepositoryDef: 'Repository',
    InterfaceDef: 'Interface',
    ReactionDef: 'Reaction',
    InvariantDef: 'Invariant',
    AgreementDef: 'Agreement',
    ReconciliationDef: 'Reconciliation',
};

const PRIMITIVE: Record<string, string> = {
    string: 'StringType', int: 'IntType', integer: 'IntegerType', long: 'LongType', decimal: 'DecimalType',
    boolean: 'BooleanType', date: 'DateType', datetime: 'DateTimeType', time: 'TimeType',
    duration: 'DurationType', uuid: 'UuidType', void: 'VoidType',
};

const PATTERN: Record<string, string> = {
    OHS: 'OpenHostService', CS: 'CustomerSupplier', Conformist: 'Conformist', ACL: 'AntiCorruptionLayer',
    SharedKernel: 'SharedKernel', PublishedLanguage: 'PublishedLanguage', Partnership: 'Partnership', SeparateWays: 'SeparateWays',
};

const TEMPORAL_CONSTRAINT: Record<string, string> = {
    past: 'Past', future: 'Future', pastOrPresent: 'PastOrPresent', futureOrPresent: 'FutureOrPresent',
};

// ---------------------------------------------------------------------------
// Index structures
// ---------------------------------------------------------------------------

interface Org {
    iri: string;
    ns: string;
    slug: string;
    name?: string;
    declared: boolean;
    subdomains: Map<string, string>;
}

interface Ctx {
    iri: string;
    ns: string;
    key: string;
    name?: string;
    org: Org;
    declared: boolean;
    defs: Map<string, Def[]>;
    modules: Map<string, string>;
}

interface Def {
    iri: string;
    name: string;
    type: string;
    node: AstNode;
    ctx: Ctx;
    /** The IRI of the enclosing module or context, when the file declares one. */
    container?: string;
    file: ProjectInput;
    members: Members;
}

interface OpEntry {
    iri: string;
    /** The ways a reference may name it: name, label, command, camelCase command. */
    keys: string[];
    node: AstNode;
}

interface Members {
    fields: Map<string, string>;
    ops: OpEntry[];
    machines: Map<string, { iri: string; states: Map<string, string> }>;
    identity?: { name: string; type: string };
}

interface Scope {
    ctx: Ctx;
    /** The element whose fields bare names in an expression refer to. */
    owner?: Def;
    /** The command an operation handles: `command.x` reads it. */
    command?: string;
    params?: Map<string, string>;
    binders?: Set<string>;
}

interface ElementSpan {
    iri: string;
    g: string;
    start: number;
    end: number;
}

interface FileState {
    input: ProjectInput;
    elements: ElementSpan[];
    /** Source ranges kept as text literals: their comments are already in the graph. */
    texts: Array<[number, number]>;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** The level of the context a node is written in (domain.ebnf, rule 21): `observed` or `strict`. */
function levelOf(node: AstNode | undefined): 'strict' | 'observed' {
    for (let at = node; at; at = at.$container) if (at.$type === 'ContextDef') return (at as ast.ContextDef).level === 'observed' ? 'observed' : 'strict';
    return 'strict';
}

function typeToString(ft: ast.FieldType | undefined): string {
    if (!ft) return 'unknown';
    const t = ft as unknown as { $type: string; value?: string; kind?: string; elementType?: ast.FieldType; valueType?: ast.FieldType; typeName?: string };
    if (t.$type === 'PrimitiveType') return t.value!;
    // an observed context's type the language has no word for: its words, kept in the text only
    if (t.$type === 'OpaqueType') return `opaque "${(ft as ast.OpaqueType).text}"`;
    if (t.$type === 'CollectionType') {
        return t.valueType ? `${t.kind}<${typeToString(t.elementType)}, ${typeToString(t.valueType)}>` : `${t.kind}<${typeToString(t.elementType)}>`;
    }
    if (t.$type === 'GenericType') {
        const inner = t.valueType ? `${typeToString(t.elementType)}, ${typeToString(t.valueType)}` : typeToString(t.elementType);
        return `${t.typeName}<${inner}>`;
    }
    return t.typeName ?? 'unknown';
}

function pathSegments(dp: ast.DotPath | undefined): string[] {
    return (dp?.segments ?? []).map(s => s.value).filter(v => v !== undefined && v !== '');
}

function metaValue(m: ast.MetadataBlock | undefined, key: string): string | undefined {
    const e = m?.entries.find(x => x.key === key);
    return e ? String(e.value.value) : undefined;
}

function literalKind(lit: ast.LiteralValue): 'string' | 'number' | 'boolean' {
    return lit.$type === 'NumberLiteral' ? 'number' : lit.$type === 'BooleanLiteral' ? 'boolean' : 'string';
}

/** Strip the indentation the first line does not show, so a multi-line text reads as written. */
function dedent(text: string): string {
    const lines = text.replace(/\r\n/g, '\n').split('\n').map(l => l.replace(/\s+$/, ''));
    const rest = lines.slice(1).filter(l => l.trim() !== '');
    const indent = rest.length ? Math.min(...rest.map(l => l.length - l.trimStart().length)) : 0;
    return [lines[0].trim(), ...lines.slice(1).map(l => l.slice(Math.min(indent, l.length - l.trimStart().length)))].join('\n').trim();
}

/** Prefixes a namespace must not take: the fixed ones, and every term of the JSON-LD context it would hide. */
const RESERVED = new Set(['specy', 'rdf', 'rdfs', 'xsd', 'owl', 'sh', ...Object.keys(CONTEXT['@context'])]);

function prefixOf(key: string, taken: Set<string>): string {
    let p = /^[A-Za-z][A-Za-z0-9_-]*$/.test(key) ? key : `ctx_${slug(key)}`;
    if (RESERVED.has(p)) p = `${p}_ctx`;
    let candidate = p;
    for (let i = 2; taken.has(candidate); i++) candidate = `${p}${i}`;
    taken.add(candidate);
    return candidate;
}

// ---------------------------------------------------------------------------
// The projector
// ---------------------------------------------------------------------------

class Projector {
    private readonly graph = new Graph();
    private readonly diagnostics: ProjectDiagnostic[] = [];
    private readonly base: string;
    private readonly cov: Coverage;
    private readonly orgs = new Map<string, Org>();
    private readonly ctxs = new Map<string, Ctx>();
    private readonly ctxByName = new Map<string, Ctx[]>();
    private readonly allDefs = new Map<string, Def[]>();
    private readonly defByNode = new Map<AstNode, Def>();
    private readonly minted = new Map<string, AstNode>();
    /** Per operation or transition, how many of its effect clauses carried a guard so far. */
    private readonly effectGuards = new Map<string, number>();
    private readonly opIri = new Map<AstNode, string>();
    private readonly files: FileState[];
    private file!: FileState;

    constructor(
        inputs: ProjectInput[],
        private readonly options: ProjectOptions,
    ) {
        this.base = options.base ?? DEFAULT_BASE;
        this.cov = options.coverage ?? new NoCoverage();
        this.files = inputs.map(input => ({ input: { ...input, ast: this.cov.track(input.ast) }, elements: [], texts: [] }));
    }

    run(): Projection {
        for (const f of this.files) {
            this.file = f;
            this.indexFile(f.input);
        }
        for (const f of this.files) {
            this.file = f;
            this.emitFile(f.input);
            this.attachComments(f);
        }
        const taken = new Set<string>();
        const namespaces: Namespace[] = [];
        for (const ctx of [...this.ctxs.values()].sort((a, b) => (a.ns < b.ns ? -1 : 1))) {
            namespaces.push({ prefix: prefixOf(ctx.key === ELIDED ? 'local' : ctx.key, taken), iri: ctx.ns });
        }
        for (const org of this.orgs.values()) namespaces.push({ prefix: prefixOf(org.slug === ELIDED ? 'org' : org.slug, taken), iri: org.ns });
        return { graph: this.graph, namespaces, diagnostics: this.diagnostics };
    }

    // ----- diagnostics, minting ---------------------------------------------

    private diag(severity: ProjectDiagnostic['severity'], node: AstNode | undefined, message: string): void {
        const line = node?.$cstNode ? node.$cstNode.range.start.line + 1 : 1;
        this.diagnostics.push({ severity, file: this.file.input.fileName, line, message });
    }

    /** Register an IRI for a node; two nodes on one IRI is an error, and the second gets a suffix. */
    private mint(candidate: string, node: AstNode): string {
        let value = candidate;
        const owner = this.minted.get(value);
        if (owner !== undefined && owner !== node) {
            let i = 2;
            while (this.minted.has(`${candidate}-${i}`)) i++;
            value = `${candidate}-${i}`;
            // in an observed context two elements of one name are the code's (an overload): kept, and said
            if (levelOf(node) === 'observed') this.diag('warning', node, `Two elements of an observed context project onto the IRI <${candidate}> (the code declares both, an overload); this one is written <${value}>.`);
            else this.diag('error', node, `Two elements project onto the IRI <${candidate}>; this one is written <${value}>. Rename one, or pin one with meta { iri = "…" }.`);
        }
        this.minted.set(value, node);
        return value;
    }

    private member(parent: string, marker: string, key: string, pin?: string): string {
        if (pin !== undefined && isAbsolute(pin)) return pin;
        return `${parent}.${marker ? `${marker}.` : ''}${segment(pin ?? key)}`;
    }

    // ----- pass 1: index ----------------------------------------------------

    private orgFor(node: ast.OrganizationDef | undefined): Org {
        const s = node ? (metaValue(node.metadata, 'iri') ?? node.name.toLowerCase()) : (this.options.org ?? ELIDED);
        const orgIri = isAbsolute(s) ? s.replace(/\/+$/, '') : `${this.base}${segment(s)}`;
        let org = this.orgs.get(orgIri);
        if (!org) {
            org = { iri: orgIri, ns: `${orgIri}/`, slug: segment(isAbsolute(s) ? (node?.name ?? 'org').toLowerCase() : s), declared: false, subdomains: new Map() };
            this.orgs.set(orgIri, org);
        }
        if (node) {
            org.declared = true;
            org.name = node.name;
        }
        return org;
    }

    private ctxFor(node: ast.ContextDef | undefined, org: Org): Ctx {
        const key = node ? (metaValue(node.metadata, 'iri') ?? node.shortname?.value ?? node.name.toLowerCase()) : (this.options.context ?? ELIDED);
        const ctxIri = isAbsolute(key) ? key.replace(/\/+$/, '') : `${org.ns}${segment(key)}`;
        let ctx = this.ctxs.get(ctxIri);
        if (!ctx) {
            ctx = { iri: ctxIri, ns: `${ctxIri}/`, key: segment(key), org, declared: false, defs: new Map(), modules: new Map() };
            this.ctxs.set(ctxIri, ctx);
        }
        if (node) {
            if (ctx.declared && ctx.name !== node.name) {
                this.diag('error', node, `Contexts \`${ctx.name}\` and \`${node.name}\` both project onto <${ctxIri}>: give one another shortname, or pin it with meta { iri = "…" }.`);
            }
            ctx.declared = true;
            ctx.name = node.name;
            const list = this.ctxByName.get(node.name) ?? [];
            if (!list.includes(ctx)) list.push(ctx);
            this.ctxByName.set(node.name, list);
        }
        return ctx;
    }

    private indexFile(input: ProjectInput): void {
        for (const el of input.ast.elements) {
            switch (el.$type) {
                case 'OrganizationDef': {
                    const org = this.orgFor(el);
                    for (const sd of el.subdomains) {
                        org.subdomains.set(sd.name, this.mint(`${org.ns}subdomain/${segment(metaValue(sd.metadata, 'iri') ?? sd.name)}`, sd));
                    }
                    for (const c of el.contexts) this.indexContext(c, org, input);
                    break;
                }
                case 'ContextDef':
                    this.indexContext(el, this.orgFor(undefined), input);
                    break;
                case 'ModuleDef':
                    this.indexModule(el, this.ctxFor(undefined, this.orgFor(undefined)), input);
                    break;
                default:
                    this.indexDef(el as ast.Definition, this.ctxFor(undefined, this.orgFor(undefined)), input, undefined);
            }
        }
    }

    private indexContext(node: ast.ContextDef, org: Org, input: ProjectInput): void {
        const ctx = this.ctxFor(node, org);
        for (const m of node.members) {
            if (m.$type === 'ModuleDef') this.indexModule(m, ctx, input);
            else this.indexDef(m as ast.Definition, ctx, input, ctx.iri);
        }
    }

    private indexModule(node: ast.ModuleDef, ctx: Ctx, input: ProjectInput): void {
        const modIri = this.mint(`${ctx.ns}module.${segment(metaValue(node.metadata, 'iri') ?? node.name)}`, node);
        ctx.modules.set(node.name, modIri);
        for (const d of node.members) this.indexDef(d, ctx, input, modIri);
    }

    private indexDef(node: ast.Definition, ctx: Ctx, input: ProjectInput, container: string | undefined): void {
        const name = (node as { name: string }).name;
        const pin = metaValue((node as { metadata?: ast.MetadataBlock }).metadata, 'iri');
        const defIri = this.mint(pin !== undefined && isAbsolute(pin) ? pin : `${ctx.ns}${segment(pin ?? name)}`, node);
        const def: Def = { iri: defIri, name, type: node.$type, node, ctx, container, file: input, members: { fields: new Map(), ops: [], machines: new Map() } };
        this.register(def);
        this.indexMembers(def);
        if (node.$type === 'AgreementDef') {
            const r = node.reconciliation;
            const rPin = metaValue(r.metadata, 'iri');
            const rIri = this.mint(rPin !== undefined && isAbsolute(rPin) ? rPin : `${ctx.ns}${segment(rPin ?? r.name)}`, r);
            this.register({ iri: rIri, name: r.name, type: 'ReconciliationDef', node: r, ctx, container, file: input, members: { fields: new Map(), ops: [], machines: new Map() } });
        }
    }

    private register(def: Def): void {
        const local = def.ctx.defs.get(def.name) ?? [];
        local.push(def);
        def.ctx.defs.set(def.name, local);
        const all = this.allDefs.get(def.name) ?? [];
        all.push(def);
        this.allDefs.set(def.name, all);
        this.defByNode.set(def.node, def);
    }

    private indexMembers(def: Def): void {
        const n = def.node as unknown as Record<string, unknown>;
        const m = def.members;
        const identity = n.identity as ast.IdentityDecl | undefined;
        if (identity) {
            m.identity = { name: identity.name, type: typeToString(identity.type) };
            m.fields.set(identity.name, this.mint(`${def.iri}.${segment(identity.name)}`, identity));
        }
        const fields = (n.fields as ast.FieldsBlock | undefined)?.fields ?? [];
        for (const f of fields) {
            // A field restating the identity (`identity id : uuid` + `fields { id : uuid required }`)
            // is the same field: one node, linked by specy:identity and specy:hasField.
            if (identity && f.name === identity.name) continue;
            m.fields.set(f.name, this.mint(`${def.iri}.${segment(f.name)}`, f));
        }
        for (const r of (n.references as ast.ReferencesBlock | undefined)?.refs ?? []) {
            m.fields.set(r.name, this.mint(`${def.iri}.${segment(r.name)}`, r));
        }
        const opsBlock = n.operations as { ops?: AstNode[] } | undefined;
        const ops: AstNode[] = [...(opsBlock?.ops ?? [])];
        if (def.type === 'RepositoryDef') ops.push(...(n.ops as AstNode[]));
        if (def.type === 'InterfaceDef') ops.push(...(n.members as AstNode[]).filter(x => x.$type === 'OperationSignature'));
        for (const op of ops) {
            const o = op as unknown as { $type: string; label?: string; command?: string; name?: string; metadata?: ast.MetadataBlock };
            const key = o.$type === 'CommandTriggeredOp' ? o.command! : o.name!;
            const opIri = this.mint(this.member(def.iri, 'op', key, metaValue(o.metadata, 'iri')), op);
            const keys = o.$type === 'CommandTriggeredOp' ? [o.label!, o.command!, lowerFirst(o.command!)] : [o.name!];
            m.ops.push({ iri: opIri, keys, node: op });
            this.opIri.set(op, opIri);
        }
        for (const machine of (n.states as ast.StatesBlock | undefined)?.machines ?? []) {
            const mIri = this.mint(this.member(def.iri, 'sm', machine.name, metaValue(machine.metadata, 'iri')), machine);
            const states = new Map<string, string>();
            for (const s of machine.members) {
                if (s.$type === 'StateDef') states.set(s.name, this.mint(this.member(mIri, '', s.name, metaValue(s.metadata, 'iri')), s));
            }
            m.machines.set(machine.name, { iri: mIri, states });
        }
    }

    // ----- resolution -------------------------------------------------------

    private candidates(name: string, kinds: string[] | undefined, ctx: Ctx): Def[] {
        const ok = (d: Def) => !kinds || kinds.includes(d.type);
        const local = (ctx.defs.get(name) ?? []).filter(ok);
        if (local.length) return local;
        const global = (this.allDefs.get(name) ?? []).filter(ok);
        const sameOrg = global.filter(d => d.ctx.org === ctx.org);
        return sameOrg.length ? sameOrg : global;
    }

    /** Resolve without reporting: the definition, or undefined. */
    private find(name: string, kinds: string[] | undefined, ctx: Ctx): Def | undefined {
        const exact = this.candidates(name, kinds, ctx);
        if (exact.length) return exact[0];
        return kinds ? this.candidates(name, undefined, ctx)[0] : undefined;
    }

    private resolve(name: string, kinds: string[], ctx: Ctx, use: string, node: AstNode): string {
        const exact = this.candidates(name, kinds, ctx);
        if (exact.length > 1) this.diag('warning', node, `\`${name}\` (${use}) is ambiguous: ${exact.map(d => `<${d.iri}>`).join(', ')}; the first is used.`);
        if (exact.length) return exact[0].iri;
        const any = this.candidates(name, undefined, ctx);
        if (any.length) return any[0].iri;
        this.diag('warning', node, `\`${name}\` (${use}) resolves to no definition in the projected files.`);
        return `${ctx.ns}${segment(name)}`;
    }

    private resolveOp(owner: Def | undefined, ref: string, ctx: Ctx, use: string, node: AstNode): string {
        const hit = owner?.members.ops.find(o => o.keys.includes(ref));
        if (hit) return hit.iri;
        this.diag('warning', node, `${use} \`${ref}\` names no operation of ${owner ? `\`${owner.name}\`` : 'its owner'}.`);
        return `${owner?.iri ?? ctx.ns + '_'}.op.${segment(ref)}`;
    }

    private contextNamed(name: string): Ctx | undefined {
        return this.ctxByName.get(name)?.[0];
    }

    // ----- triples ----------------------------------------------------------

    private add(s: string, p: string, o: Term, g: string): void {
        this.graph.add(s, SPECY + p, o, g);
    }

    private type(s: string, cls: string, g: string): void {
        this.graph.add(s, RDF_TYPE, specy(cls), g);
    }

    private link(s: string, p: string, o: string, g: string): void {
        this.add(s, p, iri(o), g);
    }

    /** The convention every element carries: name, description, metadata, satisfies; and its source span. */
    private element(
        s: string,
        cls: string | string[],
        g: string,
        node: AstNode,
        parts: { name?: string; description?: ast.Description; metadata?: ast.MetadataBlock; satisfies?: ast.SatisfiesDecl },
    ): void {
        for (const c of Array.isArray(cls) ? cls : [cls]) this.type(s, c, g);
        if (parts.name !== undefined) this.add(s, 'name', str(parts.name), g);
        const d = collapse(parts.description?.text);
        if (d !== undefined) this.add(s, 'description', str(d), g);
        for (const id of parts.satisfies?.ids ?? []) this.add(s, 'satisfies', str(id), g);
        for (const e of parts.metadata?.entries ?? []) {
            const m = `${s}.meta.${segment(e.key)}`;
            this.link(s, 'metadata', m, g);
            this.type(m, 'MetadataEntry', g);
            this.add(m, 'key', str(e.key), g);
            this.add(m, 'value', scalar(String(e.value.value), literalKind(e.value)), g);
        }
        const cst = node.$cstNode;
        if (cst) this.file.elements.push({ iri: s, g, start: cst.offset, end: cst.end });
    }

    /** Source text of a node (or of a run of sibling nodes), kept as a literal. */
    private text(nodes: AstNode | AstNode[], reason: string): string {
        const list = (Array.isArray(nodes) ? nodes : [nodes]).filter(n => n.$cstNode);
        for (const n of Array.isArray(nodes) ? nodes : [nodes]) this.cov.asText(n, reason);
        if (!list.length) return '';
        const start = list[0].$cstNode!.offset;
        const end = list[list.length - 1].$cstNode!.end;
        this.file.texts.push([start, end]);
        return dedent(this.file.input.text.slice(start, end));
    }

    // ----- pass 2: emit -----------------------------------------------------

    private emitFile(input: ProjectInput): void {
        for (const el of input.ast.elements) {
            switch (el.$type) {
                case 'OrganizationDef':
                    this.emitOrganization(el);
                    break;
                case 'ContextDef':
                    this.emitContext(el, this.orgFor(undefined));
                    break;
                case 'ModuleDef':
                    this.emitModule(el, this.ctxFor(undefined, this.orgFor(undefined)));
                    break;
                default:
                    this.emitDefinition(el as ast.Definition);
            }
        }
    }

    private emitOrganization(node: ast.OrganizationDef): void {
        // An organization may be split across files: every declaration projects onto the same node.
        const org = this.orgFor(node);
        const g = org.iri;
        this.element(org.iri, 'Organization', g, node, { name: node.name, description: node.description, metadata: node.metadata, satisfies: node.satisfies });
        if (node.requirementsSource) this.add(org.iri, 'requirementsSource', str(node.requirementsSource.path), g);
        for (const sd of node.subdomains) {
            const s = org.subdomains.get(sd.name)!;
            this.element(s, 'Subdomain', g, sd, { name: sd.name, description: sd.description, metadata: sd.metadata });
            this.link(s, 'belongsTo', org.iri, g);
            this.link(s, 'classification', SPECY + upperFirst(sd.classification), g);
        }
        for (const c of node.contexts) this.emitContext(c, org);
    }

    private emitContext(node: ast.ContextDef, org: Org): void {
        const ctx = this.ctxFor(node, org);
        const g = ctx.iri;
        this.element(ctx.iri, 'BoundedContext', g, node, { name: node.name, description: node.description, metadata: node.metadata, satisfies: node.satisfies });
        if (org.declared) this.link(ctx.iri, 'belongsTo', org.iri, g);
        if (node.shortname) this.add(ctx.iri, 'shortname', str(node.shortname.value), g);
        if (node.level) this.add(ctx.iri, 'conformanceLevel', str(node.level), g);
        if (node.requirementsSource) this.add(ctx.iri, 'requirementsSource', str(node.requirementsSource.path), g);
        for (const sd of node.models?.subdomains ?? []) {
            const target = org.subdomains.get(sd);
            if (!target) this.diag('warning', node.models, `\`models ${sd}\`: the organization declares no subdomain \`${sd}\`.`);
            this.link(ctx.iri, 'models', target ?? `${org.ns}subdomain/${segment(sd)}`, g);
        }
        for (const rel of node.contextMap?.relations ?? []) {
            const position = rel.$type === 'UpstreamRelation' ? 'upstream' : rel.$type === 'DownstreamRelation' ? 'downstream' : 'symmetric';
            const r = this.mint(`${ctx.ns}map.${position}.${segment(rel.target)}`, rel);
            this.element(r, 'ContextRelation', g, rel, {});
            this.link(r, 'belongsTo', ctx.iri, g);
            const target = this.contextNamed(rel.target);
            if (!target) this.diag('warning', rel, `Context map entry \`${position} ${rel.target}\`: no bounded context \`${rel.target}\` in the projected files.`);
            this.link(r, 'counterpart', target?.iri ?? `${org.ns}${segment(rel.target.toLowerCase())}`, g);
            this.link(r, 'contextPosition', SPECY + upperFirst(position), g);
            this.link(r, 'pattern', SPECY + PATTERN[rel.pattern], g);
        }
        for (const m of node.members) {
            if (m.$type === 'ModuleDef') this.emitModule(m, ctx);
            else this.emitDefinition(m as ast.Definition);
        }
    }

    private emitModule(node: ast.ModuleDef, ctx: Ctx): void {
        const s = ctx.modules.get(node.name)!;
        const g = ctx.iri;
        this.element(s, 'Module', g, node, { name: node.name, description: node.description, metadata: node.metadata, satisfies: node.satisfies });
        if (ctx.declared) this.link(s, 'belongsTo', ctx.iri, g);
        if (node.requirementsSource) this.add(s, 'requirementsSource', str(node.requirementsSource.path), g);
        for (const i of node.exposes?.interfaces ?? []) this.link(s, 'exposes', this.resolve(i, INTERFACE, ctx, 'exposes', node), g);
        for (const i of node.requires?.interfaces ?? []) this.link(s, 'dependsOn', this.resolve(i, INTERFACE, ctx, 'requires', node), g);
        for (const mod of node.dependsOn?.modules ?? []) {
            let target = ctx.modules.get(mod);
            if (!target) {
                for (const c of this.ctxs.values()) target ??= c.modules.get(mod);
            }
            if (!target) this.diag('warning', node.dependsOn, `\`depends on ${mod}\`: no module \`${mod}\` in the projected files.`);
            this.link(s, 'dependsOn', target ?? `${ctx.ns}module.${segment(mod)}`, g);
        }
        for (const d of node.members) this.emitDefinition(d);
    }

    private emitDefinition(node: ast.Definition): void {
        const def = this.defByNode.get(node)!;
        const s = def.iri;
        const g = def.ctx.iri;
        const ctx = def.ctx;
        const cls = node.$type === 'TemporalEventDef' ? this.temporalClass(node) : CLASS_OF[node.$type];
        const n = node as unknown as { name: string; description?: ast.Description; metadata?: ast.MetadataBlock; satisfies?: ast.SatisfiesDecl };
        this.element(s, cls, g, node, { name: n.name, description: n.description, metadata: n.metadata, satisfies: n.satisfies });
        if (def.container) this.link(s, 'belongsTo', def.container, g);
        const scope: Scope = { ctx, owner: def };

        switch (node.$type) {
            case 'EnumDef': {
                if (node.valueType) this.link(s, 'references', this.resolve(node.valueType, ['ValueDef'], ctx, 'enum of', node), g);
                node.values.forEach((v, i) => {
                    const e = this.mint(`${s}.${segment(v.name)}`, v);
                    this.element(e, 'EnumValue', g, v, { name: v.name, description: v.description });
                    this.link(e, 'belongsTo', s, g);
                    this.add(e, 'position', int(i), g);
                    if (v.value) this.add(e, 'value', scalar(String(v.value.value), literalKind(v.value)), g);
                });
                break;
            }
            case 'ValueDef':
                this.emitFields(def, node.fields, g);
                for (const op of node.operations?.ops ?? []) this.emitOperation(op, def, g);
                this.emitScopedInvariants(node.invariants, s, scope, g);
                break;
            case 'EntityDef':
            case 'AggregateDef':
            case 'ReadOnlyEntityDef':
                this.emitEntity(node, def, scope, g);
                break;
            case 'CommandDef':
                this.emitIdentity(def, node.identity, g);
                this.emitFields(def, node.fields, g);
                break;
            case 'QueryDef':
                // an `observed` query may state neither (no-repository, no-return): nothing to project
                if (node.readsFrom) this.link(s, 'readsFrom', this.resolve(node.readsFrom.repository, REPOSITORY, ctx, 'reads-from', node), g);
                this.emitFields(def, node.fields, g);
                if (node.returnType) this.emitType(s, node.returnType, ctx, g, 'returns', 'returnTypeExpression', node);
                break;
            case 'EventDef':
            case 'ErrorEventDef':
                if (node.about) this.link(s, 'about', this.resolve(node.about.entity, ENTITY, ctx, 'about', node), g);
                if (node.causedBy) this.link(s, 'causedBy', this.resolve(node.causedBy.cause, CAUSE, ctx, 'caused-by', node), g);
                this.emitFields(def, node.fields, g);
                break;
            case 'ExternalEventDef':
                // an observed external event may state no source (no-source): nothing to project
                if (node.source !== undefined) this.add(s, 'sourcedFrom', this.source(node.source), g);
                if (node.about) this.link(s, 'about', this.resolve(node.about.entity, ENTITY, ctx, 'about', node), g);
                this.emitFields(def, node.fields, g);
                break;
            case 'TemporalEventDef':
                this.emitTemporal(node, def, g);
                break;
            case 'DomainServiceDef':
                for (const sv of node.calls?.services ?? []) this.link(s, 'calls', this.resolve(sv, INFRA, ctx, 'calls', node), g);
                for (const op of node.operations.ops) this.emitOperation(op, def, g);
                break;
            case 'ApplicationServiceDef':
                if (node.exposedBy) this.link(s, 'exposedBy', this.resolve(node.exposedBy.interface, INTERFACE, ctx, 'exposed-by', node), g);
                for (const op of node.operations.ops) this.emitOperation(op, def, g);
                break;
            case 'InfrastructureServiceDef':
                if (node.describedBy) this.link(this.resolve(node.describedBy.interface, INTERFACE, ctx, 'described-by', node), 'describes', s, g);
                for (const op of node.operations.ops) this.emitOperation(op, def, g);
                break;
            case 'RepositoryDef':
                if (node.readOnly) this.add(s, 'readOnly', bool(true), g);
                // an observed repository may name no entity (no-entity): nothing to project
                if (node.entity !== undefined) this.link(s, 'derivedFrom', this.resolve(node.entity, ENTITY, ctx, 'repository for', node), g);
                if (node.describedBy) this.link(this.resolve(node.describedBy.interface, INTERFACE, ctx, 'described-by', node), 'describes', s, g);
                for (const op of node.ops) this.emitOperation(op, def, g);
                break;
            case 'InterfaceDef':
                this.emitInterface(node, def, g);
                break;
            case 'ReactionDef':
                for (const e of node.triggeredBy.events) this.link(s, 'triggeredBy', this.resolve(e, EVENT, ctx, 'triggered-by', node), g);
                if (node.guard) this.emitPredicate(s, 'reactionGuard', `${s}.guard`, node.guard.expr, scope, g, node.guard);
                this.link(s, 'effects', this.resolve(node.effects.command, COMMAND, ctx, 'effects', node), g);
                if (node.effects.assignments.length) this.add(s, 'argumentMap', str(this.text(node.effects.assignments, "argument map of a reaction's command (specy:argumentMap)")), g);
                break;
            case 'InvariantDef':
                this.emitStandaloneInvariant(node, def, g);
                break;
            case 'AgreementDef':
                this.emitAgreement(node, def, g);
                break;
        }
    }

    private temporalClass(node: ast.TemporalEventDef): string {
        // an observed temporal event may have no anchor (no-anchor): the general class
        const t = node.anchor?.$type;
        if (t === undefined) return 'TemporalEvent';
        return t === 'RelativeAnchor' ? 'RelativeTemporalEvent' : t === 'AbsoluteAnchor' ? 'AbsoluteTemporalEvent' : 'RecurringTemporalEvent';
    }

    /** `sourced-from` / `from`: a declared context becomes a link, anything else an external system name. */
    private source(value: string): Term {
        const ctx = this.contextNamed(value);
        return ctx ? iri(ctx.iri) : str(value);
    }

    // ----- structure ------------------------------------------------------

    private emitEntity(node: ast.EntityDef | ast.AggregateDef | ast.ReadOnlyEntityDef, def: Def, scope: Scope, g: string): void {
        const s = def.iri;
        const ctx = def.ctx;
        // an `observed` read-only entity may state no source (no-source): nothing to project
        if (node.$type === 'ReadOnlyEntityDef' && node.sourcedFrom) {
            this.add(s, 'sourcedFrom', this.source(node.sourcedFrom.source), g);
            const from = node.sourcedFrom;
            if (from.entity) {
                const sourceCtx = this.contextNamed(from.source);
                if (sourceCtx) this.link(s, 'sourceEntity', this.resolve(from.entity, ENTITY, sourceCtx, 'sourced-from', from), g);
                else this.cov.asText(from, 'source entity of a source this model does not declare (in specy:sourcedFrom)');
            }
            if (from.map.length) this.add(s, 'sourceMap', str(this.text(from.map, 'map of slots to source fields (specy:sourceMap)')), g);
        }
        if (node.$type === 'ReadOnlyEntityDef') {
            if (node.syncedVia) this.link(s, 'syncedVia', SPECY + (node.syncedVia.pattern === 'synchronous-query' ? 'SynchronousQuery' : 'AsynchronousProjection'), g);
            if (node.syncedVia?.onChange) this.add(s, 'refreshOnChange', bool(true), g);
            if (node.syncedVia?.schedule !== undefined) this.add(s, 'refreshSchedule', str(node.syncedVia.schedule), g);
            if (node.projectedBy) this.link(s, 'projectedBy', this.resolve(node.projectedBy.adapter, INFRA, ctx, 'projected-by', node), g);
        }
        this.emitIdentity(def, node.identity, g);
        if (node.$type !== 'ReadOnlyEntityDef' && node.duplicateDetection) {
            this.emitPredicate(s, 'duplicateDetection', `${s}.duplicateDetection`, node.duplicateDetection.expr, scope, g, node.duplicateDetection);
        }
        this.emitFields(def, node.fields, g);
        if (node.$type === 'AggregateDef') {
            // 0..n children: an aggregate without `entities { … }` is the cluster of its root alone
            const block = node.entities;
            for (const e of block?.entities ?? []) this.link(s, 'contains', this.resolve(e, ENTITY, ctx, 'entities', block!), g);
        }
        for (const r of node.references?.refs ?? []) {
            const ref = def.members.fields.get(r.name)!;
            this.element(ref, 'EntityReference', g, r, { name: r.name, description: r.description });
            this.link(s, 'hasReference', ref, g);
            this.link(ref, 'target', this.resolve(r.target, ENTITY, ctx, 'references', r), g);
            this.add(ref, 'cardinality', str(r.cardinality), g);
            const [lo, hi] = r.cardinality.split('..');
            this.add(ref, 'minCardinality', int(lo), g);
            if (/^\d+$/.test(hi)) this.add(ref, 'maxCardinality', int(hi), g);
        }
        for (const op of node.operations?.ops ?? []) this.emitOperation(op as AstNode, def, g);
        if (node.$type !== 'ReadOnlyEntityDef') {
            for (const machine of node.states?.machines ?? []) this.emitMachine(machine, def, g);
        }
        this.emitScopedInvariants(node.invariants, s, scope, g);
    }

    private emitIdentity(def: Def, id: ast.IdentityDecl | undefined, g: string): void {
        // an `observed` entity, aggregate or command may declare none (no-identity)
        if (!id) return;
        const f = def.members.fields.get(id.name)!;
        this.element(f, 'Field', g, id, { name: id.name });
        this.link(def.iri, 'identity', f, g);
        this.emitType(f, id.type, def.ctx, g, 'fieldType', 'typeExpression', id);
    }

    private emitFields(def: Def, block: ast.FieldsBlock | undefined, g: string): void {
        (block?.fields ?? []).forEach((fd, i) => {
            const f = def.members.fields.get(fd.name)!;
            this.element(f, 'Field', g, fd, { name: fd.name, description: fd.description, satisfies: fd.satisfies });
            this.link(def.iri, 'hasField', f, g);
            this.add(f, 'position', int(i), g);
            this.emitType(f, fd.type, def.ctx, g, 'fieldType', 'typeExpression', fd);
            if (fd.optional) this.add(f, 'required', bool(false), g);
            for (const c of fd.constraints) this.emitConstraint(f, c, g);
            if (fd.type.$type === 'PrimitiveType') this.keyReference(f, fd.name, typeToString(fd.type), def, g);
        });
    }

    private emitConstraint(f: string, c: ast.Constraint, g: string): void {
        switch (c.kind) {
            case 'required':
                this.add(f, 'required', bool(true), g);
                break;
            case 'optional':
                this.add(f, 'required', bool(false), g);
                break;
            case 'unique':
            case 'immutable':
            case 'ordered':
            case 'code':
                this.add(f, c.kind, bool(true), g);
                break;
            case 'default':
                if (c.value) this.add(f, 'default', scalar(String(c.value.value), literalKind(c.value)), g);
                break;
            case 'min':
            case 'max':
                this.add(f, c.kind, dec(c.numValue!), g);
                break;
            case 'range':
                this.add(f, 'min', dec(c.low!), g);
                this.add(f, 'max', dec(c.high!), g);
                break;
            case 'minLength':
            case 'maxLength':
                this.add(f, c.kind, int(c.numValue!), g);
                break;
            case 'pattern':
                this.add(f, 'regex', str(c.strValue!), g);
                break;
            case 'scale':
                this.add(f, 'scale', int(c.numValue!), g);
                break;
            default:
                if (c.kind && TEMPORAL_CONSTRAINT[c.kind]) this.link(f, 'temporalConstraint', SPECY + TEMPORAL_CONSTRAINT[c.kind], g);
        }
    }

    /**
     * Reference by key: `managerSlug : string` holds the identity of Manager
     * (`identity slug : string`). Matched on the name ending `<Entity><Identity>`
     * and on the identity's type; the longest entity name wins, the own context first.
     */
    private keyReference(f: string, name: string, type: string, owner: Def, g: string): void {
        let best: Def | undefined;
        for (const defs of this.allDefs.values()) {
            for (const d of defs) {
                if (!ENTITY.includes(d.type) || !d.members.identity || d === owner) continue;
                const id = d.members.identity;
                if (id.type !== type || name === id.name) continue;
                const suffix = d.name + upperFirst(id.name);
                const matches = name === lowerFirst(suffix) || name.endsWith(suffix);
                if (!matches) continue;
                const better =
                    !best ||
                    d.name.length > best.name.length ||
                    (d.name.length === best.name.length && d.ctx === owner.ctx && best.ctx !== owner.ctx);
                if (better) best = d;
            }
        }
        if (best) this.link(f, 'refersTo', best.iri, g);
    }

    /** A field, parameter or return type: the text as written, and links to the types it names. */
    private emitType(s: string, ft: ast.FieldType | undefined, ctx: Ctx, g: string, prop: 'fieldType' | 'returns', exprProp: 'typeExpression' | 'returnTypeExpression', node: AstNode): void {
        if (!ft) return;
        this.add(s, exprProp, str(typeToString(ft)), g);
        const t = ft as unknown as { $type: string; value?: string; kind?: string; elementType?: ast.FieldType; valueType?: ast.FieldType; typeName?: string };
        const named = (x: ast.FieldType | undefined): string | undefined => {
            if (!x) return undefined;
            const y = x as unknown as { $type: string; value?: string; typeName?: string };
            if (y.$type === 'PrimitiveType') return SPECY + PRIMITIVE[y.value!];
            if (y.$type === 'FieldType' && y.typeName) return this.resolve(y.typeName, TYPE, ctx, 'type', node);
            return undefined;
        };
        if (t.$type === 'CollectionType' || t.$type === 'GenericType') {
            if (prop === 'fieldType') {
                if (t.$type === 'CollectionType') this.link(s, 'collectionKind', SPECY + upperFirst(t.kind!) + 'Collection', g);
                else this.link(s, 'genericType', this.resolve(t.typeName!, TYPE, ctx, 'type', node), g);
                const el = named(t.elementType);
                if (el) this.link(s, 'elementType', el, g);
                const val = named(t.valueType);
                if (val) this.link(s, 'valueType', val, g);
            } else {
                const el = named(t.valueType ?? t.elementType);
                if (el) this.link(s, prop, el, g);
            }
            return;
        }
        const one = named(ft);
        if (one) this.link(s, prop, one, g);
    }

    // ----- behaviour --------------------------------------------------------

    private emitOperation(op: AstNode, owner: Def, g: string): void {
        const s = this.opIri.get(op)!;
        const o = op as unknown as {
            $type: string; label?: string; command?: string; name?: string; params?: ast.ParamList; returnType?: ast.FieldType;
            description?: ast.Description; metadata?: ast.MetadataBlock; satisfies?: ast.SatisfiesDecl; body?: ast.OperationBody;
            conditions?: ast.ConditionClause[]; safe?: boolean; clauses?: AstNode[];
        };
        const ctx = owner.ctx;
        this.element(s, 'Operation', g, op, { name: o.name, description: o.description, metadata: o.metadata, satisfies: o.satisfies ?? o.body?.satisfies });
        this.link(s, owner.type === 'InterfaceDef' ? 'declaredBy' : 'ownedBy', owner.iri, g);
        const scope: Scope = { ctx, owner, params: new Map() };
        if (o.$type === 'CommandTriggeredOp') {
            this.add(s, 'label', str(o.label!), g);
            const command = this.resolve(o.command!, COMMAND, ctx, 'operation on', op);
            this.link(s, 'handles', command, g);
            scope.command = command;
        }
        (o.params?.params ?? []).forEach((p, i) => {
            const prm = this.mint(`${s}.param.${segment(p.name)}`, p);
            this.element(prm, 'Parameter', g, p, { name: p.name });
            this.link(s, 'hasParameter', prm, g);
            this.add(prm, 'position', int(i), g);
            this.emitType(prm, p.type, ctx, g, 'fieldType', 'typeExpression', p);
            if (p.optional) this.add(prm, 'required', bool(false), g);
            scope.params!.set(p.name, prm);
        });
        if (o.returnType) this.emitType(s, o.returnType, ctx, g, 'returns', 'returnTypeExpression', op);
        if (o.$type === 'SafeOpDef' && o.safe) this.link(s, 'safety', SPECY + 'Safe', g);
        const body = o.body;
        if (body) {
            if (body.safety) this.link(s, 'safety', SPECY + upperFirst(body.safety), g);
            if (body.idempotent) this.add(s, 'idempotent', bool(true), g);
        }
        const clauses = (body?.clauses ?? o.clauses ?? o.conditions ?? []) as AstNode[];
        if (clauses.length && o.$type !== 'OperationSignature') this.add(s, 'body', str(this.bodyText(clauses)), g);
        this.walkClauses(clauses, s, scope, g);
    }

    /** The clauses as written. Recorded as a text range (for comments) but not as covered: the walk covers them. */
    private bodyText(clauses: AstNode[]): string {
        const start = clauses[0].$cstNode!.offset;
        const end = clauses[clauses.length - 1].$cstNode!.end;
        this.file.texts.push([start, end]);
        return dedent(this.file.input.text.slice(start, end));
    }

    private walkClauses(clauses: AstNode[], op: string, scope: Scope, g: string): void {
        const ctx = scope.ctx;
        for (const c of clauses) {
            switch (c.$type) {
                case 'PreconditionClause':
                case 'PostconditionClause':
                    this.emitCondition(c as ast.PreconditionClause | ast.PostconditionClause, op, scope, g);
                    break;
                case 'EmitsClause': {
                    const e = c as ast.EmitsClause;
                    const event = this.resolve(e.event, EVENT, ctx, 'emits', c);
                    this.link(op, 'emits', event, g);
                    for (const a of e.assignments) this.cov.asText(a, 'assignment of an emitted event (in specy:body)');
                    this.emitEffectGuard(op, e.when, event, scope, g);
                    break;
                }
                case 'CreatesClause':
                case 'SetsClause': {
                    const e = c as ast.CreatesClause;
                    const type = this.resolve(e.type, TYPE, ctx, c.$type === 'CreatesClause' ? 'creates' : 'sets', c);
                    this.link(op, c.$type === 'CreatesClause' ? 'creates' : 'sets', type, g);
                    for (const a of e.assignments) this.cov.asText(a, 'assignment of a created or set state (in specy:body)');
                    this.emitEffectGuard(op, e.when, type, scope, g);
                    break;
                }
                case 'ResolvesClause': {
                    const e = c as ast.ResolvesClause;
                    this.link(op, 'resolves', this.resolve(e.type, TYPE, ctx, 'resolves', c), g);
                    this.cov.asText(e.source, 'lookup path of a `resolves` (in specy:body)');
                    break;
                }
                case 'ServiceCallClause': {
                    const e = c as ast.ServiceCallClause;
                    const segs = pathSegments(e.path);
                    let invoked: string | undefined;
                    if (segs.length >= 2) {
                        const target = this.find(segs[0], [...OWNER, 'InterfaceDef'], ctx);
                        invoked = target?.members.ops.find(x => x.keys.includes(segs[1]))?.iri;
                        if (invoked) this.link(op, 'invokes', invoked, g);
                    }
                    this.emitEffectGuard(op, e.when, invoked, scope, g);
                    this.cov.asText(c, 'service call: path, arguments and description (in specy:body; the resolved operation is specy:invokes)');
                    break;
                }
                case 'ForeachClause':
                case 'SafeForeachClause': {
                    const e = c as ast.ForeachClause;
                    this.cov.asText(e.collection, 'collection of a `foreach` (in specy:body)');
                    const binders = new Set(scope.binders);
                    binders.add(e.variable);
                    this.walkClauses(e.body as AstNode[], op, { ...scope, binders }, g);
                    break;
                }
                case 'ReturnsClause':
                    this.cov.asText((c as ast.ReturnsClause).value, 'returned value (in specy:body)');
                    break;
            }
        }
    }

    private emitCondition(c: ast.PreconditionClause | ast.PostconditionClause, parent: string, scope: Scope, g: string): void {
        const pre = c.$type === 'PreconditionClause';
        const s = this.mint(this.member(parent, pre ? 'pre' : 'post', segment(c.name), metaValue(c.metadata, 'iri')), c);
        this.element(s, pre ? 'Precondition' : 'Postcondition', g, c, { name: c.name, description: c.description, metadata: c.metadata, satisfies: c.satisfies });
        this.link(parent, pre ? 'hasPrecondition' : 'hasPostcondition', s, g);
        this.add(s, 'expression', str(this.text(c.exprs, 'predicate expression (specy:expression)')), g);
        this.reads(s, c.exprs, scope, g);
        if (pre) this.add(s, 'violationReason', str((c as ast.PreconditionClause).reason), g);
        const raising = pre ? (c as ast.PreconditionClause).raising : undefined;
        if (raising !== undefined) this.link(s, 'raises', this.resolve(raising, EVENT, scope.ctx, 'raising', c), g);
    }

    /**
     * The guard of an effect clause (`… when { predicate }`): a Predicate of the
     * operation, or of the transition, that holds the clause, numbered in source
     * order, and linked to what the clause emits, creates, sets or invokes when
     * that resolved. The clause itself stays in specy:body.
     */
    private emitEffectGuard(owner: string, when: ast.Expression | undefined, effect: string | undefined, scope: Scope, g: string): void {
        if (!when) return;
        const n = (this.effectGuards.get(owner) ?? 0) + 1;
        this.effectGuards.set(owner, n);
        const p = this.emitPredicate(owner, 'effectGuard', `${owner}.when.${n}`, when, scope, g, when);
        if (effect) this.link(p, 'guards', effect, g);
    }

    /** A guard, duplicate detection, step condition: a Predicate node. */
    private emitPredicate(owner: string, prop: string, s: string, expr: ast.Expression, scope: Scope, g: string, node: AstNode): string {
        const p = this.mint(s, node);
        this.type(p, 'Predicate', g);
        this.link(owner, prop, p, g);
        this.add(p, 'expression', str(this.text(expr, 'predicate expression (specy:expression)')), g);
        this.reads(p, [expr], scope, g);
        const cst = node.$cstNode;
        if (cst) this.file.elements.push({ iri: p, g, start: cst.offset, end: cst.end });
        return p;
    }

    /** Best-effort `specy:reads`: the types and fields an expression's paths name. */
    private reads(s: string, exprs: AstNode[], scope: Scope, g: string): void {
        // A binder (`every s in Session`, `exists m in Manager where …`) takes the type of the
        // collection it ranges over, so `s.programSlug` reads Session.programSlug; the
        // collection path itself is always resolved, even when the binder shadows its name.
        const binders = new Set(scope.binders);
        const binderType = new Map<string, Def>();
        const collections = new Set<AstNode>();
        const nodes: AstNode[] = [];
        const walk = (n: unknown): void => {
            if (typeof n !== 'object' || n === null) return;
            if (Array.isArray(n)) return n.forEach(walk);
            const node = n as AstNode & Record<string, unknown>;
            if (typeof node.$type !== 'string') return;
            if ((node.$type === 'EveryExpr' || node.$type === 'QuantifierExpr') && typeof node.variable === 'string') {
                binders.add(node.variable);
                const collection = node.collection as ast.DotPath | undefined;
                if (collection) {
                    collections.add(collection);
                    const segs = pathSegments(collection);
                    const head = segs.length === 1 && /^[A-Z]/.test(segs[0]) ? this.find(segs[0], undefined, scope.ctx) : undefined;
                    if (head) binderType.set(node.variable, head);
                }
            }
            nodes.push(node);
            for (const [k, v] of Object.entries(node)) if (!k.startsWith('$')) walk(v);
        };
        exprs.forEach(walk);
        const seen = new Set<string>();
        const read = (target: string) => {
            if (seen.has(target) || target === s) return;
            seen.add(target);
            this.link(s, 'reads', target, g);
        };
        for (const n of nodes) {
            if (n.$type !== 'DotPath') continue;
            const segs = pathSegments(n as unknown as ast.DotPath);
            if (!segs.length) continue;
            const [head, next] = segs;
            if (head === 'command' && scope.command) {
                read(scope.command);
                const cmd = this.defByIri(scope.command);
                const f = next ? cmd?.members.fields.get(next) : undefined;
                if (f) read(f);
                continue;
            }
            const bound = collections.has(n) ? undefined : binderType.get(head);
            if (bound) {
                read(bound.iri);
                const f = next ? bound.members.fields.get(next) : undefined;
                if (f) read(f);
                continue;
            }
            if (binders.has(head) && !collections.has(n)) continue;
            if (/^[A-Z]/.test(head)) {
                const def = this.find(head, undefined, scope.ctx);
                if (!def) continue;
                read(def.iri);
                const f = next ? def.members.fields.get(next) : undefined;
                if (f) read(f);
                continue;
            }
            const own = scope.owner?.members.fields.get(head) ?? scope.params?.get(head);
            if (own) read(own);
        }
    }

    private defByIri(value: string): Def | undefined {
        for (const defs of this.allDefs.values()) for (const d of defs) if (d.iri === value) return d;
        return undefined;
    }

    private emitScopedInvariants(block: ast.InvariantsBlock | undefined, scopeIri: string, scope: Scope, g: string): void {
        for (const inv of block?.invariants ?? []) {
            const s = this.mint(this.member(scopeIri, 'inv', inv.name, metaValue(inv.metadata, 'iri')), inv);
            this.element(s, 'Invariant', g, inv, { name: inv.name, description: inv.description, metadata: inv.metadata, satisfies: inv.satisfies });
            this.link(s, 'scopedTo', scopeIri, g);
            const params = new Map<string, string>();
            (inv.params?.params ?? []).forEach((p, i) => {
                const prm = this.mint(`${s}.param.${segment(p.name)}`, p);
                this.element(prm, 'Parameter', g, p, { name: p.name });
                this.link(s, 'hasParameter', prm, g);
                this.add(prm, 'position', int(i), g);
                this.emitType(prm, p.type, scope.ctx, g, 'fieldType', 'typeExpression', p);
                if (p.optional) this.add(prm, 'required', bool(false), g);
                params.set(p.name, prm);
            });
            this.add(s, 'expression', str(this.text(inv.expr, 'predicate expression (specy:expression)')), g);
            this.reads(s, [inv.expr], { ...scope, params }, g);
            this.emitEnforcement(s, inv.enforcement, scope.ctx, g, inv);
        }
    }

    private emitEnforcement(s: string, e: ast.EnforcementStrategy, ctx: Ctx, g: string, node: AstNode): void {
        if (e.kind) this.link(s, 'enforcement', SPECY + upperFirst(e.kind), g);
        if (e.kind === 'compensation' && e.type) this.link(s, 'compensationCommand', this.resolve(e.type, COMMAND, ctx, 'compensation', node), g);
    }

    private emitMachine(machine: ast.StateMachineDef, owner: Def, g: string): void {
        const { iri: m, states } = owner.members.machines.get(machine.name)!;
        this.element(m, 'StateMachine', g, machine, { name: machine.name, description: machine.description, metadata: machine.metadata, satisfies: machine.satisfies });
        this.link(m, 'belongsTo', owner.iri, g);
        const scope: Scope = { ctx: owner.ctx, owner };
        const stateIri = (name: string, node: AstNode): string => {
            const hit = states.get(name);
            if (!hit) this.diag('warning', node, `State \`${name}\` is not declared in machine \`${machine.name}\`.`);
            return hit ?? `${m}.${segment(name)}`;
        };
        for (const member of machine.members) {
            if (member.$type === 'StateDef') {
                const s = states.get(member.name)!;
                this.element(s, member.kind === 'final' ? ['State', 'FinalState'] : 'State', g, member, { name: member.name, description: member.description, metadata: member.metadata, satisfies: member.satisfies });
                this.link(s, 'belongsTo', m, g);
                this.emitScopedInvariants(member.invariants, s, scope, g);
            }
        }
        for (const member of machine.members) {
            if (member.$type !== 'TransitionDef') continue;
            const t = member;
            const op = this.resolveOp(owner, t.trigger, owner.ctx, 'Transition trigger', t);
            const opKey = op.slice(op.lastIndexOf('.op.') + 4);
            const from = t.source === '[*]' ? 'start' : segment(t.source);
            const s = this.mint(this.member(m, 't', `${from}-${segment(t.target)}-${opKey}`, metaValue(t.metadata, 'iri')), t);
            this.element(s, 'Transition', g, t, { description: t.description, metadata: t.metadata, satisfies: t.satisfies });
            this.link(s, 'belongsTo', m, g);
            if (t.source !== '[*]') this.link(s, 'from', stateIri(t.source, t), g);
            this.link(s, 'to', stateIri(t.target, t), g);
            this.link(s, 'triggeredBy', op, g);
            for (const c of t.conditions) this.emitCondition(c, s, scope, g);
            for (const e of t.emits) {
                const event = this.resolve(e.event, EVENT, owner.ctx, 'emits', e);
                this.link(s, 'emits', event, g);
                this.emitEffectGuard(s, e.when, event, scope, g);
            }
            if (t.emits.length) this.add(s, 'body', str(this.text(t.emits, 'the events a transition raises, with their payloads (specy:body)')), g);
        }
    }

    private emitTemporal(node: ast.TemporalEventDef, def: Def, g: string): void {
        const s = def.iri;
        const ctx = def.ctx;
        let about: Def | undefined;
        if (node.about) {
            const target = this.resolve(node.about.entity, ENTITY, ctx, 'about', node);
            this.link(s, 'about', target, g);
            about = this.defByIri(target);
        }
        const a = node.anchor;
        if (a === undefined) {
            // an observed temporal event with no anchor (no-anchor): nothing to project
        } else if (a.$type === 'RelativeAnchor') {
            this.link(s, 'references', this.resolve(a.event, EVENT, ctx, 'reference', node), g);
            this.add(s, 'offsetBy', str(this.text(a.offset, 'duration expression of a relative temporal event (specy:offsetBy)')), g);
        } else if (a.$type === 'AbsoluteAnchor') {
            const segs = pathSegments(a.instant);
            this.add(s, 'instant', str(segs.join('.')), g);
            const holder = segs.length > 1 && /^[A-Z]/.test(segs[0]) ? this.find(segs[0], ENTITY, ctx) : about;
            const fieldName = segs.length > 1 ? segs[segs.length - 1] : segs[0];
            const field = holder?.members.fields.get(fieldName);
            if (field) this.link(s, 'references', field, g);
            else this.diag('warning', node, `Temporal event \`${node.name}\`: instant \`${segs.join('.')}\` names no declared field.`);
        } else {
            this.add(s, 'schedule', str(a.schedule), g);
        }
        if (node.guard) this.emitPredicate(s, 'firingGuard', `${s}.guard`, node.guard.expr, { ctx, owner: about }, g, node.guard);
        this.emitFields(def, node.fields, g);
    }

    private emitInterface(node: ast.InterfaceDef, def: Def, g: string): void {
        const s = def.iri;
        const ctx = def.ctx;
        this.link(s, 'role', SPECY + node.role.toUpperCase(), g);
        for (const member of node.members) {
            if (member.$type === 'ExposesClause') {
                const segs = pathSegments(member.path);
                const owner = this.find(segs[0], OWNER, ctx);
                if (!owner) {
                    this.diag('warning', member, `\`exposes ${segs.join('.')}\`: \`${segs[0]}\` resolves to no definition.`);
                    this.link(s, segs.length > 1 ? 'exposes' : 'exposesFrom', `${ctx.ns}${segs.map(segment).join('.op.')}`, g);
                } else if (segs.length === 1) {
                    this.link(s, 'exposesFrom', owner.iri, g);
                } else {
                    this.link(s, 'exposes', this.resolveOp(owner, segs[segs.length - 1], ctx, '`exposes`', member), g);
                }
            } else if (member.$type === 'DescribesClause') {
                this.link(s, 'describes', this.resolve(member.provider, INFRA, ctx, 'describes', member), g);
            } else {
                this.emitOperation(member, def, g);
                this.link(s, 'exposes', this.opIri.get(member)!, g);
            }
        }
    }

    private emitStandaloneInvariant(node: ast.InvariantDef, def: Def, g: string): void {
        const s = def.iri;
        const ctx = def.ctx;
        const segs = pathSegments(node.scope);
        const target = this.find(segs[0], TYPE, ctx);
        let scopeIri = target?.iri;
        if (target && segs.length > 1) {
            for (const machine of target.members.machines.values()) scopeIri = machine.states.get(segs[1]) ?? scopeIri;
        }
        if (!scopeIri) {
            this.diag('warning', node, `Invariant \`${node.name}\`: scope \`${segs.join('.')}\` resolves to no definition.`);
            scopeIri = `${ctx.ns}${segment(segs[0])}`;
        }
        this.link(s, 'scopedTo', scopeIri, g);
        if (segs.length > 1) this.add(s, 'scopePath', str(segs.join('.')), g);
        this.add(s, 'expression', str(this.text(node.must.expr, 'predicate expression (specy:expression)')), g);
        this.reads(s, [node.must.expr], { ctx, owner: target }, g);
        this.emitEnforcement(s, node.enforcement, ctx, g, node);
    }

    private emitAgreement(node: ast.AgreementDef, def: Def, g: string): void {
        const s = def.iri;
        const ctx = def.ctx;
        for (const p of node.participants.participants) this.link(s, 'involves', this.resolve(p, ENTITY, ctx, 'participants', node.participants), g);
        this.add(s, 'expression', str(this.text(node.predicate.expr, 'predicate expression (specy:expression)')), g);
        this.reads(s, [node.predicate.expr], { ctx }, g);
        const r = node.reconciliation;
        const rDef = this.defByNode.get(r)!;
        const rs = rDef.iri;
        this.element(rs, 'Reconciliation', g, r, { name: r.name, description: r.description, metadata: r.metadata, satisfies: r.satisfies });
        this.link(s, 'maintainedBy', rs, g);
        for (const e of r.trigger.events) this.link(rs, 'listensTo', this.resolve(e, EVENT, ctx, 'reconciliation trigger', r), g);
        if (r.trigger.schedule !== undefined) this.add(rs, 'schedule', str(r.trigger.schedule), g);
        this.link(rs, 'detection', SPECY + (r.detection === 'query' ? 'QueryDetection' : 'EventSourcedDetection'), g);
        for (const c of r.compensation.commands) this.link(rs, 'issues', this.resolve(c, COMMAND, ctx, 'compensation', r), g);
        if (r.coordination) this.link(rs, 'coordination', SPECY + upperFirst(r.coordination), g);
        const chain = r.escalation;
        if (chain) {
            const cs = this.mint(`${rs}.escalation`, chain);
            this.element(cs, 'EscalationChain', g, chain, { description: chain.description, metadata: chain.metadata, satisfies: chain.satisfies });
            this.link(cs, 'belongsTo', rs, g);
            chain.steps.forEach((step, i) => {
                const st = this.mint(this.member(cs, '', step.name, metaValue(step.metadata, 'iri')), step);
                this.element(st, 'EscalationStep', g, step, { name: step.name, description: step.description, metadata: step.metadata, satisfies: step.satisfies });
                this.link(st, 'belongsTo', cs, g);
                this.add(st, 'position', int(i), g);
                this.emitPredicate(st, 'when', `${st}.when`, step.when, { ctx }, g, step);
                const act = `${st}.action`;
                const a = step.action;
                const cls = { retry: 'RetryAction', compensate: 'AlternativeCompensationAction', alert: 'AlertAction', suspend: 'SuspendAction', manual: 'ManualInterventionAction' }[a.kind!];
                this.type(act, cls, g);
                this.link(st, 'action', act, g);
                if (a.count !== undefined) this.add(act, 'maxAttempts', int(a.count), g);
                for (const c of a.commands) this.link(act, 'issues', this.resolve(c, COMMAND, ctx, 'compensate', step), g);
                if (a.message !== undefined) this.add(act, 'message', str(a.message), g);
            });
        }
    }

    // ----- comments ---------------------------------------------------------

    /**
     * Every `//` or `#` comment outside a text literal goes to an element:
     * the one starting right after it (a comment on its own line), else the
     * innermost one containing it. `NOTE:`, `UNCLEAR:` and `source:` become
     * specy:note / specy:unclear / specy:sourceReference, the rest specy:comment;
     * the following comment lines of a block continue the same entry.
     */
    private attachComments(f: FileState): void {
        const root = f.input.ast.$cstNode;
        if (!root) return;
        const text = f.input.text;
        const leaves = [...CstUtils.streamCst(root)].filter(isLeafCstNode);
        const visible = leaves.filter(l => !l.hidden);
        const entries: Array<{ iri: string; g: string; prop: string; text: string; line: number }> = [];
        const inText = (o: number) => f.texts.some(([a, b]) => o >= a && o < b);
        for (const leaf of leaves) {
            if (!leaf.hidden || !/COMMENT/.test(leaf.tokenType.name)) continue;
            if (inText(leaf.offset)) continue;
            const line = leaf.range.start.line;
            const lineStart = text.lastIndexOf('\n', leaf.offset - 1) + 1;
            const ownLine = text.slice(lineStart, leaf.offset).trim() === '';
            let target: ElementSpan | undefined;
            if (ownLine) {
                const next = visible.find(l => l.offset >= leaf.end);
                if (next) {
                    const starting = f.elements.filter(e => e.start === next.offset);
                    target = starting.sort((a, b) => b.end - b.start - (a.end - a.start))[0];
                }
            }
            if (!target) {
                const containing = f.elements.filter(e => e.start <= leaf.offset && leaf.offset < e.end);
                target = containing.sort((a, b) => a.end - a.start - (b.end - b.start))[0];
            }
            if (!target) target = f.elements[0];
            if (!target) continue;
            const body = leaf.text.replace(/^(\/\/|#)\s?/, '').trim();
            const prev = entries[entries.length - 1];
            // A ruler (`// =====`, `// ---- Section ----` keeps its words) carries nothing.
            if (/^[=\-*#~_\s]*$/.test(body)) {
                if (prev && prev.iri === target.iri && prev.line === line - 1) prev.line = line;
                continue;
            }
            const marker = /^(NOTE|UNCLEAR|source)\s*:\s*(.*)$/s.exec(body);
            if (!marker && ownLine && prev && prev.iri === target.iri && prev.line === line - 1) {
                prev.text = `${prev.text} ${body}`.trim();
                prev.line = line;
                continue;
            }
            const prop = marker ? { NOTE: 'note', UNCLEAR: 'unclear', source: 'sourceReference' }[marker[1]]! : 'comment';
            entries.push({ iri: target.iri, g: target.g, prop, text: marker ? marker[2].trim() : body, line });
        }
        for (const e of entries) if (e.text !== '') this.add(e.iri, e.prop, str(e.text), e.g);
    }
}
