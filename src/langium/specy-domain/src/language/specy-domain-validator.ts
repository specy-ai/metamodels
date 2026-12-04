import { AstUtils, UriUtils, type AstNode, type LangiumDocuments, type ValidationAcceptor, type ValidationChecks } from 'langium';
import type {
    SpecyDomainAstType,
    AggregateDef,
    AgreementDef,
    Constraint,
    EnumDef,
    EscalationChainDef,
    EventDef,
    InterfaceDef,
    OrganizationDef,
    PreconditionClause,
    ReactionDef,
    ReadOnlyEntityDef,
    ValueDef,
} from '../generated/ast.js';
import * as ast from '../generated/ast.js';
import { derivedCollectionNames, pluralsOf } from './owned-collections.js';
import { FINDING_CODES, levelAt, levelOf } from './conformance.js';
import type { SpecyDomainServices } from './specy-domain-module.js';

/**
 * Semantic rules of the domain metamodel that a context-free grammar cannot express.
 *
 * Everything the grammar CAN enforce is enforced there and is deliberately absent
 * here: an enum has values, a read-only entity performs no mutation, an event
 * never reaches a command except through a reaction.
 *
 * What depends on the context's conformance level is here too (rules 21 to 27):
 * an identity, a read-only entity's source, a query's repository and return, a
 * compensation's command and `opaque` are refused under `strict`, and reported
 * as findings (`info`, the finding's code) under `observed`.
 *
 * See the "Semantic rules" block at the foot of src/grammars/domain.ebnf.
 */
export function registerValidationChecks(services: SpecyDomainServices): void {
    const registry = services.validation.ValidationRegistry;
    const validator = services.validation.SpecyDomainValidator;
    const checks: ValidationChecks<SpecyDomainAstType> = {
        AggregateDef: [validator.checkAggregateIsNotItsOwnChild, validator.checkIdentityStated],
        AgreementDef: validator.checkAgreementParticipantsDiffer,
        CommandDef: validator.checkIdentityStated,
        EntityDef: validator.checkIdentityStated,
        EnumDef: [validator.checkValueTypedEnumHasCodeField, validator.checkEnumHasValues],
        ExternalEventDef: validator.checkExternalEventSource,
        RepositoryDef: validator.checkRepositoryEntity,
        TemporalEventDef: validator.checkTemporalEventAnchor,
        EnforcementStrategy: validator.checkCompensationNamesItsCommand,
        EscalationChainDef: validator.checkEscalationChainTerminates,
        EventDef: validator.checkEventAboutEntityCarriesItsIdentifier,
        InterfaceDef: validator.checkInterfaceRoleConsistency,
        OpaqueExpr: validator.checkOpaque,
        OpaqueType: validator.checkOpaque,
        OrganizationDef: validator.checkContextsModelDeclaredSubdomains,
        QueryDef: validator.checkQueryReadsAndReturns,
        ReadOnlyEntityDef: [
            validator.checkProjectedByRequiresProjection,
            validator.checkRefreshRequiresProjection,
            validator.checkSourceEntityAndMap,
            validator.checkSourceStated,
            validator.checkIdentityStated,
        ],
        PreconditionClause: validator.checkRaisingNamesAnErrorEvent,
        ReactionDef: validator.checkReactionArguments,
        Constraint: validator.checkScaleOnDecimal,
        DomainFile: [validator.checkTypeNamesDeclared, validator.checkNamesResolve, validator.checkFindingComments],
    };
    registry.register(checks, validator);
}

export class SpecyDomainValidator {
    private readonly documents?: LangiumDocuments;

    constructor(services?: { shared: { workspace: { LangiumDocuments: LangiumDocuments } } }) {
        this.documents = services?.shared.workspace.LangiumDocuments;
    }

    /**
     * The roots of the model a file belongs to: itself, and the other domain files
     * built beside it (the files of one organization, parsed together).
     */
    private modelRoots(file: ast.DomainFile): AstNode[] {
        const doc = AstUtils.getDocument(file);
        const dir = UriUtils.dirname(doc.uri).toString();
        const others = (this.documents?.all.toArray() ?? []).filter(d => d !== doc && UriUtils.dirname(d.uri).toString() === dir && ast.isDomainFile(d.parseResult?.value)).map(d => d.parseResult.value);
        return [file, ...others];
    }

