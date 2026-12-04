/**
 * The rules of a scenario's pins and copies that need the model but not the
 * generator (SYNTH-METAMODEL.md, Pin and Copy): what the parser can check
 * against the .domain, with the code the generator would raise.
 *
 * - SYN-E027, a pin that does not fit the model: a key used twice or `none`, an
 *   identity of the wrong type or taken twice, a value of the wrong kind or not
 *   a member, a value fixed through a reference, a link to an unknown key or to
 *   a class the reference does not accept, `in` a collection that does not hold
 *   the class, a history whose states the machine lacks or no transition joins,
 *   an `on` that names no such transition, instants out of order or after the
 *   snapshot (`as-of`; before the horizon they may lie: an instance has a past);
 * - SYN-E028, a pin against a population or a copy: a count below the pins, a
 *   pin of a `per` row source without `in` (or without its link back to the
 *   parent, when the parent holds no collection of it), more pins in one owner than its
 *   range; a pin of a copy's target that is not `copy of` a pin of the source
 *   class, two pins copying one row, values or links on a projection's pin, `in`
 *   or a history on a copy pin, an `id` where the copy maps the identity;
 * - SYN-W018, a pinned value that breaks a constraint of the model (a bound, a
 *   length, a pattern): kept as stated;
 * - SYN-E029, a copy that does not resolve or does not hold: a source that is
 *   not an entity of another context (of the target's `sourced-from` context for
 *   a projection), a projection on a writable entity, a re-entry on a read-only
 *   one, a schedule and a delay together, a population on the target, a field
 *   twice, a type the target cannot hold, a path through two references, a
 *   drift on a field it cannot vary, a rate out of range, copies in a cycle;
 * - SYN-W019, an asynchronous projection without a schedule.
 *
 * What the outcomes make unreachable, and the rules a pin's history breaks, are
 * the generator's to find.
 */
import { AstUtils, type AstNode, type ValidationAcceptor } from 'langium';
import * as ast from '../generated/ast.js';
import { NUMERIC_PRIMITIVES, isEntityLike, isRowSource, isSingleCardinality, modelSourceOf, type DomainAstIndex, type LeafType } from './specy-synth-domain-index.js';
import { closestName } from './specy-synth-linker.js';
import { unnamedCollectionHolds } from './owned-collections.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const TEXT_PRIMITIVES = new Set(['string', 'uuid']);

const nameOf = (n: AstNode | undefined): string | undefined => (n && 'name' in n && typeof (n as { name?: unknown }).name === 'string' ? (n as { name: string }).name : undefined);

/** The member of `node` named `name`: a field, the identity, a reference, a machine; through a value-typed field, the value's fields. */
function memberNamed(index: DomainAstIndex, node: AstNode | undefined, name: string): AstNode | undefined {
    return index.membersOf(node).find(m => nameOf(m) === name);
}

/** Follow a written path (names) from a class: the nodes, or undefined at the first unknown name. */
function walk(index: DomainAstIndex, from: AstNode | undefined, names: string[]): AstNode[] | undefined {
    const nodes: AstNode[] = [];
    let at = from;
    for (const n of names) {
        const next = memberNamed(index, at, n);
        if (!next) return undefined;
        nodes.push(next);
        at = next;
    }
    return nodes;
}

/** A reference of a class: a declared reference, or a field typed by an entity (one, or a collection of them). */
function referenceTarget(index: DomainAstIndex, slot: AstNode | undefined): { target?: string; many: boolean } | undefined {
    if (ast.isReferenceDecl(slot)) return { target: slot.target, many: !isSingleCardinality(slot.cardinality) };
    if (ast.isFieldDecl(slot)) {
        const t = index.typeOf(slot.type);
        if (t.kind === 'entity') return { target: t.name, many: false };
        if (t.kind === 'collection' && t.element?.kind === 'entity') return { target: t.element.name, many: true };
    }
    return undefined;
}

/** The class a collection of `owner` holds, when `slot` names one: a `1..N` reference, or a field typed as a collection of a class. */
function collectionHolds(index: DomainAstIndex, slot: AstNode | undefined): string | undefined {
    if (ast.isReferenceDecl(slot)) return isSingleCardinality(slot.cardinality) ? undefined : slot.target;
    if (ast.isFieldDecl(slot)) {
        const t = index.typeOf(slot.type);
        if (t.kind === 'collection' && (t.element?.kind === 'entity' || t.element?.kind === 'value')) return t.element.name;
    }
    return undefined;
}

function constraintOf(field: AstNode, kind: string): ast.Constraint | undefined {
    return ast.isFieldDecl(field) ? field.constraints.find(c => c.kind === kind) : undefined;
}

function isOptional(field: AstNode): boolean {
    return ast.isFieldDecl(field) && (field.optional || field.constraints.some(c => c.kind === 'optional'));
}

/** What a pinned value is, for a message. */
function shown(v: ast.PinValueExpr): string {
    if (ast.isPinText(v)) return `"${v.value}"`;
    if (ast.isPinWord(v)) return [v.word, ...v.steps].join('.');
    if (ast.isPinObject(v)) return 'a value { … }';
    if (ast.isPinList(v)) return 'a list [ … ]';
    return String((v as { value?: unknown }).value);
}

// ---------------------------------------------------------------------------
// Pins
// ---------------------------------------------------------------------------

