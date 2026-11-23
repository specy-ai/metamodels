/**
 * A run exported as acceptance tests (ACCEPTANCE-METAMODEL.md): given, when, then, read
 * from a generation's exact steps. A pure function of the generation (and, when given,
 * the parsed model, to leave out the command identities the model draws): no file
 * system, no interpreter. `specy tests` wraps it; the browser bundle exposes it.
 *
 * - given: the state just before the first step, rebuilt by undoing the steps after
 *   it (GENERATION-METAMODEL.md, Log: State as of a step), restricted to what the
 *   steps and their causes read (their `reads`, when every step records them), or to
 *   the neighbourhood of what they touch, or the whole state; the slots a later inexact step may have
 *   set, not known; and what each stub the steps call answered (`answers`);
 * - when: a command a reader invoked (or the agenda issued, or the generator ran
 *   with its arguments), or an event that arrived or fell due;
 * - then: what the model decided, from the exact step, with a drawn identity bound
 *   by name, an instant the given does not hold relative to the step's clock, and a
 *   default stub's value not asserted.
 *
 * Only exact steps that record their arguments are exported; the others are named and
 * passed over. A caller that holds the state as of a step (`stateAt`) may give it, for
 * speed: the document is the same with it or without it.
 */
import { isAcceptanceFileName } from './document.js';
import { ACCEPTANCE_SCHEMA } from '../../cli/version.js';

type Json = unknown;
type Obj = Record<string, unknown>;

export interface AcceptanceProblem {
    severity: 'error' | 'warning';
    message: string;
    /** The generation's step it is about. */
    step?: number;
}

export interface AcceptanceOptions {
    /** The first step exported. Default: the step after a fork's point, else the first step a reader added, else 1. */
    from?: number;
    /** The last step exported. Default: the last step. */
    to?: number;
    /** One test whose steps follow on, instead of one test per step. */
    sequence?: boolean;
    /** The given holds the whole state, not only what the steps read or touch. */
    wholeState?: boolean;
    /** The parsed model: a command identity it declares that names no instance is left out of a when (it is drawn). */
    model?: Obj;
    /** The state as of step k (after it; 0 before the first step), when the caller holds it: for speed only, the document is the same without it. */
    stateAt?: (k: number) => { individuals: Obj[] };
    /** A file the generation names (its model, a stub), relative to the generation's folder, as the document names it. */
    relocate?: (file: string) => string;
    /** The document's name. Default: the generation's, with the steps. */
    name?: string;
    /** `source.generation`: the generation's file as the document names it. Default: its name. */
    generationFile?: string;
    /** `source.sha256`: the generation file's digest. */
    generationSha256?: string;
}

export interface AcceptanceResult {
    /** The document; undefined when a problem is an error. */
    document?: Obj;
    problems: AcceptanceProblem[];
}

const isObject = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const isIndividual = (v: unknown): v is Obj => isObject(v) && typeof v.$entity === 'string' && (typeof v.$id === 'string' || typeof v.$id === 'number');
const isRef = (v: unknown): v is Obj => isObject(v) && typeof v.$ref === 'string' && (typeof v.id === 'string' || typeof v.id === 'number');
const keyOf = (entity: unknown, id: unknown) => `${String(entity)}\u0000${String(id)}`;
const refKey = (r: Obj) => keyOf(r.$ref, r.id);
const indKey = (i: Obj) => keyOf(i.$entity, i.$id);

// ---------------------------------------------------------------------------
// Instances, slot paths, and the state as of a step
// ---------------------------------------------------------------------------

interface Located {
    ind: Obj;
    root: Obj;
    /** The list that holds it: the individuals for a root, its owner's collection for an owned one. */
    list: unknown[];
}

/** Every instance of a state, owned ones inside their owner, by key. */
function locate(individuals: Obj[]): Map<string, Located> {
    const out = new Map<string, Located>();
    const walk = (v: unknown, root: Obj) => {
        if (Array.isArray(v)) {
            for (const x of v) {
                if (isIndividual(x)) {
                    out.set(indKey(x), { ind: x, root, list: v });
                    walk(x, root);
                } else walk(x, root);
            }
        } else if (isObject(v)) {
            for (const [k, x] of Object.entries(v)) if (!k.startsWith('$')) walk(x, root);
        }
    };
    for (const ind of individuals) {
        if (!isIndividual(ind)) continue;
        out.set(indKey(ind), { ind, root: ind, list: individuals });
        walk(ind, ind);
    }
    return out;
}

/** A slot path (Convention): names joined by dots, positions in brackets counted from 1. */
function segments(path: string): (string | number)[] {
    const out: (string | number)[] = [];
    for (const part of path.split('.')) {
        const m = /^([^[\]]*)((?:\[\d+\])*)$/.exec(part);
        if (!m) return [];
        if (m[1]) out.push(m[1]);
        for (const p of m[2].matchAll(/\[(\d+)\]/g)) out.push(Number(p[1]) - 1);
    }
    return out;
}