    /**
     * Advisory: a field, identity or parameter typed by a name no file of the model
     * declares. The type has no members a rule can read, and no generator can draw it.
     */
    checkTypeNamesDeclared(file: ast.DomainFile, accept: ValidationAcceptor): void {
        const declared = new Set<string>();
        for (const root of this.modelRoots(file)) {
            for (const n of AstUtils.streamAllContents(root)) if (ast.isDefinition(n) && typeof (n as { name?: unknown }).name === 'string') declared.add((n as { name: string }).name);
        }
        // once per name, at its first use
        const uses = new Map<string, AstNode[]>();
        for (const n of AstUtils.streamAllContents(file)) {
            if (n.$type !== 'FieldType' || typeof (n as ast.FieldType).typeName !== 'string') continue;
            const name = (n as ast.FieldType).typeName;
            if (!declared.has(name)) uses.set(name, [...(uses.get(name) ?? []), n]);
        }
        for (const [name, nodes] of uses) {
            const more = nodes.length > 1 ? ` (used ${nodes.length} times in this file)` : '';
            accept('warning', `${name} is declared by no file of the model${more}: declare it (a value type, an enum, an entity), or type the field with a primitive type.`, { node: nodes[0], property: 'typeName', code: 'undeclared-type' });
        }
    }

    /**
     * Advisory: a one-segment name in an expression that names nothing the model
     * declares: no field, reference, identity, parameter, variable, enum member,
     * state, command binding or definition of that name. A bare name is never a
     * text, so the rule that reads it cannot be read.
     */
    checkNamesResolve(file: ast.DomainFile, accept: ValidationAcceptor): void {
        const known = new Set<string>(['event', 'state_before', 'state_after']);
        // per aggregate, its child collections no reference names, by their derived names (books for Book)
        const derivedOf = new Map<string, Map<string, string>>();
        for (const root of this.modelRoots(file)) {
            for (const n of AstUtils.streamAllContents(root)) {
                if (ast.isAggregateDef(n)) {
                    const named = new Set((n.references?.refs ?? []).map(r => r.target));
                    const spellings = new Map<string, string>();
                    for (const child of n.entities?.entities ?? []) {
                        if (named.has(child)) continue;
                        for (const spelling of derivedCollectionNames(child)) if (!spellings.has(spelling)) spellings.set(spelling, child);
                    }
                    if (spellings.size) derivedOf.set(n.name, spellings);
                }
                // what a rule can read: not the name of an organization, a context, a module or a subdomain
                const named = (n as { name?: unknown }).name;
                if (typeof named === 'string' && !ast.isOrganizationDef(n) && !ast.isContextDef(n) && !ast.isModuleDef(n) && !ast.isSubdomainDecl(n)) known.add(named);
                const variable = (n as { variable?: unknown }).variable;
                if (typeof variable === 'string') known.add(variable);
                // a command's fields are read through its binding: `placeOrder.customerId`
                if (ast.isCommandDef(n)) known.add(n.name.charAt(0).toLowerCase() + n.name.slice(1));
            }
        }
        for (const n of AstUtils.streamAllContents(file)) {
            const read = readPath(n);
            if (!read) continue;
            const segments = read.path.segments;
            if (segments.length !== 1 || segments[0].index) continue;
            const name = segments[0].value;
            if (known.has(name)) continue;
            const at = { node: n, ...(read.property ? { property: read.property } : {}) } as { node: AstNode; property?: string };
            // a derived name is read in the rules and bodies of the aggregate whose child it names
            const owner = aggregateOf(n, derivedOf);
            const child = owner ? derivedOf.get(owner)?.get(name) : undefined;
            if (owner && child) {
                const ref = child.charAt(0).toLowerCase() + child.slice(1);
                accept('warning', `${name} is ${owner}'s unnamed ${child} collection, read by a derived name: a reference to the child names it (references { ${ref}s : ${child} 0..n }).`, { ...at, code: 'derived-collection-name' } as never);
                continue;
            }
            // in an agreement, a participant's population by another spelling (orders, AllOrders)
            const participant = participantSpelled(n, name);
            if (participant) {
                accept('warning', `${name} names the population of ${participant} by another spelling: an agreement names a population by its participant's name, ${participant}.`, { ...at, code: 'population-spelling' } as never);
                continue;
            }
            accept('warning', `${name} names nothing in this model: no field, reference, parameter, variable, enum member or definition of that name. Write it in quotes if it is a text.`, { ...at, code: 'unresolved-name' } as never);
        }
    }