export function checkPins(index: DomainAstIndex, block: ast.PinsBlock, accept: ValidationAcceptor): void {
    const byKey = new Map<string, ast.PinDecl>();
    for (const p of block.pins) {
        if (p.key === 'none') {
            accept('error', 'none is the absent value and cannot name a pin; give the pin another key.', { node: p, property: 'key', code: 'SYN-E027' });
            continue;
        }
        if (byKey.has(p.key)) accept('error', `The key ${p.key} names two pins; a pin's key is unique in the scenario.`, { node: p, property: 'key', code: 'SYN-E027' });
        else byKey.set(p.key, p);
    }
    const classOf = (key: string) => byKey.get(key)?.entity?.ref;

    // identities: of the identity's type, never taken twice in one class
    const ids = new Map<string, ast.PinDecl>();
    for (const p of block.pins) {
        const cls = p.entity?.ref;
        if (!p.id || !cls) continue;
        if (!isEntityLike(cls)) {
            accept('error', `${cls.name} is a value type: its rows have no identity to give.`, { node: p, property: 'id', code: 'SYN-E027' });
            continue;
        }
        const t = index.typeOf(cls.identity?.type);
        const id = p.id.text ?? p.id.number ?? '';
        if (t.kind === 'primitive' && t.name === 'uuid' && (p.id.number !== undefined || !UUID.test(id))) {
            accept('error', `The identity of ${cls.name} is a uuid; "${id}" is not one.`, { node: p, property: 'id', code: 'SYN-E027' });
        } else if (t.kind === 'primitive' && NUMERIC_PRIMITIVES.has(t.name) && !/^-?\d+(\.\d+)?$/.test(String(id))) {
            accept('error', `The identity of ${cls.name} is ${t.name}; "${id}" is not a number.`, { node: p, property: 'id', code: 'SYN-E027' });
        }
        const key = `${cls.name}\u0000${String(id)}`;
        const first = ids.get(key);
        if (first) accept('error', `${p.key} and ${first.key} are both ${cls.name} ${id}: two pins of one class never share an identity.`, { node: p, property: 'id', code: 'SYN-E027' });
        else ids.set(key, p);
    }

    for (const p of block.pins) checkPin(index, p, byKey, classOf, accept);
    checkCopyPins(index, block, byKey, accept);
}

/**
 * A pin of a copy's target is the copy of one pinned source row (`copy of key`):
 * the key names a pin of the copy's source class, no two pins copy one row into
 * one target. For a re-entry the fields it states replace what the copy would
 * write; a projection follows its source, so its pin gives a label, a
 * description and notes only. A copy pin takes no `in` and no history (its first
 * step is the copy's), and an `id` only when the copy does not map the identity.
 */
function checkCopyPins(index: DomainAstIndex, block: ast.PinsBlock, byKey: Map<string, ast.PinDecl>, accept: ValidationAcceptor): void {
    const copies = AstUtils.getContainerOfType(block, ast.isScenarioDef)?.copies?.copies ?? [];
    const copyInto = new Map<string, ast.CopyDecl>();
    for (const c of copies) if (c.target?.$refText && !copyInto.has(c.target.$refText)) copyInto.set(c.target.$refText, c);
    const copied = new Map<string, ast.PinDecl>();
    for (const p of block.pins) {
        const cls = p.entity?.ref;
        if (!cls) continue;
        const copy = copyInto.get(cls.name);
        const at = (property: 'copyOf' | 'entity' | 'id' | 'owner', message: string, code = 'SYN-E028') => accept('error', message, { node: p, property, code });
        if (p.copyOf === undefined) {
            if (copy) at('entity', `${cls.name} rows are copies of ${sourceName(copy)} rows: say which one ${p.key} copies with copy of <key>, a pin of ${sourceName(copy)}.`);
            continue;
        }
        const source = byKey.get(p.copyOf);
        if (!source) {
            at('copyOf', end(hinted(`copy of ${p.copyOf}: no pin is keyed ${p.copyOf}`, closest(p.copyOf, [...byKey.keys()]))), 'SYN-E027');
            continue;
        }
        if (!copy) {
            at('copyOf', `${cls.name} is the target of no copy: copy of names the source row of a row some copy writes.`);
            continue;
        }
        const sourceClass = source.entity?.$refText;
        if (sourceClass && sourceName(copy) && sourceClass !== sourceName(copy)) {
            at('copyOf', `${p.copyOf} is a ${sourceClass}, and ${cls.name} copies ${sourceName(copy)}.`);
        }
        const row = `${cls.name}\u0000${p.copyOf}`;
        const first = copied.get(row);
        if (first) at('copyOf', `${p.key} and ${first.key} are both the ${cls.name} copy of ${p.copyOf}: a source row has one copy.`);
        else copied.set(row, p);
        if (p.owner !== undefined) at('owner', `${p.key} is a copy: it takes no in, its place is its source row's.`);
        if (p.entries.some(ast.isPinHistory)) {
            accept('error', `${p.key} is a copy: it has no history of its own, its first step is the copy's.`, { node: p.entries.find(ast.isPinHistory)!, code: 'SYN-E028' });
        }
        if (copy.refresh) {
            for (const e of p.entries.filter(e => ast.isPinValue(e) || ast.isPinLink(e))) {
                accept('error', `${cls.name} is a projection, which follows its source: a pin of it gives a label, a description and notes, not values or links.`, { node: e, code: 'SYN-E028' });
            }
        }
        if (p.id && isEntityLike(cls) && copy.fields.some(f => f.steps[0]?.target?.ref === cls.identity)) {
            at('id', `${cls.name}'s identity is copied from ${sourceName(copy)}: the copy of ${p.copyOf} takes ${p.copyOf}'s, give it no id.`);
        }
    }
}

