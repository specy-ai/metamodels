/**
 * The name of an aggregate's owned collection that no reference names
 * (`entities { BundleItem }` and nothing else): GENERATION-METAMODEL.md,
 * Individual, "the name the model's own expressions use for it when there is
 * one, else the child entity's name with a lower-case initial".
 *
 * The same steps as synthy's `ownedCollectionName` (src/edits/slots.ts), on the
 * same document, the domain model as `specy-domain parse` writes it, so the
 * parser and the generator agree on the slot a pin names (`in deskSet.bundleItem`):
 *
 * 1. a collection the owner's expressions quantify over (`every a in
 *    affiliations { a.licence … }`): the child whose members it reads, else the
 *    child it names in the plural;
 * 2. else a word of the expressions that is the child's name or its plural;
 * 3. else the child's name with a lower-case initial (the child's name itself
 *    when that word is a slot of the owner already).
 */
import type * as ast from '../generated/ast.js';
import { normalizeDomain } from '../cli/domain-model.js';

type Rec = Record<string, any>;

const isPlain = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const lowerFirst = (s: string) => (s.length > 0 ? s[0].toLowerCase() + s.slice(1) : s);

function singulars(word: string): Set<string> {
    const w = word.toLowerCase();
    const out = new Set([w]);
    if (w.endsWith('ies')) out.add(`${w.slice(0, -3)}y`);
    if (w.endsWith('aux')) out.add(`${w.slice(0, -3)}al`);
    if (w.endsWith('eaux')) out.add(w.slice(0, -1));
    if (w.endsWith('es')) out.add(w.slice(0, -2));
    if (w.endsWith('s') || w.endsWith('x')) out.add(w.slice(0, -1));
    return out;
}

/** The plurals a collection of `base` may be named by: s, es, y → ies. */
export function pluralsOf(base: string): string[] {
    return [`${base}s`, `${base}es`, ...(/y$/.test(base) ? [`${base.slice(0, -1)}ies`] : [])];
}

/**
 * The names an aggregate's unnamed collection of `child` may go by in the
 * model's expressions: the child's name with a lower-case initial or not, and
 * their plurals. The one spelling rule of the derived name: step 3 below, and
 * the validator's advisory on a name a rule reads (OPS-W13).
 */
export function derivedCollectionNames(child: string): string[] {
    return [...new Set([lowerFirst(child), child].flatMap(base => [base, ...pluralsOf(base)]))];
}

const wordsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/).filter(Boolean);

/** Do two names say the same words, each in its singular or its plural? */
function sameWords(a: string, b: string): boolean {
    const x = wordsOf(a);
    const y = wordsOf(b);
    if (!x.length || x.length !== y.length) return false;
    return x.every((w, i) => {
        const sx = singulars(w);
        return [...singulars(y[i])].some(v => sx.has(v));
    });
}

/** The entities and module invariants of a normalized model, as synthy's index collects them. */
class ModelIndex {
    readonly entities = new Map<string, Rec>();
    readonly moduleInvariants: Rec[] = [];
    private readonly names = new Map<string, Map<string, string>>();

    constructor(model: Rec) {
        const groups = (g: Rec | undefined) => {
            for (const list of Object.values(g ?? {})) {
                for (const c of Array.isArray(list) ? list : []) {
                    if (!isPlain(c) || typeof c.name !== 'string') continue;
                    if (c.kind === 'entity' || c.kind === 'read-only-entity' || c.kind === 'aggregate') this.entities.set(c.name, c);
                    else if (c.kind === 'invariant') this.moduleInvariants.push(c);
                }
            }
        };
        const modules = (ms: Rec[] | undefined) => (ms ?? []).forEach(m => groups(m.definitions));
        for (const org of model.organizations ?? []) {
            for (const ctx of org.contexts ?? []) {
                groups(ctx.definitions);
                modules(ctx.modules);
            }
            modules(org.modules);
            groups(org.definitions);
        }
        for (const ctx of model.contexts ?? []) {
            groups(ctx.definitions);
            modules(ctx.modules);
        }
        modules(model.modules);
        groups(model.definitions);
    }