    /**
     * A bounded context is a model of 1..n subdomains, named with `models`. Each
     * name must be a subdomain its organization declares. Once an organization
     * declares any subdomain, a context that states none is reported; an
     * organization that declares none is left alone, so models written before
     * subdomains existed stay valid.
     *
     * The check sees one file. An organization split across several files declares
     * each subdomain in the file whose context models it.
     */
    checkContextsModelDeclaredSubdomains(org: OrganizationDef, accept: ValidationAcceptor): void {
        const declared = new Set(org.subdomains.map(s => s.name));
        for (const ctx of org.contexts) {
            for (const [index, name] of (ctx.models?.subdomains ?? []).entries()) {
                if (!declared.has(name)) {
                    accept(
                        'error',
                        `Context "${ctx.name}" models "${name}", which organization "${org.name}" does not declare. ` +
                            `Declare it with \`subdomain ${name} core | supporting | generic\`.`,
                        { node: ctx.models!, property: 'subdomains', index },
                    );
                }
            }
            if (declared.size > 0 && !ctx.models) {
                accept(
                    'warning',
                    `Organization "${org.name}" declares subdomains, so context "${ctx.name}" should state the ` +
                        'subdomains it is a model of, with `models <Subdomain>, ...`.',
                    { node: ctx, property: 'name' },
                );
            }
        }
    }

    /**
     * An escalation chain MUST terminate: `retry` and `compensate` can themselves
     * fail forever, so the last step's action must be alert / suspend / manual.
     *
     * The tree-sitter (GLR) grammar encodes this structurally as
     * `{ nonTerminalStep } terminalStep`. Langium is LL, and the two step shapes are
     * identical until the `action` keyword — arbitrarily far ahead — so the rule is
     * enforced here instead.
     */
    checkEscalationChainTerminates(chain: EscalationChainDef, accept: ValidationAcceptor): void {
        const last = chain.steps.at(-1);
        if (!last?.action) return;
        const kind = last.action.kind;
        if (kind === 'retry' || kind === 'compensate') {
            accept(
                'error',
                `An escalation chain must terminate, but its last step "${last.name}" is a "${kind}", which can ` +
                    'itself fail. End the chain with alert, suspend, or manual.',
                { node: last, property: 'name' },
            );
        }
    }

    /**
     * An `spi` interface describes exactly one provider — the infrastructure service
     * or repository that fulfils its contract. An `api` interface describes none: it
     * only selects operations that already exist on artefacts of its module.
     */
    checkInterfaceRoleConsistency(iface: InterfaceDef, accept: ValidationAcceptor): void {
        const describes = iface.members.filter(m => m.$type === 'DescribesClause');
        const exposes = iface.members.filter(m => m.$type === 'ExposesClause');

        if (iface.role === 'spi') {
            if (describes.length === 0 && levelOf(iface) === 'observed') {
                accept('info', `no-provider: spi interface ${iface.name} names no provider (describes <Provider>).`, { node: iface, property: 'name', code: 'no-provider' });
            } else if (describes.length === 0) {
                accept(
                    'warning',
                    'An SPI is a driven port: it should name the infrastructure service or repository that fulfils ' +
                        'its contract, with `describes <Provider>`.',
                    { node: iface, property: 'name' },
                );
            }
            if (exposes.length > 0) {
                accept(
                    'error',
                    '`exposes` selects operations that already exist, which belongs to an API (a driving port). ' +
                        'An SPI defines its contract instead — declare the operation signatures directly.',
                    { node: iface, property: 'name' },
                );
            }
        } else if (iface.role === 'api' && describes.length > 0) {
            accept(
                'error',
                '`describes` names the provider of a driven port, which belongs to an SPI. An API publishes ' +
                    'operations its module already owns — use `exposes`.',
                { node: iface, property: 'name' },
            );
        }
    }

    // ----- what strict requires and observed reports (rules 22, 23) -----

    /**
     * A clause a strict model states and an extraction may not establish: absent,
     * an error under `strict`, the finding `code` under `observed`.
     */
    private required(node: AstNode, present: boolean, code: string, what: string, strictWay: string, accept: ValidationAcceptor, property = 'name'): void {
        if (present) return;
        if (levelOf(node) === 'observed') accept('info', `${code}: ${what}.`, { node, property, code } as never);
        else accept('error', `${what}: a strict model ${strictWay}. In an observed context its absence is the finding ${code}.`, { node, property, code } as never);
    }