function checkPin(index: DomainAstIndex, p: ast.PinDecl, byKey: Map<string, ast.PinDecl>, classOf: (key: string) => AstNode | undefined, accept: ValidationAcceptor): void {
    const cls = p.entity?.ref;
    if (!isRowSource(cls)) return;

    // in owner.collection
    if (p.owner !== undefined) {
        const owner = byKey.get(p.owner);
        if (!owner) accept('error', end(`in ${p.owner}.${p.slot}: no pin is keyed ${p.owner}${closest(p.owner, [...byKey.keys()]) ? '.' + closest(p.owner, [...byKey.keys()]) : ''}`), { node: p, property: 'owner', code: 'SYN-E027' });
        else if (owner === p) accept('error', `${p.key} cannot be in itself.`, { node: p, property: 'owner', code: 'SYN-E027' });
        else if (owner.entity?.ref) {
            // a named collection, or an aggregate's unnamed one under the name the model's expressions give it
            const holds = collectionHolds(index, memberNamed(index, owner.entity.ref, p.slot ?? '')) ?? unnamedCollectionHolds(index.root, owner.entity.ref.name, p.slot ?? '');
            if (holds === undefined) accept('error', `${p.slot} is not a collection of ${nameOf(owner.entity.ref)}.`, { node: p, property: 'slot', code: 'SYN-E027' });
            else if (holds !== cls.name) accept('error', `${nameOf(owner.entity.ref)}.${p.slot} holds ${holds}, not ${cls.name}.`, { node: p, property: 'slot', code: 'SYN-E027' });
        }
    }

    const fixed = new Set<string>();
    for (const e of p.entries) {
        if (ast.isPinValue(e)) checkPinValue(index, p, e, fixed, byKey, classOf, accept);
        else if (ast.isPinLink(e)) checkPinLink(index, e, byKey, accept);
        else if (ast.isPinNote(e) && e.steps.length && !walk(index, cls, e.steps) && !(e.steps.length === 1 && unnamedCollectionHolds(index.root, cls.name, e.steps[0]))) {
            accept('error', `note ${e.steps.join('.')}: ${cls.name} has no such slot.`, { node: e, property: 'steps', code: 'SYN-E027' });
        }
    }
    const histories = p.entries.filter(ast.isPinHistory);
    if (histories.length > 1) accept('error', `${p.key} has ${histories.length} histories; a pin went through one.`, { node: histories[1], code: 'SYN-E027' });
    if (histories[0]) {
        checkHistory(index, cls, histories[0], snapshotOf(p), accept);
        checkStateField(index, cls, p, histories[0], accept);
    }
}

/**
 * The field a machine drives (an enum covering its states, SYN-W006's own
 * definition): on a pin with a history, a value of it is the history's last state.
 */
function checkStateField(index: DomainAstIndex, cls: AstNode, p: ast.PinDecl, h: ast.PinHistory, accept: ValidationAcceptor): void {
    const machine = index.machinesOf(cls)[0];
    const last = h.moves[h.moves.length - 1];
    if (!machine || !last) return;
    const states = index.stateNamesOf(machine);
    for (const e of p.entries.filter(ast.isPinValue)) {
        if (e.steps.length !== 1) continue;
        const field = e.steps[0].target?.ref;
        if (!ast.isFieldDecl(field)) continue;
        const leaf = index.typeOf(field.type);
        const members = leaf.kind === 'enum' && ast.isEnumDef(leaf.def) ? leaf.def.values.map(v => v.name) : [];
        if (!members.length || !states.every(st => members.includes(st))) continue;
        const v = e.value;
        const value = ast.isPinWord(v) && !v.steps.length ? v.word : ast.isPinText(v) ? v.value : undefined;
        // a value that is no member is refused as such already
        if (value !== undefined && members.includes(value) && value !== last.state) {
            accept('error', `${field.name} = ${value}, and the history of ${p.key} ends in ${last.state}: ${field.name} follows ${machine.name}, so its value is the last state.`, { node: e, property: 'value', code: 'SYN-E027' });
        }
    }
}

/** The snapshot instant: `as-of`, else the horizon's end (the default `as-of`). */
function snapshotOf(p: ast.PinDecl): string | undefined {
    const s = AstUtils.getContainerOfType(p, ast.isScenarioDef);
    return s?.asOf?.instant ?? s?.horizon?.to;
}

function closest(name: string, candidates: string[]): string {
    const best = closestName(name, candidates);
    return best ? ` Did you mean '${best}'?` : '';
}

/** A sentence ends once: after a hint's question mark, no period. */
const end = (s: string) => (/[.?]$/.test(s) ? s : `${s}.`);
/** A statement and, when there is one, the closest name: `x is not a member of E. Did you mean 'y'?` */
const hinted = (s: string, hint: string) => (hint ? `${s}.${hint}` : s);