function setPath(target: Obj, path: string, value: unknown, remove: boolean): void {
    const segs = segments(path);
    if (!segs.length) return;
    let cur: unknown = target;
    for (const s of segs.slice(0, -1)) {
        const next = (cur as Record<string | number, unknown>)[s];
        if (next === undefined || next === null || typeof next !== 'object') return;
        cur = next;
    }
    const last = segs[segs.length - 1];
    const holder = cur as Record<string | number, unknown>;
    if (remove) {
        if (Array.isArray(holder) && typeof last === 'number') holder.splice(last, 1);
        else delete holder[last];
    } else holder[last] = clone(value);
}

/** A step's transitions, each with the instance it is about. */
function transitionsOf(s: Obj): { about: Obj; machine: string; from: unknown; to: unknown }[] {
    const list = Array.isArray(s.transitions) ? (s.transitions as Obj[]) : isObject(s.transition) ? [s.transition] : [];
    return list.flatMap(t => {
        const about = isRef(t.about) ? t.about : isRef(s.about) ? s.about : undefined;
        return about && typeof t.machine === 'string' ? [{ about, machine: t.machine, from: t.from, to: t.to }] : [];
    });
}

/** The slot that holds a machine's state on an instance: the model's, else a `status` or `state` slot, else the one slot holding the state reached. */
type StateField = (about: Obj, machine: string, to: unknown, ind: Obj | undefined) => string | undefined;
function stateFieldResolver(m: ReturnType<typeof modelIndex> | undefined): StateField {
    return (about, machine, to, ind) => {
        const known = m?.stateFieldOf(String(about.$ref), machine);
        if (known) return known;
        if (!ind) return undefined;
        for (const n of ['status', 'state']) if (n in ind) return n;
        const holding = Object.keys(ind).filter(k => !k.startsWith('$') && ind[k] === to);
        return holding.length === 1 ? holding[0] : undefined;
    };
}

/**
 * The state just before step k: the individuals, the steps from the last back to k
 * undone (a change puts back its from, a transition its from state when no change
 * repeats it, a created instance does not exist yet, a removed one exists again as the
 * step holds it).
 */