    /** An entity, an aggregate, a read-only entity and a command declare their identity. */
    checkIdentityStated(def: ast.EntityDef | ast.AggregateDef | ast.ReadOnlyEntityDef | ast.CommandDef, accept: ValidationAcceptor): void {
        this.required(def, def.identity !== undefined, 'no-identity', `${kindOf(def).replace(/^an? /, '')} ${def.name} declares no identity`, 'declares it (identity <name> : <type>)', accept);
    }

    /** A read-only entity says where its state is owned. */
    checkSourceStated(def: ReadOnlyEntityDef, accept: ValidationAcceptor): void {
        this.required(def, def.sourcedFrom !== undefined, 'no-source', `read-only entity ${def.name} states no source`, 'says where it is sourced from (sourced-from <Context> or "<system>")', accept);
    }

    /** A query reads through a repository and says what it returns. */
    checkQueryReadsAndReturns(query: ast.QueryDef, accept: ValidationAcceptor): void {
        this.required(query, query.readsFrom !== undefined, 'no-repository', `query ${query.name} states no repository`, 'reads current state through one (reads-from <Repository>)', accept);
        this.required(query, query.returnType !== undefined, 'no-return', `query ${query.name} states no result`, 'says what it returns (returns <type>)', accept);
    }

    /** A repository says which entity or aggregate it persists. */
    checkRepositoryEntity(repo: ast.RepositoryDef, accept: ValidationAcceptor): void {
        this.required(repo, repo.entity !== undefined, 'no-entity', `${repo.readOnly ? 'read-only ' : ''}repository ${repo.name} names no entity`, 'says which entity or aggregate it persists (for <Entity>)', accept);
    }

    /** An external event says where it is consumed from. */
    checkExternalEventSource(event: ast.ExternalEventDef, accept: ValidationAcceptor): void {
        this.required(event, event.source !== undefined, 'no-source', `external event ${event.name} states no source`, 'says where it is consumed from (from <Context> or "<system>")', accept);
    }

    /** A temporal event is anchored to a domain reference: time alone is never the cause. */
    checkTemporalEventAnchor(event: ast.TemporalEventDef, accept: ValidationAcceptor): void {
        this.required(event, event.anchor !== undefined, 'no-anchor', `temporal event ${event.name} has no anchor`, 'says what it fires from (reference <Event> offset …, instant <path> or schedule "…")', accept);
    }

    /** An enum lists its values. */
    checkEnumHasValues(def: EnumDef, accept: ValidationAcceptor): void {
        this.required(def, def.values.length > 0, 'no-value', `enum ${def.name} declares no value`, 'lists them', accept);
    }

    /** `enforcement compensation` names the corrective command it issues. */
    checkCompensationNamesItsCommand(e: ast.EnforcementStrategy, accept: ValidationAcceptor): void {
        if (e.kind !== 'compensation') return;
        this.required(e, e.type !== undefined, 'no-compensating-command', 'enforcement compensation names no command', 'names the corrective command it issues (compensation <Command>)', accept, 'kind');
    }

    /** `opaque "…"`: a type or an expression nobody can state, in an observed context only. */
    checkOpaque(node: ast.OpaqueType | ast.OpaqueExpr, accept: ValidationAcceptor): void {
        const what = ast.isOpaqueType(node) ? 'type' : 'expression';
        if (levelOf(node) === 'observed') accept('info', `opaque: an opaque ${what}, "${node.text}".`, { node, property: 'text', code: 'opaque' });
        else accept('error', `opaque "${node.text}" is legal in an observed context only: a strict model states the ${what}.`, { node, property: 'text', code: 'opaque' });
    }