function checkPinValue(index: DomainAstIndex, p: ast.PinDecl, e: ast.PinValue, fixed: Set<string>, byKey: Map<string, ast.PinDecl>, classOf: (key: string) => AstNode | undefined, accept: ValidationAcceptor): void {
    const nodes = e.steps.map(s => s.target?.ref);
    if (nodes.some(n => !n)) return; // a linking error already says which name
    const path = e.steps.map(s => s.target?.$refText).join('.');
    const at = { node: e, property: 'value' as const, code: 'SYN-E027' };
    if (fixed.has(path)) accept('error', `${path} is fixed twice.`, { node: e, property: 'steps', code: 'SYN-E027' });
    fixed.add(path);
    if (nodes.slice(0, -1).some(n => referenceTarget(index, n) !== undefined || ast.isReferenceDecl(n))) {
        return void accept('error', `${path} goes through a reference: a pin fixes the slots of its own class; give the other instance a pin of its own and link it with ->.`, { node: e, property: 'steps', code: 'SYN-E027' });
    }
    const last = nodes[nodes.length - 1]!;
    if (e.description && !(ast.isPinWord(e.value) && e.value.steps.length)) {
        accept('error', `${path} = … :: "${e.description.text}": a description labels a value taken from another pin (the pair it makes), not a value the pin states.`, { node: e, property: 'description', code: 'SYN-E027' });
    }
    if (referenceTarget(index, last) || ast.isReferenceDecl(last)) {
        return void accept('error', `${path} is a reference: point it at a pin with ${path} -> key, or leave it empty with ${path} -> none.`, at);
    }
    if (ast.isStateMachineDef(last)) return void accept('error', `${path} is a state machine: give the states the pin went through in history { … }.`, at);
    const leaf = index.leafOf(last);
    const v = e.value;

    // a value taken from another pin
    if (ast.isPinWord(v) && v.steps.length) {
        const source = byKey.get(v.word);
        if (!source) return void accept('error', end(hinted(`${v.word}.${v.steps.join('.')}: no pin is keyed ${v.word}`, closest(v.word, [...byKey.keys()]))), at);
        const from = walk(index, classOf(v.word), v.steps);
        if (!from) return void accept('error', `${v.word}.${v.steps.join('.')}: ${nameOf(classOf(v.word))} has no such slot.`, at);
        const sourceLast = from[from.length - 1];
        const sourceLeaf = index.leafOf(sourceLast);
        const taken = `${v.word}.${v.steps.join('.')}`;
        if (!sameType(index, last, leaf, sourceLast, sourceLeaf)) {
            return void accept('error', `${path} is ${leaf.name} and ${taken} is ${sourceLeaf.name}: a value taken from another pin is of the same type.`, at);
        }
        // the pin's own identity, set before any row is drawn: from a value the source pin states, the
        // same as the id the pin states, if it states one
        if (ast.isIdentityDecl(last) && nodes.length === 1) {
            const ofIdentity = ast.isIdentityDecl(sourceLast) && v.steps.length === 1;
            const stated = ofIdentity ? (source.id ? idOf(source.id) : undefined) : statedAt(source, v.steps);
            if (stated === undefined) {
                accept('error', `Pin ${p.key}: its identity ${path} takes ${taken}, which ${v.word} does not state: give ${v.word} ${ofIdentity ? 'its id' : `a value for ${v.steps.join('.')}`}.`, at);
            } else if (p.id) {
                // typed as the class types its identity, as the generator does
                const t = index.typeOf(last.type);
                const typed = (x: unknown) => t.kind === 'primitive' && (t.name === 'int' || t.name === 'long') ? Number(x) : String(x);
                const own = typed(idOf(p.id));
                const theirs = typed(stated);
                if (String(own) !== String(theirs)) {
                    accept('error', `Pin ${p.key}: its id ${JSON.stringify(own)} and the ${ofIdentity ? 'identity' : 'value'} it takes from ${ofIdentity ? v.word : taken} (${JSON.stringify(theirs)}) differ.`, { node: p, property: 'id', code: 'SYN-E027' });
                }
            }
        }
        return;
    }
    if (ast.isPinNull(v) || (ast.isPinWord(v) && v.word === 'none')) return; // emptying a required slot is the model's rule, the generator's to report
    const why = misfit(index, leaf, v);
    if (why) return void accept('error', end(`${path} = ${shown(v)}: ${why}`), at);

    // the model's constraints: kept as stated (a story may be about a broken rule)
    const n = ast.isPinNumber(v) ? Number(v.value) : undefined;
    const text = ast.isPinText(v) ? v.value : undefined;
    const broken: string[] = [];
    const min = constraintOf(last, 'min')?.numValue;
    const max = constraintOf(last, 'max')?.numValue;
    const range = constraintOf(last, 'range');
    if (n !== undefined && min !== undefined && n < Number(min)) broken.push(`min(${min})`);
    if (n !== undefined && max !== undefined && n > Number(max)) broken.push(`max(${max})`);
    if (n !== undefined && range && ((range.low !== undefined && n < Number(range.low)) || (range.high !== undefined && n > Number(range.high)))) broken.push(`range(${range.low}, ${range.high})`);
    const minLength = constraintOf(last, 'minLength')?.numValue;
    const maxLength = constraintOf(last, 'maxLength')?.numValue;
    const pattern = constraintOf(last, 'pattern')?.strValue;
    if (text !== undefined && minLength !== undefined && text.length < Number(minLength)) broken.push(`minLength(${minLength})`);
    if (text !== undefined && maxLength !== undefined && text.length > Number(maxLength)) broken.push(`maxLength(${maxLength})`);
    if (text !== undefined && pattern !== undefined) {
        try {
            if (!new RegExp(pattern).test(text)) broken.push(`pattern(${pattern})`);
        } catch {
            // a pattern JavaScript cannot read is reported elsewhere
        }
    }
    if (broken.length) {
        accept('warning', `${p.key}.${path} = ${shown(v)} breaks ${broken.join(', ')} of the model; the pin is kept as stated and the generation's check shows the rule broken.`, { node: e, property: 'value', code: 'SYN-W018' });
    }
}

/** A pin's `id` as the scenario's JSON holds it: a text, or a number. */
function idOf(id: ast.PinId): string | number {
    return id.text ?? Number(id.number);
}

/**
 * The scalar a pin states for a slot path, read as the generator reads it (synthy,
 * engine/plan.ts): the value at that path, or inside a value the pin states for the
 * path's first slot. A value the pin takes from another pin in turn, a value of
 * several members, a list or `none` is not a stated scalar.
 */
function statedAt(pin: ast.PinDecl, path: string[]): string | number | boolean | undefined {
    const values = pin.entries.filter(ast.isPinValue);
    const pathOf = (x: ast.PinValue) => x.steps.map(st => st.target?.$refText ?? '').join('.');
    const exact = values.find(x => pathOf(x) === path.join('.'));
    if (exact) {
        const v = exact.value;
        if (ast.isPinText(v) || ast.isPinTemporal(v)) return v.value;
        if (ast.isPinNumber(v)) return Number(v.value);
        if (ast.isPinBoolean(v)) return v.value === 'true';
        if (ast.isPinWord(v) && !v.steps.length && v.word !== 'none') return v.word;
        return undefined;
    }
    const head = values.find(x => pathOf(x) === path[0]);
    if (!head || !ast.isPinObject(head.value) || !head.value.row) return undefined;
    let at: ast.RowValue | undefined = head.value.row;
    for (const seg of path.slice(1)) at = at && ast.isRowLiteral(at) ? at.entries.find(e => e.key === seg)?.value : undefined;
    if (ast.isRowString(at)) return at.value;
    if (ast.isRowNumber(at)) return Number(at.value);
    if (ast.isRowBoolean(at)) return at.value === 'true';
    return undefined;
}

/**
 * Are the two ends of a value taken from another pin of the same type? The same
 * type; or an identity typed by a value type of one member against that member's
 * type, either way: a value-typed identity is written as its compact text, and a
 * same value may name an identity (GENERATION-METAMODEL.md, Same value).
 */