function stateBefore(generation: Obj, k: number, stateField: StateField): Obj[] {
    const individuals = clone((Array.isArray(generation.individuals) ? generation.individuals : []) as Obj[]);
    const log = (Array.isArray(generation.log) ? generation.log : []) as Obj[];
    for (let i = log.length - 1; i >= 0; i--) {
        const s = log[i];
        if (typeof s.step !== 'number' || s.step < k) break;
        const index = locate(individuals);
        const exact = s.exact !== false;
        const changes = (Array.isArray(s.changes) ? s.changes : []) as Obj[];
        for (const c of [...changes].reverse()) {
            if (!isRef(c.target) || typeof c.path !== 'string') continue;
            const at = index.get(refKey(c.target));
            if (!at) continue;
            if ('from' in c) setPath(at.ind, c.path, c.from, false);
            else if (exact) setPath(at.ind, c.path, undefined, true);
        }
        // a transition its changes do not repeat: its from is the state field's value before it
        for (const t of transitionsOf(s).reverse()) {
            if (t.from === '[*]' || typeof t.from !== 'string') continue;
            const at = index.get(refKey(t.about));
            const field = stateField(t.about, t.machine, t.to, at?.ind);
            if (!at || !field || changes.some(c => isRef(c.target) && refKey(c.target) === refKey(t.about) && String(c.path).split(/[.[]/)[0] === field)) continue;
            at.ind[field] = t.from;
        }
        for (const r of [...((Array.isArray(s.created) ? s.created : []) as Obj[])].reverse()) {
            if (!isRef(r)) continue;
            const at = locate(individuals).get(refKey(r));
            if (!at) continue;
            const j = at.list.indexOf(at.ind);
            if (j >= 0) at.list.splice(j, 1);
        }
        for (const r of (Array.isArray(s.removed) ? s.removed : []) as Obj[]) if (isIndividual(r)) individuals.push(clone(r));
    }
    return individuals;
}

/** What an operation may set, read from the model: its `sets`, the state fields of its transitions, and what each operation or service it calls sets. */
interface Assigns {
    /** The class it acts on. */
    cls: string;
    field: string;
    /** On the instance the step is about; otherwise on every instance of the class, the log not saying which. */
    about: boolean;
}

/** The model's classes, operations and services, as the assignments of an operation need them. */
function modelIndex(model: Obj) {
    const classes = new Map<string, Obj>();
    const services = new Map<string, Obj>();
    const enums = new Map<string, string[]>();
    const walk = (v: unknown) => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (isObject(v)) {
            if ((v.kind === 'entity' || v.kind === 'aggregate') && typeof v.name === 'string' && !classes.has(v.name)) classes.set(v.name, v);
            else if (typeof v.kind === 'string' && v.kind.endsWith('-service') && typeof v.name === 'string' && !services.has(v.name)) services.set(v.name, v);
            else if (v.kind === 'enum' && typeof v.name === 'string') enums.set(v.name, ((Array.isArray(v.values) ? v.values : []) as unknown[]).map(x => (isObject(x) ? String(x.name) : String(x))));
            for (const x of Object.values(v)) walk(x);
        }
    };
    walk(model);
    const opsOf = (owner: Obj | undefined) => ((Array.isArray(owner?.operations) ? owner!.operations : []) as Obj[]);
    /** The field that holds a machine's state: the one typed by an enum of its states. */
    const stateField = (cls: Obj, machine: Obj): string | undefined => {
        const states = ((Array.isArray(machine.states) ? machine.states : []) as Obj[]).map(s => String(s.name));
        const fields = (Array.isArray(cls.fields) ? cls.fields : []) as Obj[];
        const typed = fields.find(f => {
            const values = enums.get(String(f.type).split(/[\s<]/)[0]);
            return values && states.every(s => values.includes(s));
        });
        return typed ? String(typed.name) : fields.find(f => f.name === 'status' || f.name === 'state')?.name as string | undefined;
    };
    /** An operation by the name or label a step or a call gives it, on a class, a service, or anywhere that handles a command of that name. */
    const operation = (owner: string | undefined, name: string): { op: Obj; cls?: string } | undefined => {
        if (owner && classes.has(owner)) {
            const op = opsOf(classes.get(owner)).find(o => o.name === name || (isObject(o.trigger) && o.trigger.command === name) || o.on === name);
            if (op) return { op, cls: owner };
        }
        if (owner && services.has(owner)) {
            const op = opsOf(services.get(owner)).find(o => o.name === name);
            if (op) return { op };
        }
        for (const [c, def] of classes) {
            const op = opsOf(def).find(o => (isObject(o.trigger) && o.trigger.command === name) || o.on === name);
            if (op) return { op, cls: c };
        }
        return undefined;
    };
    /** What an operation may set, the calls it makes followed (once each). */
    const assigns = (op: Obj, cls: string | undefined, top: boolean, seen: Set<Obj>, out: Assigns[]): Assigns[] => {
        if (seen.has(op)) return out;
        seen.add(op);
        if (cls) {
            const def = classes.get(cls)!;
            for (const m of (Array.isArray(def.stateMachines) ? def.stateMachines : []) as Obj[]) {
                const takes = ((Array.isArray(m.transitions) ? m.transitions : []) as Obj[]).some(t => t.on === op.name);
                const field = takes ? stateField(def, m) : undefined;
                if (field) out.push({ cls, field, about: top });
            }
        }
        const visit = (v: unknown) => {
            if (Array.isArray(v)) v.forEach(visit);
            else if (isObject(v)) {
                if (v.kind === 'sets') {
                    const type = typeof v.type === 'string' ? v.type : cls;
                    for (const a of (Array.isArray(v.assignments) ? v.assignments : []) as Obj[]) {
                        if (type && typeof a.field === 'string') out.push({ cls: type, field: String(a.field).split(/[.[]/)[0], about: top && type === cls });
                    }
                }
                const called = v.kind === 'serviceCall' && typeof v.path === 'string' ? v.path : v.kind === 'call' && isObject(v.path) && typeof v.path.path === 'string' ? v.path.path : undefined;
                if (called && called.includes('.')) {
                    const dot = called.lastIndexOf('.');
                    const target = operation(called.slice(0, dot), called.slice(dot + 1));
                    if (target) assigns(target.op, target.cls, false, seen, out);
                }
                for (const x of Object.values(v)) visit(x);
            }
        };
        visit(op.detail);
        return out;
    };
    /** The field that holds a machine's state, on a class. */
    const stateFieldOf = (cls: string, machine: string): string | undefined => {
        const def = classes.get(cls);
        const m = ((Array.isArray(def?.stateMachines) ? def!.stateMachines : []) as Obj[]).find(x => x.name === machine);
        return def && m ? stateField(def, m) : undefined;
    };
    return { operation, assigns, stateFieldOf };
}

/**
 * The slots whose value just before step k is not known: those an inexact step from k
 * on may have set without recording it, as a fork at that point names them. With the
 * model: what its operation may set (its `sets`, the state fields of its transitions,
 * and what each operation or service it calls sets), on the instance it is about, or on
 * every instance of the class when the log does not say which. Without it: every slot of
 * the instance it is about. A change it lists with its from is known; one without, not.
 */
function notKnownBefore(generation: Obj, k: number, before: Obj[], m: ReturnType<typeof modelIndex> | undefined, stateField: StateField): { target: Obj; path: string }[] {
    const log = (Array.isArray(generation.log) ? generation.log : []) as Obj[];
    const index = locate(before);
    const out = new Map<string, { target: Obj; path: string }>();
    const refOf = (r: Obj) => ({ $ref: r.$ref, id: r.id, ...(typeof r.$context === 'string' ? { $context: r.$context } : {}) });
    for (const s of log) {
        if (typeof s.step !== 'number' || s.step < k || s.exact !== false) continue;
        const changes = (Array.isArray(s.changes) ? s.changes : []) as Obj[];
        const listed = new Set(changes.filter(c => isRef(c.target) && 'from' in c).map(c => `${refKey(c.target as Obj)}\u0000${String(c.path).split(/[.[]/)[0]}`));
        // a transition it logs is a change listed with its value before: the state field stays known
        for (const t of transitionsOf(s)) {
            const field = stateField(t.about, t.machine, t.to, index.get(refKey(t.about))?.ind);
            if (field && t.from !== '[*]') listed.add(`${refKey(t.about)}\u0000${field}`);
        }
        const add = (r: Obj, path: string) => {
            const key = `${refKey(r)}\u0000${path}`;
            if (!listed.has(key) && index.has(refKey(r))) out.set(key, { target: refOf(r), path });
        };
        for (const c of changes) if (isRef(c.target) && typeof c.path === 'string' && !('from' in c)) add(c.target, c.path);
        const created = new Set(((Array.isArray(s.created) ? s.created : []) as Obj[]).filter(isRef).map(refKey));
        const about = isRef(s.about) && !created.has(refKey(s.about)) ? s.about : undefined;
        const found = m && typeof s.operation === 'string' ? m.operation(isRef(s.about) ? String(s.about.$ref) : undefined, s.operation) : undefined;
        if (m && found) {
            for (const a of m.assigns(found.op, found.cls, true, new Set(), [])) {
                if (a.about) {
                    if (about) add(about, a.field);
                } else {
                    for (const at of index.values()) if (at.ind.$entity === a.cls && !created.has(indKey(at.ind))) add({ $ref: at.ind.$entity, id: at.ind.$id, ...(typeof at.ind.$context === 'string' ? { $context: at.ind.$context } : {}) }, a.field);
                }
            }
        } else if (about) {
            const at = index.get(refKey(about));
            for (const slot of Object.keys(at?.ind ?? {})) if (!slot.startsWith('$')) add(about, slot);
        }
    }
    return [...out.values()];
}

// ---------------------------------------------------------------------------
// What a step reads and touches
// ---------------------------------------------------------------------------

/** The roots a value names: references, and strings that are an instance's identity. */
function namedRoots(v: unknown, index: Map<string, Located>, ids: Map<string, string[]>, out: Set<Obj>): void {
    if (isRef(v)) {
        const at = index.get(refKey(v));
        if (at) out.add(at.root);
    } else if (typeof v === 'string' || typeof v === 'number') {
        for (const key of ids.get(String(v)) ?? []) {
            const at = index.get(key);
            if (at) out.add(at.root);
        }
    }
    if (Array.isArray(v)) for (const x of v) namedRoots(x, index, ids, out);
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) if (k !== '$id' && k !== '$entity') namedRoots(x, index, ids, out);
}