    /**
     * `// FINDING: <code>: <text>` comments (rule 26): the code is one of the closed
     * list, and a finding is written in an observed context. Comments are not in
     * the AST, so the document's text is read, and each finding placed by its
     * offset in the contexts' extent.
     */
    checkFindingComments(file: ast.DomainFile, accept: ValidationAcceptor): void {
        const doc = AstUtils.getDocument(file);
        const text = doc.textDocument.getText();
        if (!text.includes('FINDING:')) return;
        const contexts = AstUtils.streamAllContents(file)
            .filter((n): n is ast.ContextDef => ast.isContextDef(n) && n.$cstNode !== undefined)
            .map(n => ({ start: n.$cstNode!.offset, end: n.$cstNode!.end, observed: n.level === 'observed' }))
            .toArray();
        // inside a context, its level; outside any, strict, unless a syntax error closed one early (levelAt)
        const isObserved = (at: number): boolean => {
            const inside = contexts.filter(c => at >= c.start && at < c.end).pop();
            return inside ? inside.observed : levelAt(file, at) === 'observed';
        };
        const re = /\/\/[ \t]*FINDING:([^\n]*)/g;
        for (let m = re.exec(text); m; m = re.exec(text)) {
            const range = { start: doc.textDocument.positionAt(m.index), end: doc.textDocument.positionAt(m.index + m[0].length) };
            const code = /^\s*([a-z][a-z-]*)\s*:/.exec(m[1])?.[1];
            if (!code || !FINDING_CODES.has(code)) {
                accept('warning', `${code ? `"${code}" is no finding code` : 'a finding is written // FINDING: <code>: <text>'}: the codes are ${[...FINDING_CODES.keys()].join(', ')}.`, { node: file, range, code: 'unknown-finding-code' });
            } else if (!isObserved(m.index)) {
                accept('warning', `a finding (${code}) outside an observed context: a strict model has no finding to write.`, { node: file, range, code: 'finding-in-strict' });
            }
        }
    }

    /**
     * `projected-by` names the adapter that refreshes a local read-model, which only
     * exists when the entity is kept in sync by an asynchronous projection. A
     * synchronous lookup keeps no local copy, so there is nothing to project into.
     */
    checkProjectedByRequiresProjection(entity: ReadOnlyEntityDef, accept: ValidationAcceptor): void {
        if (entity.projectedBy && entity.syncedVia?.pattern !== 'asynchronous-projection') {
            accept(
                'error',
                '`projected-by` names the adapter maintaining a local read-model, so it is only meaningful with ' +
                    '`synced-via asynchronous-projection`. A synchronous lookup keeps no local copy.',
                { node: entity, property: 'name' },
            );
        }
    }

    /**
     * A refresh clause (`on change`, `every "…"`) says when a local copy is brought up
     * to date: a synchronous query keeps none. A schedule is a cron expression of five
     * fields, or six with the seconds first.
     */
    checkRefreshRequiresProjection(entity: ReadOnlyEntityDef, accept: ValidationAcceptor): void {
        const sync = entity.syncedVia;
        if (!sync || (!sync.onChange && sync.schedule === undefined)) return;
        if (sync.pattern !== 'asynchronous-projection') {
            accept('error', `A refresh clause says when a local copy is refreshed, and \`synced-via ${sync.pattern}\` keeps no copy: refresh only an asynchronous projection.`, { node: sync, property: sync.onChange ? 'onChange' : 'schedule' });
        } else if (sync.schedule !== undefined && ![5, 6].includes(sync.schedule.trim().split(/\s+/).length)) {
            accept('warning', `"${sync.schedule}" is not a cron expression of five fields (minute hour day month weekday), or six with the seconds first.`, { node: sync, property: 'schedule' });
        }
    }