function sameType(index: DomainAstIndex, a: AstNode, aLeaf: LeafType, b: AstNode, bLeaf: LeafType): boolean {
    if (aLeaf.kind === bLeaf.kind && aLeaf.name === bLeaf.name) return true;
    const member = (node: AstNode, leaf: LeafType): LeafType | undefined => {
        if (!ast.isIdentityDecl(node) || leaf.kind !== 'value' || !ast.isValueDef(leaf.def) || leaf.def.fields.fields.length !== 1) return undefined;
        return index.leafOf(leaf.def.fields.fields[0]);
    };
    const same = (x: LeafType | undefined, y: LeafType) => !!x && x.kind === y.kind && x.name === y.name;
    return same(member(a, aLeaf), bLeaf) || same(member(b, bLeaf), aLeaf);
}

/** Why a value does not fit a slot's type, or undefined. */
function misfit(index: DomainAstIndex, leaf: LeafType, v: ast.PinValueExpr): string | undefined {
    const word = ast.isPinWord(v) ? v.word : undefined;
    switch (leaf.kind) {
        case 'primitive': {
            const t = leaf.name;
            if (NUMERIC_PRIMITIVES.has(t)) return ast.isPinNumber(v) ? (t !== 'decimal' && !/^-?\d+$/.test(v.value) ? `${t} takes a whole number` : undefined) : `a ${t} takes a number`;
            if (t === 'boolean') return ast.isPinBoolean(v) ? undefined : 'a boolean takes true or false';
            if (t === 'date') return (ast.isPinTemporal(v) || ast.isPinText(v)) && DATE.test(String(v.value)) ? undefined : 'a date is written 2025-06-02';
            if (t === 'datetime') return (ast.isPinTemporal(v) || ast.isPinText(v)) && INSTANT.test(String(v.value)) ? undefined : 'an instant is written 2025-06-02T10:00:00Z';
            if (t === 'duration') return ast.isPinTemporal(v) || ast.isPinText(v) ? undefined : 'a duration is written 4h, 2d, or as text';
            if (t === 'uuid') return ast.isPinText(v) && UUID.test(v.value) ? undefined : 'a uuid takes a uuid in quotes';
            if (TEXT_PRIMITIVES.has(t) || t === 'time') return ast.isPinText(v) || ast.isPinTemporal(v) ? undefined : word !== undefined ? `a text is written in quotes ("${word}")` : 'a text is written in quotes';
            return undefined;
        }
        case 'enum': {
            const members = ast.isEnumDef(leaf.def) ? leaf.def.values.map(m => m.name) : [];
            const member = word ?? (ast.isPinText(v) ? v.value : undefined);
            if (member === undefined) return `${leaf.name} takes one of its members (${members.join(', ')})`;
            return members.includes(member) ? undefined : hinted(`${member} is not a member of ${leaf.name}`, closest(member, members));
        }
        case 'value': {
            if (!ast.isPinObject(v)) return `${leaf.name} is a value: write it whole, { member: value, … }, or fix its members one by one (path.member = value)`;
            const members = ast.isValueDef(leaf.def) ? leaf.def.fields.fields.map(f => f.name) : [];
            const unknown = (v.row?.entries ?? []).map(x => x.key).find(k => !members.includes(k));
            return unknown ? hinted(`${leaf.name} has no member ${unknown}`, closest(unknown, members)) : undefined;
        }
        case 'collection':
            return ast.isPinList(v) ? undefined : `${leaf.name} takes a list [ … ]`;
        default:
            return undefined;
    }
}

function checkPinLink(index: DomainAstIndex, e: ast.PinLink, byKey: Map<string, ast.PinDecl>, accept: ValidationAcceptor): void {
    const slot = e.slot?.ref;
    if (!slot) return;
    const ref = referenceTarget(index, slot);
    const name = e.slot?.$refText;
    if (!ref) return void accept('error', `${name} is not a reference: fix its value with ${name} = …`, { node: e, property: 'slot', code: 'SYN-E027' });
    if (e.many && !ref.many) accept('error', `${name} points at one ${ref.target}: link it to one pin, not a list.`, { node: e, property: 'targets', code: 'SYN-E027' });
    e.targets.forEach((key, i) => {
        if (key === 'none') {
            if (e.many) accept('error', 'none stands alone: an empty list is [ ].', { node: e, property: 'targets', index: i, code: 'SYN-E027' });
            return;
        }
        const target = byKey.get(key);
        if (!target) return void accept('error', end(hinted(`${name} -> ${key}: no pin is keyed ${key}`, closest(key, [...byKey.keys()]))), { node: e, property: 'targets', index: i, code: 'SYN-E027' });
        const cls = nameOf(target.entity?.ref);
        if (cls && ref.target && cls !== ref.target && cls !== queriedSource(index, e, ref.target)) {
            accept('error', `${name} points at ${ref.target}; ${key} is a ${cls}.`, { node: e, property: 'targets', index: i, code: 'SYN-E027' });
        }
    });
}

/**
 * A history goes from [*] through the machine's transitions, its instants never
 * going back. An instant may lie before the horizon (an instance has a past: its
 * steps come first in the log), never after the snapshot, where it has not
 * happened yet.
 */
/**
 * A read-only entity read by synchronous query keeps no rows: a reference to it
 * points at an instance of its source, the one the scenario's copy names
 * (`CatalogueEntry from Product`). The source's name, when `target` is one.
 */
function queriedSource(index: DomainAstIndex, at: AstNode, target: string): string | undefined {
    const def = index.construct(target);
    if (!ast.isReadOnlyEntityDef(def) || def.syncedVia?.pattern !== 'synchronous-query') return undefined;
    const copies = AstUtils.getContainerOfType(at, ast.isScenarioDef)?.copies?.copies ?? [];
    const copy = copies.find(c => c.target?.$refText === target);
    return copy ? sourceName(copy) : undefined;
}