/** The roots a step touches: what it is about, its targets, what it names in its arguments, payloads and calls. */
function touched(steps: Obj[], index: Map<string, Located>, ids: Map<string, string[]>): Set<Obj> {
    const out = new Set<Obj>();
    for (const s of steps) {
        const { events, removed, ...rest } = s;
        namedRoots(rest, index, ids, out);
        for (const e of (Array.isArray(events) ? events : []) as Obj[]) namedRoots(e.payload, index, ids, out);
        // what it removed existed before it
        for (const r of (Array.isArray(removed) ? removed : []) as Obj[]) {
            const at = isIndividual(r) ? index.get(indKey(r)) : undefined;
            if (at) out.add(at.root);
        }
    }
    return out;
}

/** The given's individuals: the read set, the neighbourhood of what is touched, or all. */
function selectGiven(before: Obj[], steps: Obj[], wholeState: boolean): { individuals: Obj[]; complete: boolean } {
    if (wholeState) return { individuals: before, complete: true };
    const index = locate(before);
    const ids = new Map<string, string[]>();
    for (const [key, at] of index) ids.set(String(at.ind.$id), [...(ids.get(String(at.ind.$id)) ?? []), key]);
    const read = steps.every(s => Array.isArray(s.reads));
    // the read set: what the steps read, and nothing a value of theirs only names; the neighbourhood: what they touch, and around it
    const keep = read ? new Set<Obj>() : touched(steps, index, ids);
    if (read) {
        for (const s of steps) {
            for (const r of s.reads as Obj[]) {
                if (isRef(r)) {
                    const at = index.get(refKey(r));
                    if (at) keep.add(at.root);
                } else {
                    // a class read whole: every instance of it
                    const whole = (r as Obj).all;
                    const context = (r as Obj).$context;
                    if (typeof whole !== 'string') continue;
                    for (const at of index.values()) if (at.ind.$entity === whole && (context === undefined || at.ind.$context === context)) keep.add(at.root);
                }
            }
        }
    } else {
        // one hop: what the touched roots reference, and what references them
        const touchedKeys = new Set<string>();
        for (const [key, at] of index) if (keep.has(at.root)) touchedKeys.add(key);
        const hop = new Set<Obj>();
        for (const root of keep) namedRoots(stripIdentity(root), index, new Map(), hop);
        for (const root of before) {
            if (keep.has(root)) continue;
            const refs = new Set<Obj>();
            namedRoots(stripIdentity(root), index, new Map(), refs);
            for (const r of refs) if (keep.has(r)) hop.add(root);
        }
        for (const r of hop) keep.add(r);
    }
    return { individuals: before.filter(i => keep.has(i)), complete: read };
}