    /**
     * `sourced-from Context.Entity { slot = field }`: when the context is one of this
     * file, the entity is one of its entities or aggregates, each slot the map names
     * is a member of the read-only entity, once, and each field a member of the
     * source. A source this file does not declare (an external system, a context of
     * another file) is not checked here.
     */
    checkSourceEntityAndMap(entity: ReadOnlyEntityDef, accept: ValidationAcceptor): void {
        const from = entity.sourcedFrom;
        if (!from) return; // its absence is checkRequiredClauses' business
        const own = new Set([entity.identity?.name, ...(entity.fields?.fields ?? []).map(f => f.name), ...(entity.references?.refs ?? []).map(r => r.name)].filter(Boolean));
        const seen = new Set<string>();
        from.map.forEach((m, index) => {
            if (seen.has(m.slot)) accept('error', `${m.slot} is mapped twice: a slot takes one field of the source.`, { node: from, property: 'map', index });
            seen.add(m.slot);
            if (!own.has(m.slot)) accept('error', `${entity.name} has no slot ${m.slot}: the map names the read-only entity's own fields, then the source field each takes (${[...own].join(', ')}).`, { node: from, property: 'map', index });
        });
        if (from.entity === undefined) return;
        const context = contextNamed(entity, from.source);
        if (!context) return;
        const source = definitionsOf(context).find(d => (ast.isEntityDef(d) || ast.isAggregateDef(d)) && d.name === from.entity) as ast.EntityDef | ast.AggregateDef | undefined;
        if (!source) {
            const names = definitionsOf(context).filter(d => ast.isEntityDef(d) || ast.isAggregateDef(d)).map(d => (d as ast.EntityDef).name);
            accept('error', `${from.source} declares no entity or aggregate ${from.entity}${names.length ? ` (${names.join(', ')})` : ''}: a read-only entity copies one of the source context's own.`, { node: from, property: 'entity' });
            return;
        }
        const members = new Set([source.identity?.name, ...(source.fields?.fields ?? []).map(f => f.name), ...(source.references?.refs ?? []).map(r => r.name)].filter(Boolean));
        from.map.forEach((m, index) => {
            const head = m.field.split('.')[0];
            if (!members.has(head)) accept('error', `${from.source}.${from.entity} has no field ${head}: ${m.slot} takes a field of the source (${[...members].join(', ')}).`, { node: from, property: 'map', index });
        });
    }

    /** `raising E` names the error event a refusal by the precondition raises: an error event. */
    checkRaisingNamesAnErrorEvent(pre: PreconditionClause, accept: ValidationAcceptor): void {
        if (pre.raising === undefined) return;
        const named = definitionsIn(pre).find(d => (d as { name?: string }).name === pre.raising);
        if (named && !ast.isErrorEventDef(named)) {
            accept('error', `${pre.raising} is ${kindOf(named)}: a precondition raises an error event (\`error event ${pre.raising} { … }\`).`, { node: pre, property: 'raising' });
        }
    }

    /**
     * `effects C { field = … }` maps fields of the command it issues, each once. When C
     * is declared in this file, each field is one of its fields or its identity.
     */
    checkReactionArguments(reaction: ReactionDef, accept: ValidationAcceptor): void {
        const assignments = reaction.effects.assignments;
        if (!assignments.length) return;
        const seen = new Set<string>();
        const command = definitionsIn(reaction).find(d => ast.isCommandDef(d) && d.name === reaction.effects.command) as ast.CommandDef | undefined;
        const fields = command ? [command.identity?.name, ...command.fields.fields.map(f => f.name)].filter(Boolean) : undefined;
        for (const a of assignments) {
            if (seen.has(a.field)) accept('error', `${a.field} is mapped twice: a field of the command takes one value.`, { node: a, property: 'field' });
            seen.add(a.field);
            if (fields && !fields.includes(a.field)) {
                accept('error', `${reaction.effects.command} has no field ${a.field} (${fields.join(', ')}).`, { node: a, property: 'field' });
            }
        }
    }

    /** `scale(n)`: the decimals a decimal field keeps, n a whole number. */
    checkScaleOnDecimal(c: Constraint, accept: ValidationAcceptor): void {
        if (c.kind !== 'scale') return;
        if (!/^\d+$/.test(String(c.numValue ?? ''))) {
            accept('error', `scale(${c.numValue}) counts decimals: a whole number, 0 or more.`, { node: c, property: 'numValue' });
        }
        const field = c.$container as AstNode | undefined;
        const type = field && (ast.isFieldDecl(field) || ast.isIdentityDecl(field)) ? field.type : undefined;
        if (type && !(ast.isPrimitiveType(type) && type.value === 'decimal')) {
            accept('error', `scale applies to a decimal field, and ${(field as ast.FieldDecl).name} is ${ast.isPrimitiveType(type) ? type.value : 'not one'}.`, { node: c, property: 'kind' });
        }
    }