function checkHistory(index: DomainAstIndex, cls: AstNode, h: ast.PinHistory, snapshot: string | undefined, accept: ValidationAcceptor): void {
    const until = snapshot !== undefined ? Date.parse(snapshot) : Number.NaN;
    const machine = index.machinesOf(cls)[0];
    if (!machine) return void accept('error', `${nameOf(cls)} has no state machine: a history lists the states of one.`, { node: h, code: 'SYN-E027' });
    const states = index.stateNamesOf(machine);
    const transitions = index.transitionsOf(machine);
    let previous: { state: string; time: number; at: string } | undefined;
    let lost = false;
    h.moves.forEach((m, i) => {
        if (m.machine !== undefined && m.machine !== machine.name) {
            lost = true;
            const declared = index.machinesOf(cls).map(x => x.name);
            return void accept(
                'error',
                declared.includes(m.machine)
                    ? `${m.machine}.${m.state}: synthy walks the first machine of ${nameOf(cls)}, ${machine.name}; a state of another machine is refused until it walks several.`
                    : end(hinted(`${m.machine}.${m.state}: ${nameOf(cls)} has no machine ${m.machine}`, closest(m.machine, declared))),
                { node: m, property: 'machine', code: 'SYN-E027' },
            );
        }
        if (!states.includes(m.state)) {
            lost = true;
            return void accept('error', end(hinted(`${m.state} is not a state of ${machine.name}`, closest(m.state, states))), { node: m, property: 'state', code: 'SYN-E027' });
        }
        const time = Date.parse(m.at);
        if (!Number.isNaN(time) && !Number.isNaN(until) && time > until) {
            accept('error', `${m.state} at ${m.at} lies after the snapshot (${snapshot}): at the instant the data is observed it has not happened yet.`, { node: m, property: 'at', code: 'SYN-E027' });
        }
        if (previous && !Number.isNaN(time) && time < previous.time) {
            accept('error', `${m.state} at ${m.at} comes before ${previous.state} at ${previous.at}: a history's instants never go back.`, { node: m, property: 'at', code: 'SYN-E027' });
        }
        // after an unknown state, the next transition is not a second mistake
        if (lost) {
            lost = false;
            if (!Number.isNaN(time)) previous = { state: m.state, time, at: m.at };
            return;
        }
        const from = i === 0 ? '[*]' : h.moves[i - 1].state;
        const joining = transitions.filter(t => t.source === from && t.target === m.state);
        const arrow = `${from} --> ${m.state}`;
        if (!joining.length) {
            accept('error', i === 0 ? `${m.state} is not where ${machine.name} starts: no transition [*] --> ${m.state}.` : `No transition of ${machine.name} joins ${arrow}.`, { node: m, property: 'state', code: 'SYN-E027' });
        } else if (m.operation !== undefined) {
            if (!joining.some(t => t.trigger === m.operation)) {
                accept('error', `on "${m.operation}": ${arrow} is taken on ${joining.map(t => `"${t.trigger}"`).join(' or ')}.`, { node: m, property: 'operation', code: 'SYN-E027' });
            }
        } else if (joining.length > 1) {
            accept('error', `${arrow} is joined by ${joining.length} transitions (${joining.map(t => `"${t.trigger}"`).join(', ')}): say which one with on "…".`, { node: m, property: 'state', code: 'SYN-E027' });
        }
        if (!Number.isNaN(time)) previous = { state: m.state, time, at: m.at };
    });
}

/** A pin against the populations (SYN-E028): a count below its pins, a pin of a per row source without in, more pins in one owner than its range. */
export function checkPinsAgainstPopulations(index: DomainAstIndex, s: ast.ScenarioDef, accept: ValidationAcceptor): void {
    const pins = s.pins?.pins ?? [];
    if (!pins.length) return;
    const populations = new Map<string, ast.PopulationDecl>();
    for (const p of s.populations?.populations ?? []) if (p.entity?.ref) populations.set(p.entity.$refText, p);
    const free = new Map<string, number>();
    const owned = new Map<string, ast.PinDecl[]>();
    for (const p of pins) {
        const cls = p.entity?.$refText;
        if (!cls) continue;
        const pop = populations.get(cls);
        if (p.owner === undefined) {
            free.set(cls, (free.get(cls) ?? 0) + 1);
            const parent = pop?.parent?.ref;
            if (pop?.parent && parent && !holdsCollectionOf(index, parent, cls)) {
                // the parent holds no collection of it: the pin is placed by its own reference back to its parent
                const back = p.entries.filter(ast.isPinLink).some(l => referenceTarget(index, l.slot?.ref)?.target === parent.name && !l.many && l.targets[0] !== 'none');
                if (!back) {
                    const via = index.membersOf(p.entity?.ref).find(m => referenceTarget(index, m)?.target === parent.name);
                    accept('error', `${cls} rows are drawn per ${parent.name}, which holds no collection of them: place ${p.key} by its link ${nameOf(via) ?? '<reference>'} -> <a pin of ${parent.name}>.`, { node: p, property: 'entity', code: 'SYN-E028' });
                }
            } else if (pop?.parent) accept('error', `${cls} rows are drawn per ${pop.parent.$refText}: say which one ${p.key} belongs to with in <pin>.<collection>.`, { node: p, property: 'entity', code: 'SYN-E028' });
        } else {
            const k = `${cls}\u0000${p.owner}`;
            owned.set(k, [...(owned.get(k) ?? []), p]);
        }
    }
    for (const [cls, n] of free) {
        const pop = populations.get(cls);
        if (pop?.count !== undefined && n > Number(pop.count)) {
            accept('error', `${cls} count ${pop.count} is below its ${n} pins: a pin is one of the rows its population counts.`, { node: pop, property: 'count', code: 'SYN-E028' });
        }
    }
    for (const [k, list] of owned) {
        const [cls] = k.split('\u0000');
        const pop = populations.get(cls);
        const max = pop?.exactly ?? (pop?.range ? pop.range.split('..')[1] : undefined);
        if (max !== undefined && !/[nN]/.test(max) && list.length > Number(max)) {
            accept('error', `${list.length} ${cls} pins in ${list[0].owner}, and ${cls} per ${pop!.parent?.$refText} allows ${max} at most.`, { node: list[Number(max)], property: 'owner', code: 'SYN-E028' });
        }
    }
}

/** Does `parent` hold a collection of `child`: a `1..N` reference, a field typed as a collection of it, or an aggregate's child entities? */
function holdsCollectionOf(index: DomainAstIndex, parent: AstNode, child: string): boolean {
    if (ast.isAggregateDef(parent) && parent.entities?.entities.includes(child)) return true;
    return index.membersOf(parent).some(m => collectionHolds(index, m) === child);
}