/** An instance's slots without its own key, so that its references are what it names. */
function stripIdentity(ind: Obj): Obj {
    const { $id: _id, $entity: _entity, ...rest } = ind;
    return rest;
}

// ---------------------------------------------------------------------------
// when and then
// ---------------------------------------------------------------------------

/** The command identities the model declares, by command name. */
function commandIdentities(model: Obj | undefined): Map<string, string> {
    const out = new Map<string, string>();
    const walk = (v: unknown) => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (isObject(v)) {
            if (v.kind === 'command' && typeof v.name === 'string' && isObject(v.identity) && typeof v.identity.name === 'string') out.set(v.name, v.identity.name);
            for (const x of Object.values(v)) walk(x);
        }
    };
    walk(model);
    return out;
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UNITS: [string, number][] = [['w', 604_800_000], ['d', 86_400_000], ['h', 3_600_000], ['min', 60_000], ['s', 1000], ['ms', 1]];

/** A signed offset in the largest unit that divides it: +0s, -1d, +6w. */
function offset(ms: number): string {
    const sign = ms < 0 ? '-' : '+';
    const abs = Math.abs(ms);
    if (abs === 0) return '+0s';
    const [unit, size] = UNITS.find(([, n]) => abs % n === 0)!;
    return `${sign}${abs / size}${unit}`;
}

interface Placing {
    /** The strings the given (and what a reader gave) holds: written as they are. */
    held: Set<string>;
    /** The step's clock. */
    at: string;
    /** Drawn identities, by value: the name they are bound to. */
    binds: Map<string, string>;
}