    /**
     * An event declared `about E` is a fact about an instance of E, so it must carry
     * a field referencing E's identifier — otherwise the fact cannot be tied back to
     * the thing it happened to.
     */
    checkEventAboutEntityCarriesItsIdentifier(event: EventDef, accept: ValidationAcceptor): void {
        if (!event.about) return;
        const entity = event.about.entity;
        const lower = `${entity.charAt(0).toLowerCase()}${entity.slice(1)}`;
        // the fields that designate the entity (R2.5 of the operation semantics): `<e>Id`, `<e>` and the
        // identity's name (clubCode for an identity `code`); and, the event declaring `about E`, a field named
        // as E's identity with its type (R6.2 fills exactly that field), whatever the type
        // the entity of that name in the event's own context first: two contexts may each declare one
        const root = AstUtils.findRootNode(event) as ast.DomainFile;
        const isTarget = (n: AstNode): n is ast.EntityDef | ast.AggregateDef | ast.ReadOnlyEntityDef => (ast.isEntityDef(n) || ast.isAggregateDef(n) || ast.isReadOnlyEntityDef(n)) && n.name === entity;
        const context = AstUtils.getContainerOfType(event, ast.isContextDef);
        const target =
            (context ? AstUtils.streamAllContents(context).find(isTarget) : undefined) ??
            this.modelRoots(root).flatMap(r => AstUtils.streamAllContents(r).toArray()).find(isTarget);
        const identity = target?.identity;
        const named = identity && identity.name !== 'id' ? `${lower}${identity.name.charAt(0).toUpperCase()}${identity.name.slice(1)}` : undefined;
        const expected = named ?? `${lower}Id`;
        const typeText = (t: AstNode | undefined) => t?.$cstNode?.text.replace(/\s+/g, '');
        const carriesId = event.fields.fields.some(
            f => f.name.toLowerCase().endsWith('id') || f.name === named || (identity !== undefined && f.name === identity.name && typeText(f.type) === typeText(identity.type)),
        );
        if (!carriesId) {
            accept(
                'warning',
                `Event "${event.name}" is about ${entity} but carries no field referencing its identifier ` +
                    `(expected something like \`${expected}\`). The fact cannot be correlated back to the ` +
                    `${entity} it happened to.`,
                { node: event, property: 'name' },
            );
        }
    }

    /**
     * An enum declared `of V` references the instances of value type V by a code, so
     * V must declare exactly one `code` field.
     */
    checkValueTypedEnumHasCodeField(enumDef: EnumDef, accept: ValidationAcceptor): void {
        if (!enumDef.valueType) return;
        const valueType = findValueDef(enumDef, enumDef.valueType);
        if (!valueType) return; // unresolved type — not this check's business
        const codeFields = valueType.fields.fields.filter(f =>
            f.constraints.some(c => c.kind === 'code'),
        );
        if (codeFields.length !== 1) {
            accept(
                codeFields.length === 0 ? 'error' : 'warning',
                `Enum "${enumDef.name}" holds instances of ${enumDef.valueType}, which must declare exactly one ` +
                    `\`code\` field to reference them by (found ${codeFields.length}).`,
                { node: enumDef, property: 'name' },
            );
        }
    }

    /**
     * An aggregate IS its root, so it cannot also list itself as a child entity.
     * Its children are 0..n (DOMAIN-METAMODEL.md, Aggregate: 0..n "contains"):
     * an aggregate without `entities { … }` is the cluster of its root alone.
     */
    checkAggregateIsNotItsOwnChild(aggregate: AggregateDef, accept: ValidationAcceptor): void {
        if (aggregate.entities?.entities.includes(aggregate.name)) {
            accept(
                'error',
                `An aggregate is its own root, so "${aggregate.name}" must not appear in its own \`entities\` ` +
                    'list — that block names the non-root children of the cluster, and an aggregate without any omits it.',
                { node: aggregate, property: 'name' },
            );
        }
    }

    /** An agreement spans distinct aggregates — a truth about one of them is an invariant. */
    checkAgreementParticipantsDiffer(agreement: AgreementDef, accept: ValidationAcceptor): void {
        const distinct = new Set(agreement.participants.participants);
        if (distinct.size < 2) {
            accept(
                'error',
                `Agreement "${agreement.name}" must span at least two DISTINCT aggregates. A property of a single ` +
                    'aggregate is an invariant, which is enforced atomically instead of reconciled.',
                { node: agreement, property: 'name' },
            );
        }
    }
}

/**
 * The path a node makes a rule read, when it reads one: an operand, the
 * collection a quantifier or a `foreach` ranges over, the path of `is defined`,
 * `is null`, `in` and `contains`, the source of a `resolves`. A call's head is a
 * function or an operation, not a name to resolve.
 */