// ---------------------------------------------------------------------------
// Copies
// ---------------------------------------------------------------------------

const contextOf = (n: AstNode | undefined) => (n ? AstUtils.getContainerOfType(n, ast.isContextDef)?.name : undefined);

export function checkCopies(index: DomainAstIndex, s: ast.ScenarioDef, accept: ValidationAcceptor): void {
    const copies = s.copies?.copies ?? [];
    if (!copies.length) return;
    const populations = new Set((s.populations?.populations ?? []).map(p => p.entity?.$refText));
    for (const c of copies) checkCopy(index, c, populations, accept);

    // copies that copy each other in a cycle
    const next = new Map<string, string[]>();
    for (const c of copies) {
        const from = sourceName(c);
        if (c.target && from) next.set(c.target.$refText, [...(next.get(c.target.$refText) ?? []), from]);
    }
    for (const c of copies) {
        const start = c.target?.$refText;
        if (!start) continue;
        const seen = new Set<string>();
        const todo = [...(next.get(start) ?? [])];
        while (todo.length) {
            const n = todo.pop()!;
            if (n === start) {
                accept('error', `${start} is copied from what copies it: copies that copy each other in a cycle have no first one.`, { node: c, property: 'target', code: 'SYN-E029' });
                break;
            }
            if (seen.has(n)) continue;
            seen.add(n);
            todo.push(...(next.get(n) ?? []));
        }
    }
}

function checkCopy(index: DomainAstIndex, c: ast.CopyDecl, populations: Set<string | undefined>, accept: ValidationAcceptor): void {
    const target = c.target?.ref;
    if (!target) return;
    const t = target.name;
    const at = (property: 'after' | 'refresh' | 'source' | 'target') => ({ node: c, property, code: 'SYN-E029' }) as const;
    // what the model's read-only entity says of its projection: its source entity, its map, its refresh
    const modelSource = modelSourceOf(c);
    const model = ast.isReadOnlyEntityDef(target) ? target : undefined;
    const named = model?.sourcedFrom?.entity !== undefined ? `${model.sourcedFrom.source}.${model.sourcedFrom.entity}` : undefined;
    if (c.source === undefined && !modelSource) {
        return void accept('error', `${t} from <Entity>: say which entity ${t} copies${model ? `, or let the model say it, sourced-from <Context>.<Entity> on ${t}` : ''}.`, at('target'));
    }
    if (c.source?.ref && modelSource && c.source.ref !== modelSource) {
        accept('error', `${t} copies ${named} in the model, not ${c.source.ref.name}: write from ${modelSource.name}, or leave from out.`, at('source'));
    }
    const source = c.source?.ref ?? modelSource;
    if (!source) return;
    const modelRefresh = model?.syncedVia?.onChange ? 'on change' : model?.syncedVia?.schedule !== undefined ? `every "${model.syncedVia.schedule}"` : undefined;
    if (c.refresh && modelRefresh) {
        accept('error', `The model refreshes ${t} ${modelRefresh}: the copy keeps its drift, and the schedule is the model's.`, at('refresh'));
    }
    /** The source field the model gives a slot: its map's, else the field of its name, once the model names the source entity. */
    const mapped = (slot: string): string | undefined => {
        if (!model || !modelSource) return undefined;
        const entry = model.sourcedFrom?.map.find(m => m.slot === slot);
        if (entry) return entry.field;
        return index.membersOf(modelSource).some(m => (m as { name?: string }).name === slot) ? slot : undefined;
    };
    if (c.refresh && c.after) accept('error', `${t} from ${source.name} is refreshed and typed again after a delay: a copy is a projection (refreshed …) or a re-entry (after …), not both.`, at('after'));
    if (!ast.isEntityDef(source) && !ast.isAggregateDef(source)) accept('error', `${source.name} is not an entity or an aggregate: a copy copies the rows of one.`, at('source'));
    if (populations.has(t)) accept('error', `${t} has a population and is the target of a copy: its rows are the copies, one per source row the copy selects.`, at('target'));
    if (c.refresh && c.after) {
        // said once above: the kind of copy is not known
    } else if (ast.isReadOnlyEntityDef(target)) {
        const sync = target.syncedVia?.pattern;
        const from = String(target.sourcedFrom?.source ?? '').split('.')[0];
        if (c.after) accept('error', `${t} is read-only: nobody types its rows again, so it takes no delay; a read-only entity is a projection (refreshed …).`, at('after'));
        if (sync === 'synchronous-query' && c.refresh) accept('error', `${t} is read by synchronous query: it keeps no copy, so it takes no schedule.`, at('refresh'));
        if (sync !== 'synchronous-query' && !c.refresh && !c.after && !modelRefresh) {
            accept('warning', `${t} is a projection without a schedule: it is copied at each change of ${source.name}, with no lag. Say when it runs with refreshed daily at hh:mm or refreshed every <duration>.`, { node: c, property: 'target', code: 'SYN-W019' });
        }
        if (from && contextOf(source) !== undefined && contextOf(source) !== from) {
            accept('error', `${t} is sourced from ${from}, and ${source.name} belongs to ${contextOf(source)}: a projection copies an entity of the context it is sourced from.`, at('source'));
        }
    } else {
        if (c.refresh) accept('error', `${t} is not read-only: a row someone writes again is a re-entry (after …), not a projection (refreshed …).`, at('refresh'));
        if (contextOf(source) !== undefined && contextOf(source) === contextOf(target)) {
            accept('error', `${t} and ${source.name} belong to the same context (${contextOf(target)}): a copy mirrors the rows of another bounded context.`, at('source'));
        }
    }

    const listed = new Set<string>();
    for (const f of c.fields) {
        const field = f.steps[0]?.target?.ref;
        if (!field) continue;
        const name = f.steps[0].target!.$refText;
        if (listed.has(name)) accept('error', `${t}.${name} is copied twice.`, { node: f, property: 'steps', code: 'SYN-E029' });
        listed.add(name);
        if (ast.isReferenceDecl(field) || ast.isStateMachineDef(field)) {
            accept('error', `${t}.${name} is ${ast.isReferenceDecl(field) ? 'a reference' : 'a state machine'}: a copy writes fields.`, { node: f, property: 'steps', code: 'SYN-E029' });
            continue;
        }
        const leaf = index.leafOf(field);
        const rate = f.omitted ? f.rate : f.drift?.rate;
        if (rate) {
            const r = Number(rate.value) / (rate.percent ? 100 : 1);
            if (!(r > 0 && r <= 1)) accept('error', `A drift rate is above 0 and at most 100%; got ${rate.value}${rate.percent ? '%' : ''}.`, { node: f, property: f.omitted ? 'rate' : 'drift', code: 'SYN-E029' });
        }
        // a text or a number; a uuid is not text: one mistyped character and it is no uuid
        if (f.drift && !(leaf.kind === 'primitive' && (leaf.name === 'string' || NUMERIC_PRIMITIVES.has(leaf.name)))) {
            accept('error', `${f.drift.kind} varies a text or a number; ${t}.${name} is ${leaf.name}.`, { node: f, property: 'drift', code: 'SYN-E029' });
        }
        const given = mapped(name);
        if (!f.from && !f.omitted) {
            // `field drift` alone: the model says which source field
            if (given === undefined) {
                const drift = f.drift?.kind ?? 'retyped';
                accept('error', `${t}.${name} ${drift}: the model maps no source field to ${name}${named ? '' : ` (${t} names no source entity)`}; say which, ${name} = <path> ${drift}.`, { node: f, property: 'steps', code: 'SYN-E029' });
            }
            continue;
        }
        if (!f.from) continue;
        const written = f.from.steps.map(st => st.target?.$refText).join('.');
        if (given !== undefined && written !== given) {
            accept('error', `The model maps ${t}.${name} to ${named}.${given}, not ${written}: write ${name} = ${given}, or ${name}${f.drift ? ` ${f.drift.kind}` : ''} alone.`, { node: f, property: 'from', code: 'SYN-E029' });
        }
        const nodes = f.from.steps.map(st => st.target?.ref);
        if (nodes.some(n => !n)) continue;
        const crossed = nodes.slice(0, -1).filter(n => referenceTarget(index, n) !== undefined || ast.isReferenceDecl(n)).length;
        const last = nodes[nodes.length - 1]!;
        const fromText = f.from.steps.map(st => st.target?.$refText).join('.');
        if (crossed > 1) accept('error', `${fromText} crosses ${crossed} references: a copied field is read on the source row or through one reference of it.`, { node: f, property: 'from', code: 'SYN-E029' });
        if (ast.isReferenceDecl(last) || ast.isStateMachineDef(last) || referenceTarget(index, last)) {
            accept('error', `${fromText} is ${ast.isStateMachineDef(last) ? 'a state machine' : 'a reference'}: a copy reads a field or a member of a value.`, { node: f, property: 'from', code: 'SYN-E029' });
            continue;
        }
        const sourceLeaf = index.leafOf(last);
        if (!holds(leaf, sourceLeaf)) accept('error', `${t}.${name} is ${leaf.name} and cannot hold ${fromText}, which is ${sourceLeaf.name}.`, { node: f, property: 'from', code: 'SYN-E029' });
    }
    if (c.where) checkCopyWhere(index, c, c.where, accept);
}