/** A value of a then, with its placeholders. */
function placed(v: Json, p: Placing, instants = true): Json {
    if (typeof v === 'string') {
        const bound = p.binds.get(v);
        if (bound !== undefined) return { $bind: bound };
        // the step's own clock is always written as the clock; another instant the given holds stays literal
        if (instants && DATE_TIME.test(v) && Date.parse(v) === Date.parse(p.at)) return { $now: '+0s' };
        if (instants && DATE.test(v) && v === p.at.slice(0, 10)) return { $today: '+0d' };
        if (instants && !p.held.has(v)) {
            if (DATE_TIME.test(v) && Number.isFinite(Date.parse(v))) return { $now: offset(Date.parse(v) - Date.parse(p.at)) };
            if (DATE.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`))) return { $today: offset(Date.parse(`${v}T00:00:00Z`) - Date.parse(`${p.at.slice(0, 10)}T00:00:00Z`)) };
        }
        return v;
    }
    if (typeof v === 'number') {
        const bound = p.binds.get(String(v));
        return bound !== undefined ? { $bind: bound } : v;
    }
    if (Array.isArray(v)) return v.map(x => placed(x, p, instants));
    if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, placed(x, p, instants)]));
    return v;
}

/** A reference of a then: its identity bound when the run drew it. */
function placedRef(r: unknown, p: Placing): Obj | undefined {
    if (!isRef(r)) return undefined;
    const bound = p.binds.get(String(r.id));
    return { $ref: r.$ref, id: bound !== undefined ? { $bind: bound } : r.id, ...(typeof r.$context === 'string' ? { $context: r.$context } : {}) };
}

/** Every string a value holds. */
function strings(v: unknown, out: Set<string>): Set<string> {
    if (typeof v === 'string') out.add(v);
    else if (typeof v === 'number') out.add(String(v));
    else if (Array.isArray(v)) for (const x of v) strings(x, out);
    else if (isObject(v)) for (const x of Object.values(v)) strings(x, out);
    return out;
}

/** The step's arguments, without a command identity the model drew (one that names no instance). */
function argumentsOf(s: Obj, identities: Map<string, string>, known: Set<string>): Obj {
    const command = isObject(s.command) ? s.command : {};
    const args = isObject(command.arguments) ? clone(command.arguments) : {};
    const identity = typeof command.name === 'string' ? identities.get(command.name) : undefined;
    if (identity !== undefined && identity in args && !known.has(String(args[identity]))) delete args[identity];
    return args;
}

/** A step's when: a reader's values as given (a drawn identity bound), the agenda's with their placeholders. */
function whenOf(s: Obj, identities: Map<string, string>, known: Set<string>, clock: string, p: Placing, issued: boolean): Obj {
    const at = typeof s.at === 'string' && s.at !== clock ? { at: s.at } : {};
    if (s.kind === 'event') {
        const ev = (Array.isArray(s.events) ? s.events[0] : undefined) as Obj | undefined;
        const payload = isObject(ev?.payload) ? ev.payload : {};
        return {
            event: String(ev?.name),
            ...(isObject(s.about) ? { about: placedRef(s.about, p) } : {}),
            payload: placed(payload, p, issued),
            ...at,
        };
    }
    const command = isObject(s.command) ? s.command : {};
    const args = argumentsOf(s, identities, known);
    return {
        command: String(command.name),
        ...(typeof s.operation === 'string' ? { operation: s.operation } : {}),
        arguments: placed(args, p, issued),
        ...at,
    };
}

function rejectionOf(r: Obj): Obj {
    const out: Obj = { kind: r.kind };
    for (const m of ['precondition', 'invariant', 'field', 'constraint', 'machine', 'from', 'state'] as const) if (r[m] !== undefined) out[m] = clone(r[m]);
    if (r.kind === 'precondition' && typeof r.reason === 'string') out.reason = r.reason;
    if (r.unknown === true) out.unknown = true;
    if (Array.isArray(r.also) && r.also.length) {
        out.also = (r.also as Obj[]).map(a => ({ precondition: a.precondition, ...(typeof a.reason === 'string' ? { reason: a.reason } : {}), ...(a.unknown === true ? { unknown: true } : {}) }));
    }
    return out;
}

function thenOf(s: Obj, p: Placing): Obj {
    const then: Obj = {};
    if (s.kind === 'command' && typeof s.outcome === 'string') then.outcome = s.outcome;
    if (isObject(s.rejection)) then.rejection = rejectionOf(s.rejection);
    const transitions = Array.isArray(s.transitions) ? (s.transitions as Obj[]) : isObject(s.transition) ? [s.transition] : [];
    if (transitions.length) {
        then.transitions = transitions.map(t => ({ about: placedRef(t.about ?? s.about, p), machine: t.machine, from: t.from, to: t.to }));
    }
    if (Array.isArray(s.created) && s.created.length) then.created = (s.created as Obj[]).map(r => placedRef(r, p));
    if (Array.isArray(s.removed) && s.removed.length) then.removed = (s.removed as Obj[]).map(i => placedRef({ $ref: i.$entity, id: i.$id, ...(typeof i.$context === 'string' ? { $context: i.$context } : {}) }, p));
    if (Array.isArray(s.changes) && s.changes.length) {
        then.changes = (s.changes as Obj[]).map(c => ({
            target: placedRef(c.target, p),
            path: c.path,
            ...('from' in c ? { from: placed(c.from, p) } : {}),
            to: c.by === 'default' ? { $any: true } : placed(c.to, p),
        }));
    }
    if (s.kind !== 'event' && Array.isArray(s.events) && s.events.length) {
        then.events = (s.events as Obj[]).map(e => ({ name: e.name, ...(isObject(e.payload) ? { payload: placed(e.payload, p) } : {}) }));
    }
    if (Array.isArray(s.calls) && s.calls.length) {
        then.calls = (s.calls as Obj[]).map(c => ({ target: c.target, ...(c.arguments !== undefined ? { arguments: placed(c.arguments, p) } : {}) }));
    }
    if (s.returned !== undefined) then.returned = placed(s.returned, p);
    if (Array.isArray(s.defects) && s.defects.length) then.defects = (s.defects as Obj[]).map(d => d.code);
    if (Array.isArray(s.alerts) && s.alerts.length) then.alerts = (s.alerts as Obj[]).map(a => ({ invariant: a.invariant, about: placedRef(a.about, p) }));
    return then;
}

/** A name for an operation's step: the label, and how it ended. */
function testName(s: Obj): string {
    if (s.kind === 'event') {
        const ev = (Array.isArray(s.events) ? s.events[0] : undefined) as Obj | undefined;
        return `${String(ev?.name ?? 'an event')} arrives`;
    }
    const what = typeof s.operation === 'string' ? s.operation : isObject(s.command) ? String(s.command.name) : `step ${String(s.step)}`;
    if (s.outcome !== 'rejected') return `${what}: accepted`;
    const r = isObject(s.rejection) ? s.rejection : {};
    const rule = r.precondition ?? r.invariant ?? r.machine ?? r.field;
    return `${what}: refused (${String(r.kind ?? 'rejected')}${rule !== undefined ? ` ${String(rule)}` : ''})`;
}

// ---------------------------------------------------------------------------
// The export
// ---------------------------------------------------------------------------

const READER = new Set(['invocation', 'agenda', 'injection']);

export function acceptanceTests(generation: Obj, options: AcceptanceOptions = {}): AcceptanceResult {
    const problems: AcceptanceProblem[] = [];
    const error = (message: string, step?: number) => problems.push({ severity: 'error', message, ...(step !== undefined ? { step } : {}) });
    const warn = (message: string, step?: number) => problems.push({ severity: 'warning', message, ...(step !== undefined ? { step } : {}) });
    const log = (Array.isArray(generation.log) ? generation.log : []) as Obj[];
    if (!log.length) return { problems: [{ severity: 'error', message: 'the generation has no log: there is no run to export' }] };
    const parent = isObject(generation.parent) ? generation.parent : undefined;
    const firstReader = log.find(s => typeof s.origin === 'string' && READER.has(s.origin))?.step as number | undefined;
    const from = options.from ?? (parent && typeof parent.step === 'number' ? parent.step + 1 : firstReader ?? 1);
    const to = options.to ?? (log[log.length - 1].step as number);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > log.length || from > to) {
        return { problems: [{ severity: 'error', message: `steps ${from} to ${to}: the log has steps 1 to ${log.length}, and from is at most to` }] };
    }
    const range = log.filter(s => typeof s.step === 'number' && s.step >= from && s.step <= to);
    const byStep = new Map(log.map(s => [s.step as number, s]));

    // what a step made due: the agenda's steps right after it, at its instant (running until quiet runs what is due
    // then), whose causes lead back to it; one made due later is a test of its own. A refresh is neither: the step
    // that changed its source asserts what it decided
    const leadsTo = (s: Obj, root: number): boolean => {
        for (let c = s; isObject(c.causedBy) && typeof c.causedBy.step === 'number'; ) {
            if (c.causedBy.step === root) return true;
            const next = byStep.get(c.causedBy.step);
            if (!next) return false;
            c = next;
        }
        return false;
    };
    const causesOf = (s: Obj): Obj[] => {
        const out: Obj[] = [];
        for (const t of log) {
            if ((t.step as number) <= (s.step as number) || (t.step as number) > to) continue;
            if (t.kind === 'refresh' && leadsTo(t, s.step as number)) continue;
            if (t.at !== s.at || t.origin !== 'agenda' || !leadsTo(t, s.step as number)) break;
            if (t.kind === 'command' || t.kind === 'event') out.push(t);
        }
        return out;
    };

    // what can be exported: commands with their arguments and events, exact
    const exported: Obj[] = [];
    for (const s of range) {
        if (s.kind === 'edit') continue;
        if (s.kind === 'refresh') {
            warn(`step ${String(s.step)} is a refresh: refreshes are not exported as tests`, s.step as number);
            continue;
        }
        // a step that cannot be run again is named, and not exported; the others are
        if (s.exact === false) warn(`step ${String(s.step)} is not exact (it may have set what it does not list): it cannot be run again, and is not exported`, s.step as number);
        else if (s.kind === 'command' && !(isObject(s.command) && typeof s.command.name === 'string')) warn(`step ${String(s.step)} ran ${String(s.operation ?? 'an operation')} without a command: no reader can invoke it, and it is not exported`, s.step as number);
        else if (s.kind === 'command' && !isObject((s.command as Obj).arguments)) warn(`step ${String(s.step)} (${String((s.command as Obj).name)}) does not record its arguments: it cannot be run again, and is not exported`, s.step as number);
        else exported.push(s);
    }
    if (!exported.length) return { problems: [...problems, { severity: 'error', message: `steps ${from} to ${to} hold no exact command or event to export` }] };

    const identities = commandIdentities(options.model);
    const modelIdx = options.model ? modelIndex(options.model) : undefined;
    const stateField = stateFieldResolver(modelIdx);
    if (!options.model) warn('no model given: a command identity the model draws is kept in the when');

    // a test: its steps (each with the causes it made due), its given before the first. In a sequence, the steps the
    // agenda ran at a later instant, which no step before them causes at its own, are one `runUntil` their instant
    // brings due: running to it runs them, and its then lists them
    type Item = Obj | { runUntil: string; steps: Obj[] };
    const isRun = (i: Item): i is { runUntil: string; steps: Obj[] } => Array.isArray((i as Obj).steps) && typeof (i as Obj).runUntil === 'string';
    const groups: Item[][] = [];
    if (options.sequence) {
        const inCauses = new Set<number>();
        const inSequence: number[] = [];
        const items: Item[] = [];
        for (const s of exported) {
            if (inCauses.has(s.step as number)) continue;
            const last = items[items.length - 1];
            // only what a step of the sequence armed falls due in it: the given holds no agenda
            const armedHere = inSequence.some(k => leadsTo(s, k));
            inSequence.push(s.step as number);
            if (s.origin === 'agenda' && armedHere) {
                if (last && isRun(last)) {
                    last.steps.push(s);
                    last.runUntil = String(s.at);
                } else items.push({ runUntil: String(s.at), steps: [s] });
                continue;
            }
            items.push(s);
            for (const c of causesOf(s)) inCauses.add(c.step as number);
        }
        groups.push(items);
    } else for (const s of exported) groups.push([s]);
    const stepsOf = (group: Item[]): Obj[] => group.flatMap(i => (isRun(i) ? i.steps : [i as Obj]));

    const tests: Obj[] = [];
    const actedStubs = new Set<string>();
    for (const group of groups) {
        const first = stepsOf(group)[0];
        const k = first.step as number;
        const beforeIndividuals = clone(options.stateAt ? options.stateAt(k - 1).individuals : stateBefore(generation, k, stateField));
        const all = group.flatMap(i => (isRun(i) ? i.steps : [i as Obj, ...causesOf(i as Obj)]));
        const selected = selectGiven(beforeIndividuals, all, options.wholeState === true);
        const inGiven = locate(selected.individuals);
        const notKnown = notKnownBefore(generation, k, beforeIndividuals, modelIdx, stateField).filter(n => inGiven.has(refKey(n.target)));
        if (notKnown.length) warn(`the state before step ${k} is not known exactly: ${notKnown.length} slot(s) a later inexact step may have set`, k);
        const clock = String(first.at);
        // what each stub the steps call answered: a mock's answers, given, never asserted
        const answered = all.flatMap(s => ((Array.isArray(s.calls) ? s.calls : []) as Obj[]).filter(c => 'result' in c));
        const given: Obj = {
            at: clock,
            individuals: selected.individuals,
            complete: selected.complete && !notKnown.length,
            ...(notKnown.length ? { notKnown } : {}),
            ...(isObject(generation.run) && isObject(generation.run.options) ? { run: clone(generation.run.options) } : {}),
        };

        // literal: what the given holds, what the reader gives, and what a stub answered (the model's use of it is the model's)
        const held = strings(selected.individuals, new Set<string>());
        for (const c of answered) strings(c.result, held);
        const known = new Set<string>();
        for (const at of locate(beforeIndividuals).values()) known.add(String(at.ind.$id));
        const binds = new Map<string, string>();
        const counts = new Map<string, number>();
        const bind = (r: unknown) => {
            if (!isRef(r) || binds.has(String(r.id)) || known.has(String(r.id))) return;
            const base = String(r.$ref).charAt(0).toLowerCase() + String(r.$ref).slice(1);
            const n = (counts.get(base) ?? 0) + 1;
            counts.set(base, n);
            binds.set(String(r.id), `${base}${n}`);
        };
        let previous = clock;
        const entry = (s: Obj, issued: boolean): Obj => {
            const p: Placing = { held, at: String(s.at), binds };
            // the when before the step binds what it creates: a when names only what was there, or bound before
            const when = whenOf(s, identities, new Set([...known, ...binds.keys()]), previous, p, issued);
            for (const r of (Array.isArray(s.created) ? s.created : []) as unknown[]) bind(r);
            previous = String(s.at);
            if (!issued) strings(isObject(when.arguments) ? when.arguments : when.payload, held);
            const then = thenOf(s, p);
            // the stub versions that acted: by operation, and the digest of a written one
            const acted = (op: unknown, sha: unknown) => typeof op === 'string' && actedStubs.add(`${op}\u0000${typeof sha === 'string' ? sha : ''}`);
            for (const c of (Array.isArray(s.calls) ? s.calls : []) as Obj[]) acted(c.stub, c.stubSha256);
            acted(s.stub, s.stubSha256);
            for (const c of (Array.isArray(s.changes) ? s.changes : []) as Obj[]) if (c.by !== 'default') acted(c.by, c.stubSha256);
            const causes = issued ? [] : causesOf(s);
            if (causes.length) {
                when.runUntilQuiet = true;
                then.causes = causes.map(c => entry(c, true));
            }
            return { step: s.step, when, then };
        };
        const steps = group.map(i => {
            if (!isRun(i)) return entry(i as Obj, false);
            previous = i.runUntil;
            const causes = i.steps.map(c => entry(c, true));
            previous = i.runUntil;
            return { when: { runUntil: i.runUntil }, then: { causes } };
        });
        if (answered.length) {
            given.answers = answered.map(c => {
                const s = all.find(x => ((Array.isArray(x.calls) ? x.calls : []) as unknown[]).includes(c))!;
                const p: Placing = { held, at: String(s.at), binds };
                return { target: c.target, ...(c.arguments !== undefined ? { arguments: placed(c.arguments, p) } : {}), result: clone(c.result) };
            });
        }
        const name = options.sequence ? `${String(generation.name)}: steps ${from} to ${to}` : testName(first);
        tests.push({ name, given, steps });
    }

    const relocate = options.relocate ?? ((f: string) => f);
    const model = clone(isObject(generation.model) ? generation.model : {});
    if (typeof model.file === 'string') model.file = relocate(model.file);
    const entries = ((Array.isArray(generation.stubs) ? generation.stubs : []) as Obj[]).filter(s => typeof s.operation === 'string');
    // a written version acted when an answer names its digest, or, written before stubSha256, when it is its operation's only entry
    const only = (op: unknown) => entries.filter(e => e.operation === op).length === 1;
    const stubs = entries
        .filter(s => s.author !== 'default' && (actedStubs.has(`${String(s.operation)}\u0000${String(s.sha256)}`) || (only(s.operation) && actedStubs.has(`${String(s.operation)}\u0000`))))
        .map(s => ({ ...clone(s), ...(typeof s.file === 'string' ? { file: relocate(s.file) } : {}) }));
    const document: Obj = {
        $schema: ACCEPTANCE_SCHEMA,
        name: options.name ?? `${String(generation.name)}, steps ${from} to ${to}`,
        model,
        source: {
            generation: options.generationFile ?? String(generation.name),
            ...(options.generationSha256 ? { sha256: options.generationSha256 } : {}),
            from,
            to,
            ...(parent ? { parent: clone(parent) } : {}),
        },
        ...(stubs.length ? { stubs } : {}),
        tests,
    };
    return { document, problems };
}

/** `<stem>.acceptance.json` for `<stem>.generation.json` (or `.yaml`). */
export function acceptanceFileName(generationFile: string): string {
    const base = generationFile.replace(/\.generation\.(json|ya?ml)$/i, '').replace(/\.(json|ya?ml)$/i, '');
    const name = `${base}.acceptance.json`;
    return isAcceptanceFileName(name) ? name : `${generationFile}.acceptance.json`;
}