    private invariantExpressions(c: Rec): unknown[] {
        const own = (c.invariants ?? []).map((i: Rec) => i.expression);
        const scoped = this.moduleInvariants.filter(m => String(m.on ?? '').split('.')[0] === c.name).map(m => m.must ?? {});
        return [...own, ...scoped];
    }

    /** Child entity -> the name of its unnamed collection in `owner`. */
    unnamedCollections(owner: Rec): Map<string, string> {
        const hit = this.names.get(owner.name);
        if (hit) return hit;
        const out = new Map<string, string>();
        this.names.set(owner.name, out);
        const elementOf = (raw: unknown) => /^(?:list|set)<(.+)>$/.exec(String(raw ?? '').trim())?.[1];
        const taken = new Set([owner.identity?.name, ...(owner.fields ?? []).map((f: Rec) => f.name), ...(owner.references ?? []).map((r: Rec) => r.name)].filter((x): x is string => !!x));
        const named = new Set([
            ...(owner.references ?? []).map((r: Rec) => r.target),
            ...(owner.fields ?? []).map((f: Rec) => elementOf(f.type)).filter((e: string | undefined): e is string => !!e && this.entities.has(e)),
        ]);
        const children: string[] = (owner.entities ?? []).filter((c: string) => this.entities.has(c) && !named.has(c));
        const words = new Set<string>();
        const collections = new Map<string, Set<string>>();
        const visit = (v: unknown): void => {
            if (typeof v === 'string') for (const w of v.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) words.add(w);
            else if (Array.isArray(v)) v.forEach(visit);
            else if (isPlain(v)) {
                if ((v.kind === 'exists' || v.kind === 'every' || v.kind === 'forall') && typeof v.collection === 'string' && typeof v.variable === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.collection)) {
                    const members = collections.get(v.collection) ?? new Set<string>();
                    collections.set(v.collection, members);
                    const prefix = `${v.variable}.`;
                    const read = (x: unknown): void => {
                        if (typeof x === 'string') {
                            if (x.startsWith(prefix)) members.add(x.slice(prefix.length).split('.')[0]);
                        } else if (Array.isArray(x)) x.forEach(read);
                        else if (isPlain(x)) Object.values(x).forEach(read);
                    };
                    read([v.predicate, v.body]);
                }
                Object.values(v).forEach(visit);
            }
        };
        visit([this.invariantExpressions(owner), owner.operations, owner.stateMachines]);
        const slotsOfChild = (c: string) => {
            const m = this.entities.get(c)!;
            return new Set([m.identity?.name, ...(m.fields ?? []).map((f: Rec) => f.name), ...(m.references ?? []).map((r: Rec) => r.name)].filter((x): x is string => !!x));
        };
        for (const [name, members] of collections) {
            if (taken.has(name) || [...out.values()].includes(name)) continue;
            const free = children.filter(c => !out.has(c));
            const reading = members.size ? free.filter(c => [...members].every(m => slotsOfChild(c).has(m))) : [];
            const saying = free.filter(c => sameWords(name, c));
            const child = reading.length === 1 ? reading[0] : saying.length === 1 ? saying[0] : reading.find(c => saying.includes(c));
            if (child) out.set(child, name);
        }
        for (const child of children) {
            if (out.has(child)) continue;
            const base = lowerFirst(child);
            const used = [...pluralsOf(base), base].find(n => words.has(n) && !taken.has(n) && ![...out.values()].includes(n));
            out.set(child, used ?? (taken.has(base) ? child : base));
        }
        return out;
    }
}

const indexes = new WeakMap<ast.DomainFile, ModelIndex>();

function indexOf(file: ast.DomainFile): ModelIndex {
    let idx = indexes.get(file);
    if (!idx) indexes.set(file, (idx = new ModelIndex(normalizeDomain(file) as unknown as Rec)));
    return idx;
}

/** The child entity an unnamed collection `slot` of `owner` holds, if `slot` is the name of one. */
export function unnamedCollectionHolds(file: ast.DomainFile, owner: string, slot: string): string | undefined {
    const idx = indexOf(file);
    const o = idx.entities.get(owner);
    if (!o) return undefined;
    for (const [child, name] of idx.unnamedCollections(o)) if (name === slot) return child;
    return undefined;
}