/** The entity a copy copies: its `from`, else the source entity its target names in the model. */
function sourceName(c: ast.CopyDecl): string | undefined {
    return c.source?.$refText ?? modelSourceOf(c)?.name;
}

/** Can a field of type `target` hold a value of type `source`? The same type, a number into a number, anything simple into a text. */
function holds(target: LeafType, source: LeafType): boolean {
    if (target.kind === 'unknown' || source.kind === 'unknown') return true;
    if (target.kind === 'primitive' && source.kind === 'primitive') {
        if (target.name === source.name) return true;
        if (NUMERIC_PRIMITIVES.has(target.name) && NUMERIC_PRIMITIVES.has(source.name)) return target.name === 'decimal' || !['decimal'].includes(source.name);
        if (target.name === 'string') return true;
        if (target.name === 'datetime' && source.name === 'date') return true;
        return false;
    }
    if (target.kind === 'primitive' && target.name === 'string' && source.kind === 'enum') return true;
    return target.kind === source.kind && target.name === source.name;
}

function checkCopyWhere(index: DomainAstIndex, c: ast.CopyDecl, e: ast.CopyWhere, accept: ValidationAcceptor): void {
    if (ast.isCopyBinary(e)) {
        checkCopyWhere(index, c, e.left, accept);
        checkCopyWhere(index, c, e.right, accept);
        return;
    }
    if (ast.isCopyNot(e)) return void checkCopyWhere(index, c, e.operand, accept);
    if (!ast.isCopyCondition(e)) return;
    const nodes = e.path.steps.map(st => st.target?.ref);
    if (nodes.some(n => !n)) return;
    const text = e.path.steps.map(st => st.target?.$refText).join('.');
    const leaf = index.leafOf(nodes[nodes.length - 1]!);
    const at = { node: e, property: 'path' as const, code: 'SYN-E029' };
    if (leaf.kind === 'enum') {
        const members = ast.isEnumDef(leaf.def) ? leaf.def.values.map(m => m.name) : [];
        if (e.member === undefined) accept('error', `where ${text}: compare the ${leaf.name} with one of its members (${text} = member).`, at);
        else if (!members.includes(e.member)) accept('error', end(hinted(`where ${text} = ${e.member}: ${e.member} is not a member of ${leaf.name}`, closest(e.member, members))), { node: e, property: 'member', code: 'SYN-E029' });
    } else if (!(leaf.kind === 'primitive' && leaf.name === 'boolean')) {
        accept('error', `where ${text}: a condition reads an enum or a boolean of the source row; ${text} is ${leaf.name}.`, at);
    } else if (e.member !== undefined) {
        accept('error', `where ${text} = ${e.member}: a boolean is compared with true or false.`, { node: e, property: 'member', code: 'SYN-E029' });
    }
}