function readPath(n: AstNode): { path: ast.DotPath; property?: string } | undefined {
    if (ast.isDotPathExpr(n)) return ast.isCallExpr(n.$container) && n.$containerProperty === 'path' ? undefined : n.path ? { path: n.path } : undefined;
    if (ast.isEveryExpr(n) || ast.isQuantifierExpr(n) || ast.isForeachClause(n) || ast.isSafeForeachClause(n)) return n.collection ? { path: n.collection, property: 'collection' } : undefined;
    if (ast.isIsDefinedExpr(n) || ast.isIsNotDefinedExpr(n) || ast.isIsNullExpr(n) || ast.isIsNotNullExpr(n) || ast.isInExpr(n) || ast.isNotInExpr(n)) return n.path ? { path: n.path, property: 'path' } : undefined;
    if (ast.isContainsExpr(n)) return n.target ? { path: n.target, property: 'target' } : undefined;
    if (ast.isResolvesClause(n)) return n.source ? { path: n.source, property: 'source' } : undefined;
    return undefined;
}

/**
 * The aggregate whose rules and bodies a node is in, among those that have
 * derived collection names: the aggregate it is declared in, or the one a
 * module-level invariant is `on`.
 */
function aggregateOf(n: AstNode, derivedOf: Map<string, unknown>): string | undefined {
    for (let at: AstNode | undefined = n; at; at = at.$container) {
        if (ast.isAggregateDef(at)) return at.name;
        if (ast.isInvariantDef(at)) {
            const head = at.scope?.segments[0]?.value;
            return head && derivedOf.has(head) ? head : undefined;
        }
    }
    return undefined;
}

/**
 * The participant of the agreement a node is in that `name` spells otherwise:
 * its plural (s, es, y → ies), with a lower-case initial, or with `All` before it.
 */
function participantSpelled(n: AstNode, name: string): string | undefined {
    const agreement = AstUtils.getContainerOfType(n, ast.isAgreementDef);
    if (!agreement) return undefined;
    return agreement.participants.participants.find(p => {
        const lower = p.charAt(0).toLowerCase() + p.slice(1);
        const spellings = [lower, ...pluralsOf(p), ...pluralsOf(lower), `All${p}`, ...pluralsOf(`All${p}`)];
        return spellings.includes(name);
    });
}

/** Every definition of the document the node is in. */
function definitionsIn(node: AstNode): AstNode[] {
    const root = AstUtils.findRootNode(node);
    return AstUtils.streamAllContents(root).filter(n => (n as { $container?: AstNode }).$container !== undefined && ast.isDefinition(n)).toArray();
}

/** The definitions of a bounded context, through its modules. */
function definitionsOf(context: ast.ContextDef): AstNode[] {
    return AstUtils.streamAllContents(context).filter(n => ast.isDefinition(n)).toArray();
}

/** The bounded context of that name in the document, if it declares one. */
function contextNamed(node: AstNode, name: string): ast.ContextDef | undefined {
    return AstUtils.streamAllContents(AstUtils.findRootNode(node)).find(n => ast.isContextDef(n) && n.name === name) as ast.ContextDef | undefined;
}

function kindOf(def: AstNode): string {
    const words: Record<string, string> = { ReadOnlyEntityDef: 'a read-only entity', EventDef: 'an event', ExternalEventDef: 'an external event', TemporalEventDef: 'a temporal event', CommandDef: 'a command', EntityDef: 'an entity', AggregateDef: 'an aggregate', ValueDef: 'a value type', EnumDef: 'an enum' };
    return words[def.$type] ?? `a ${def.$type.replace(/Def$/, '').toLowerCase()}`;
}

/** Find a ValueDef by name anywhere in the same document. */
function findValueDef(from: EnumDef, name: string): ValueDef | undefined {
    let root: AstNode | undefined = from;
    while (root?.$container) root = root.$container;

    let found: ValueDef | undefined;
    const walk = (node: unknown): void => {
        if (found || !node || typeof node !== 'object') return;
        const n = node as Record<string, unknown> & { $type?: string; name?: string };
        if (n.$type === 'ValueDef' && n.name === name) {
            found = node as ValueDef;
            return;
        }
        for (const [key, value] of Object.entries(n)) {
            if (key.startsWith('$')) continue;
            if (Array.isArray(value)) value.forEach(walk);
            else if (value && typeof value === 'object') walk(value);
        }
    };
    walk(root);
    return found;
}
