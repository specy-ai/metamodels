/**
 * The generation document: instances of one domain model, with the provenance
 * that reproduces them, their log, the hand edits made to them and how they are
 * shown (src/metamodels/GENERATION-METAMODEL.md, src/schemas/generation.schema.json).
 *
 * A generation is a JSON document (`<name>.generation.json`; YAML is read too,
 * as the kit reads it for the models). It is not one of the five languages: it
 * has no codec, no DSL and no Markdown form. This module recognises one and
 * validates it: the schema first, then the rules of the document the schema
 * cannot express (the metamodel's "Rules of the document").
 */
import { parse as parseYaml } from 'yaml';
import type { Diagnostic } from '../kit/codec.js';
import { validateDocument } from '../kit/schema.js';
import { SCHEMAS } from '../generated/schemas.js';
import { GENERATION_SCHEMA } from '../../cli/version.js';
import { canonicalJson } from '../kit/text.js';

export { GENERATION_SCHEMA };

export type GenerationFormat = 'json' | 'yaml';

export interface GenerationReadResult {
    from: GenerationFormat;
    /** The decoded document; undefined when the text is not a JSON (or YAML) object. */
    document?: Record<string, unknown>;
    diagnostics: Diagnostic[];
    /** No error-level diagnostic. */
    ok: boolean;
}

const FILE_NAME = /\.generation\.(json|ya?ml)$/i;
/** A file name that names a model's language: never sniffed as a generation. */
const MODEL_FILE_NAME = /\.(domain|prd|sysreq|arch|architecture|synth)(?:\.(json|ya?ml|md|markdown))?$/i;

/** `<name>.generation.json` (or `.yaml`, `.yml`). */
export function isGenerationFileName(fileName: string | undefined): boolean {
    return !!fileName && FILE_NAME.test(fileName);
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A decoded document that is a generation: its `$schema` says so, or (without one) it has the members only a generation has. */
export function looksLikeGeneration(doc: unknown): boolean {
    if (!isObject(doc)) return false;
    if (typeof doc.$schema === 'string') return /\/schemas\/generation\/\d+\.json$/.test(doc.$schema);
    return doc.synthetic === true && isObject(doc.recipe) && isObject(doc.model);
}

function formatOf(fileName: string | undefined, from: string | undefined, text: string): GenerationFormat | undefined {
    const f = from?.toLowerCase();
    if (f === 'json') return 'json';
    if (f === 'yaml' || f === 'yml') return 'yaml';
    if (f) return undefined;
    const ext = fileName ? /\.(json|ya?ml)$/i.exec(fileName)?.[1].toLowerCase() : undefined;
    if (ext) return ext === 'json' ? 'json' : 'yaml';
    if (fileName && /\.[A-Za-z]+$/.test(fileName)) return undefined;
    return text.trimStart().startsWith('{') ? 'json' : undefined;
}

function decode(format: GenerationFormat, text: string): { doc?: Record<string, unknown>; error?: string } {
    try {
        const v = format === 'json' ? JSON.parse(text) : parseYaml(text, { version: '1.2' });
        return isObject(v) ? { doc: v } : { error: `the ${format} document must be an object` };
    } catch (e) {
        return { error: `invalid ${format}: ${(e as Error).message.split('\n')[0]}` };
    }
}

/**
 * Is this input a generation? The file name says it (`.generation.json`), or a
 * JSON/YAML document whose file name names no model language says it through
 * its `$schema` or its members. Undefined when it is not one.
 */
export function detectGeneration(req: { text: string; fileName?: string; from?: string }): { from: GenerationFormat; doc?: Record<string, unknown>; error?: string } | undefined {
    const byName = isGenerationFileName(req.fileName);
    if (!byName && req.fileName && MODEL_FILE_NAME.test(req.fileName)) return undefined;
    const from = formatOf(req.fileName, req.from, req.text);
    if (!from) return undefined;
    const d = decode(from, req.text);
    if (byName) return { from, ...d };
    return d.doc && looksLikeGeneration(d.doc) ? { from, doc: d.doc } : undefined;
}

/** Read a generation from its text: decode, then validate (schema and document rules). */
export function readGeneration(req: { text: string; fileName?: string; from?: string }): GenerationReadResult {
    const from = formatOf(req.fileName, req.from, req.text) ?? 'json';
    const d = decode(from, req.text);
    if (!d.doc) {
        return { from, diagnostics: [{ severity: 'error', line: 1, column: 1, message: d.error ?? 'not a generation', source: 'detect' }], ok: false };
    }
    const diagnostics = validateGeneration(d.doc);
    return { from, document: d.doc, diagnostics, ok: !diagnostics.some(x => x.severity === 'error') };
}

/** The JSON Schema of the generation document, then the rules of the document. */
export function validateGeneration(doc: unknown): Diagnostic[] {
    const schema = validateDocument(SCHEMAS.generation, doc);
    return isObject(doc) ? [...schema, ...generationRules(doc)] : schema;
}

/** A JSON Pointer token. */
const token = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1');

/** The key of an individual or of a reference: `$context`, class and identity ("7" and 7 are one identity). */
function keyOf(x: Record<string, unknown>): string | undefined {
    const cls = typeof x.$entity === 'string' ? x.$entity : typeof x.$ref === 'string' ? x.$ref : undefined;
    const id = '$entity' in x ? x.$id : x.id;
    if (cls === undefined || (typeof id !== 'string' && typeof id !== 'number')) return undefined;
    return `${typeof x.$context === 'string' ? x.$context : ''}\u0000${cls}\u0000${String(id)}`;
}

/** `Order:o-1`, with its context when it has one. */
function labelOf(x: Record<string, unknown>): string {
    const cls = typeof x.$entity === 'string' ? x.$entity : x.$ref;
    const id = '$entity' in x ? x.$id : x.id;
    return `${String(cls)}:${String(id)}${typeof x.$context === 'string' ? ` (context ${x.$context})` : ''}`;
}

const isIndividual = (v: unknown): v is Record<string, unknown> =>
    isObject(v) && typeof v.$entity === 'string' && (typeof v.$id === 'string' || typeof v.$id === 'number');

/** The members of the format that make an instance's key: no patch changes them. */
const KEY_MEMBER = /^\$(id|entity|context)(?![A-Za-z0-9_])/;

/**
 * A slot path (Convention): names joined by dots, positions in brackets counted
 * from 1. A patch may also start at a member of the format (`$label`).
 */
const SLOT_PATH = /^\$?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*|\[[1-9][0-9]*\])*$/;
const ENDS_WITH_POSITION = /\[[0-9]+\]$/;

/**
 * The rules of the document the schema cannot express (GENERATION-METAMODEL.md,
 * "Rules of the document", and what the Patch section implies without the model):
 *
 * - log steps are numbered from 1 without gaps, and their `at` never decreases;
 * - `causedBy.step` is lower than the step that carries it;
 * - two individuals never share `$entity`, `$context` and `$id`, and an owned
 *   individual appears inside its owner only;
 * - a `$count` entry, the size of a collection the document holds only some
 *   elements of, is at least the length of the list it counts;
 * - an instance a step `removed` is not among the individuals, unless a later
 *   step creates it again, and is not removed twice without being created in
 *   between (rule 5 of the edits: undo puts it back);
 * - every `edit` step names a patch of the document, no two name the same, they
 *   name them in increasing order, and none names a `skipped` one (rule 5);
 * - in the carried form, every patch that is not `skipped` has its edit step
 *   (rule 7);
 * - the value of an `add` without path is the individual its target names (rule 8);
 * - no patch reaches an instance's key (`$id`, `$entity`, `$context`); a patch
 *   reaches no other member of the format, but a `set` of `$label` or
 *   `$description`;
 * - in the carried form, the target of an applied patch is among the individuals
 *   (a deleted one is not), unless something later deleted (re-created) it;
 * - a refresh step names its projection, and has no about and no operation; no
 *   other step names a projection;
 * - an edit step is about its patch's target, stands at the generation's clock
 *   where it was appended, is exact, and records what undoes its patch;
 * - every slot path is spelled as the Convention says (positions from 1), and a
 *   patch's path has the shape its op allows;
 * - a document without individuals has no log (rule 9), and a fork is in the
 *   carried form;
 * - a step has transition or transitions, not both (rule 10); a rejection is on
 *   a rejected step, returned and alerts on an accepted one, and unresolved
 *   bindings and paths not held go with unknown: true, an invariant with kind
 *   invariant, a field and a constraint with kinds constraint and malformed
 *   (rule 11); a probe is a rejected command with
 *   no consequences, and causes nothing (rule 12); a step's stub, a call's stub
 *   and a change's by other than default name a stub of stubs (rule 13); a
 *   step's origin is edit exactly on an edit step, and no recipe step follows a
 *   reader's step (rule 14); a step starts where the steps before it left its
 *   instances: a transition from the state they reached, a change from the value
 *   they set (rule 15); a refresh is accepted unless rejected, and a rejected one
 *   changes nothing and is rejected by its projection stub (rule 16); what a step
 *   read (`reads`) is recorded on an exact step only (rule 17).
 *
 * Errors for what the page states as a rule of the document, or what cannot be
 * true of a document whatever the model; warnings for what a document may
 * explain in a way this validator, without the model and without following
 * ownership, cannot see.
 *
 * Defensive on a document the schema refused: what is not shaped as expected
 * is left to the schema's diagnostics.
 */
export function generationRules(doc: Record<string, unknown>): Diagnostic[] {
    const out: Diagnostic[] = [];
    const report = (severity: 'error' | 'warning', code: string, path: string, message: string) =>
        out.push({ severity, line: 1, column: 1, message: `${path} ${message}`, code, source: 'document' });

    /** A slot path, spelled as the Convention says. */
    const checkPath = (value: unknown, where: string) => {
        if (typeof value === 'string' && !SLOT_PATH.test(value)) {
            report('error', 'GEN-PATH', where, `is "${value}", not a slot path: names joined by dots, a position in brackets counted from 1 (lines[2].total)`);
        }
    };

    const log = Array.isArray(doc.log) ? doc.log : [];
    const patches = Array.isArray(doc.patches) ? doc.patches : [];
    /** Carried form: the document holds its individuals (Provenance). */
    const carried = Array.isArray(doc.individuals);
    const skippedOf = (p: unknown) => (isObject(p) && typeof p.skipped === 'string' ? p.skipped : undefined);

    // --- the individuals, and the instances steps removed ------------------
    interface Seen {
        path: string;
        label: string;
        /** The individual it is nested in, for an owned individual. */
        owner?: string;
    }

    /** Duplicates, ownership and $count, within one tree of individuals; `seen` collects the keys met. */
    const visit = (ind: Record<string, unknown>, path: string, seen: Map<string, Seen>, owner?: string): void => {
        const key = keyOf(ind);
        const label = key === undefined ? undefined : labelOf(ind);
        if (key !== undefined) {
            const first = seen.get(key);
            if (!first) {
                seen.set(key, { path, label: label!, owner });
            } else if (owner === undefined && first.owner === undefined) {
                report('error', 'GEN-DUPLICATE', path, `${label} is also at ${first.path}: two individuals never share $entity, $context and $id`);
            } else {
                report('error', 'GEN-OWNED', path, `${label} is owned by ${owner ?? first.owner} and also at ${first.path}: an owned individual appears inside its owner only`);
            }
        }
        if (isObject(ind.$text)) for (const k of Object.keys(ind.$text)) checkPath(k, `${path}/$text/${token(k)}`);
        if (isObject(ind.$count)) {
            for (const [slot, n] of Object.entries(ind.$count)) {
                const list = ind[slot];
                if (typeof n === 'number' && Array.isArray(list) && n < list.length) {
                    report('error', 'GEN-COUNT', `${path}/$count/${token(slot)}`, `is ${n}, and ${slot} holds ${list.length}: $count is the size of the whole collection, at least the elements the document holds`);
                }
            }
        }
        for (const [slot, value] of Object.entries(ind)) {
            if (!slot.startsWith('$')) descend(value, `${path}/${token(slot)}`, seen, label ?? owner);
        }
    };

    const descend = (value: unknown, path: string, seen: Map<string, Seen>, owner: string | undefined): void => {
        if (Array.isArray(value)) {
            value.forEach((v, i) => descend(v, `${path}/${i}`, seen, owner));
        } else if (isObject(value)) {
            if ('$entity' in value) visit(value, path, seen, owner);
            else if (!('$ref' in value)) for (const [k, v] of Object.entries(value)) descend(v, `${path}/${token(k)}`, seen, owner);
        }
    };

    /** Every individual of the state after the last step, owned ones included: the targets a patch can name. */
    const present = new Map<string, Seen>();
    (carried ? (doc.individuals as unknown[]) : []).forEach((ind, i) => {
        if (isObject(ind)) visit(ind, `/individuals/${i}`, present);
    });

    /**
     * What the log says of each instance's life, step by step: `created` at a
     * step, `removed` at a step. `created` and `removed` name the instance of its
     * own only, and what it owns comes and goes with it: a removed individual
     * takes its owned ones with it (`via` names it), and a later `created` of it
     * brings them back. A step that both removes and creates a key (an add that
     * replaces a $partial individual) removes first. History, not state: a
     * removed individual is not among the individuals, so it is checked on its
     * own, not against them.
     */
    interface Life {
        state: 'created' | 'removed';
        /** Index in the log. */
        at: number;
        path: string;
        label: string;
        /** For an owned individual removed with its owner: the owner's key. */
        via?: string;
    }
    const lives = new Map<string, Life[]>();
    const lifeOf = (key: string) => lives.get(key) ?? (lives.set(key, []), lives.get(key)!);

    // --- the two forms ------------------------------------------------------
    // rule 9: the recipe form holds none of what a reader produces from the recipe
    if (!carried) {
        for (const [member, code, unit] of [['log', 'GEN-RECIPE-LOG', 'step'], ['checks', 'GEN-RECIPE-CHECKS', 'check'], ['sameValues', 'GEN-RECIPE-SAMEVALUES', 'entry']] as const) {
            const v = doc[member];
            if (v === undefined) continue;
            report('error', code, `/${member}`, `is present (${Array.isArray(v) ? `${v.length} ${unit}(s)` : 'not a list'}), and the document has no individuals: the recipe form has neither individuals, nor log, nor checks, nor sameValues (rule 9); a reader produces them all from the recipe`);
        }
    }
    if (!carried && isObject(doc.parent)) {
        report('error', 'GEN-FORK', '/parent', 'names the generation this one was forked from, and the document has no individuals: a fork is in the carried form, the parent\'s state as of that step');
    }

    /**
     * What an edit step records to undo its patch (What an edit leaves behind): the
     * change of a set or a relink; one change of the owner's collection slot, and
     * no created or removed entry, for an element added to or removed from a
     * collection; created for an instance of its own that was added; removed (or,
     * for an owned one, the change of its owner's collection) for a deleted one.
     */
    const undoOf = (s: Record<string, unknown>, patch: Record<string, unknown>, p: number, path: string) => {
        if (!isObject(patch.target) || keyOf(patch.target) === undefined) return;
        const target = keyOf(patch.target);
        const label = labelOf(patch.target);
        const changes = (Array.isArray(s.changes) ? s.changes : []).filter(isObject);
        const created = (Array.isArray(s.created) ? s.created : []).filter(isObject);
        const removed = (Array.isArray(s.removed) ? s.removed : []).filter(isObject);
        const changeOf = (slot: string) => changes.some(c => isObject(c.target) && keyOf(c.target) === target && c.path === slot);
        const at = typeof patch.path === 'string' ? patch.path : undefined;
        const lacks = (what: string) => report('error', 'GEN-EDIT-UNDO', path, `records no ${what}, which undoes patch ${p} (${String(patch.op)}${at ? ` ${at}` : ''}): an edit step carries what it takes to undo its patch`);
        const collection = (slot: string) => {
            if (!changeOf(slot)) lacks(`change of the collection ${slot} of ${label}, from the list before to the list after`);
            else if (created.length || removed.length) {
                report('error', 'GEN-EDIT-UNDO', path, `has ${created.length ? 'created' : 'removed'} entries, and patch ${p} changes the collection ${slot} of ${label}: such an edit records one change of the owner's collection slot, and no created or removed entry`);
            }
        };
        /** `created` and `removed` name the instance of its own only: what it owns comes and goes with it. */
        const onlyOwn = (list: Record<string, unknown>[], name: 'created' | 'removed', verb: string) => {
            for (const r of list) {
                if (keyOf(r) === target) continue;
                report('error', 'GEN-EDIT-UNDO', path, `names ${labelOf(r)} in ${name}, and patch ${p} ${verb} ${label}: created and removed name the instance of its own only; what it owns comes and goes with it`);
            }
        };
        if (patch.op === 'set' || patch.op === 'relink') {
            if (at !== undefined && !changeOf(at)) lacks(`change of ${at} of ${label}`);
        } else if (patch.op === 'add') {
            if (at !== undefined) collection(at);
            else {
                if (!created.some(r => keyOf(r) === target)) lacks(`${label} in created`);
                onlyOwn(created, 'created', 'adds');
                // the $partial individual it replaced, under the same key, is the only one removed
                onlyOwn(removed, 'removed', 'adds');
            }
        } else if (patch.op === 'remove') {
            if (at !== undefined) collection(at.replace(ENDS_WITH_POSITION, ''));
            else {
                if (!removed.some(r => keyOf(r) === target) && changes.length === 0) {
                    lacks(`${label} in removed (an instance of its own), nor a change of its owner's collection (an owned one)`);
                }
                onlyOwn(removed, 'removed', 'deletes');
                for (const r of created) report('error', 'GEN-EDIT-UNDO', path, `names ${labelOf(r)} in created, and patch ${p} deletes ${label}: a deletion creates nothing`);
            }
        }
    };

    // --- the log -----------------------------------------------------------
    let numbered = true;
    let previous: { step: unknown; at: string; time: number } | undefined;
    /** Step numbers of the probes met so far: a probe causes nothing. */
    const probes = new Set<number>();
    /** The first of the reader's steps: the recipe's steps come first. */
    let firstReader: unknown;
    /** Where the log has left each instance: its state in each machine, and the slots a step set, by step. */
    const states = new Map<string, { state: string; step: unknown }>();
    const slots = new Map<string, Map<string, { value: string; step: unknown }>>();
    // the stubs by operation: its default entry (no digest), and each written version by its digest
    const versions = new Map<string, { defaults: number; digests: Map<string, number>; entries: number }>();
    (Array.isArray(doc.stubs) ? doc.stubs : []).forEach((x, j) => {
        if (!isObject(x) || typeof x.operation !== 'string') return;
        const v = versions.get(x.operation) ?? { defaults: 0, digests: new Map<string, number>(), entries: 0 };
        versions.set(x.operation, v);
        v.entries += 1;
        if (x.author === 'default' || typeof x.sha256 !== 'string') {
            v.defaults += 1;
            if (v.defaults === 2) report('error', 'GEN-STUB', `/stubs/${j}`, `is a second default stub of ${x.operation}: stubs lists an operation's default stub once`);
        } else {
            v.digests.set(x.sha256, (v.digests.get(x.sha256) ?? 0) + 1);
            if (v.digests.get(x.sha256) === 2) report('error', 'GEN-STUB', `/stubs/${j}`, `lists ${x.operation} with digest ${x.sha256} again: stubs lists a version of a stub once`);
        }
    });
    const namesStub = (name: unknown, sha: unknown, where: string, what: string) => {
        if (typeof name !== 'string') return;
        const v = versions.get(name);
        if (!v) {
            report('error', 'GEN-STUB', where, `is "${name}", and stubs lists no stub for it: ${what} names a stub of stubs, by its operation`);
        } else if (typeof sha === 'string') {
            if (!v.digests.has(sha)) report('error', 'GEN-STUB', where.replace(/\/(stub|by)$/, '/stubSha256'), `is ${sha}, and stubs lists no version of ${name} with that digest: ${what}'s stubSha256 names the written version that answered`);
        } else if (!v.defaults && v.entries > 1) {
            report('error', 'GEN-STUB', where, `is "${name}" without stubSha256, and stubs lists ${v.entries} written versions of it and no default: an answer from a written stub names its version by stubSha256`);
        }
    };
    /** Patch index -> the log index of the edit step that names it. */
    const stepOfPatch = new Map<number, number>();
    let highest: { patch: number; step: unknown } | undefined;

    log.forEach((s, i) => {
        if (!isObject(s)) return;
        const path = `/log/${i}`;
        if (numbered && typeof s.step === 'number' && s.step !== i + 1) {
            // reported once: every later step would be off by the same gap
            report('error', 'GEN-STEP', `${path}/step`, `is ${s.step}, expected ${i + 1}: log steps are numbered from 1 without gaps`);
            numbered = false;
        }
        if (typeof s.at === 'string') {
            const time = Date.parse(s.at);
            if (!Number.isNaN(time)) {
                if (previous && time < previous.time) {
                    report('error', 'GEN-AT', `${path}/at`, `${s.at} is earlier than ${previous.at}, the at of step ${String(previous.step)}: at never decreases along the log`);
                }
                previous = { step: s.step, at: s.at, time };
            }
        }
        const cause = isObject(s.causedBy) ? s.causedBy.step : undefined;
        if (typeof cause === 'number' && typeof s.step === 'number' && cause >= s.step) {
            report('error', 'GEN-CAUSE', `${path}/causedBy/step`, `is ${cause}: a step is caused by an earlier step, lower than ${s.step}`);
        }
        if (typeof cause === 'number' && probes.has(cause)) {
            report('error', 'GEN-PROBE', `${path}/causedBy/step`, `is ${cause}, a probe: a probe has no consequences, and causes no step`);
        }
        exactStep(s, path);
        originOf(s, path);
        followsOn(s, path);

        (Array.isArray(s.changes) ? s.changes : []).forEach((c, j) => {
            if (isObject(c)) checkPath(c.path, `${path}/changes/${j}/path`);
        });

        // rule 17: a step that does not record everything it set cannot say everything it read
        if (s.reads !== undefined && s.exact === false) {
            report('error', 'GEN-READS', `${path}/reads`, 'is on a step that is not exact: what a step read is recorded by an interpreter, on an exact step');
        }

        // a refresh step is about a whole projection, which it names; no operation of the model ran
        if (s.kind === 'refresh') {
            if (!isObject(s.projection)) report('warning', 'GEN-REFRESH', path, 'is a refresh step that names no projection: projection names the read-only entity brought up to date, and the entity it copies');
            if (s.about !== undefined) report('warning', 'GEN-REFRESH', `${path}/about`, 'is on a refresh step: a refresh is about a whole projection, not about one instance');
            if (s.operation !== undefined) report('warning', 'GEN-REFRESH', `${path}/operation`, 'is on a refresh step: no operation of the model ran; the service that projects the entity is projection.by');
            // rule 16: only a projection stub rejects a refresh, as a whole, every copy keeping what it had (below)
            if (s.outcome === 'rejected') {
                for (const member of ['created', 'removed', 'changes'] as const) {
                    const list = s[member];
                    if (Array.isArray(list) && list.length) report('error', 'GEN-REFRESH', `${path}/${member}`, `is on a rejected refresh: a refresh rejected by its projection stub is rejected as a whole and changes nothing, every copy keeping what it had`);
                }
                const kind = isObject(s.rejection) ? s.rejection.kind : undefined;
                if (kind !== undefined && kind !== 'service-failure' && kind !== 'stub-error') {
                    report('error', 'GEN-REFRESH', `${path}/rejection/kind`, `is ${String(kind)} on a refresh: only its projection stub rejects a refresh (service-failure, stub-error); no rule of the copies does, the source having decided`);
                }
                const named = typeof s.stub === 'string' || (Array.isArray(s.calls) && s.calls.some(c => isObject(c) && typeof c.stub === 'string'));
                if (!named) report('warning', 'GEN-REFRESH', path, 'is a rejected refresh that names no stub: the projection stub that rejected it is named in stub or in its calls');
            }
        } else if (s.projection !== undefined) {
            report('error', 'GEN-REFRESH', `${path}/projection`, `is on a step of kind ${String(s.kind)}: only a refresh step names a projection`);
        }

        // what the step removed, then what it created
        (Array.isArray(s.removed) ? s.removed : []).forEach((ind, j) => {
            if (!isObject(ind)) return;
            const where = `${path}/removed/${j}`;
            const own = new Map<string, Seen>();
            visit(ind, where, own);
            const root = keyOf(ind);
            for (const [key, seen] of own) {
                lifeOf(key).push({ state: 'removed', at: i, path: seen.path, label: seen.label, ...(key !== root && root !== undefined ? { via: root } : {}) });
            }
        });
        for (const ref of Array.isArray(s.created) ? s.created : []) {
            const key = isObject(ref) ? keyOf(ref) : undefined;
            if (key !== undefined) lifeOf(key).push({ state: 'created', at: i, path, label: labelOf(ref as Record<string, unknown>) });
        }

        if (s.kind !== 'edit') return;
        if (s.exact === false) {
            report('error', 'GEN-EDIT-EXACT', `${path}/exact`, 'is false: an edit step is exact, it records everything its patch changed');
        }
        if (typeof s.patch !== 'number') {
            if (s.patch === undefined) report('error', 'GEN-PATCH', path, 'is an edit step that names no patch (patch: its index in patches)');
            return;
        }
        const p = s.patch;
        if (p >= patches.length) {
            report('error', 'GEN-PATCH', `${path}/patch`, `is ${p}, and patches holds ${patches.length === 0 ? 'none' : `${patches.length} (0..${patches.length - 1})`}: an edit step names a patch of the document`);
            return;
        }
        const named = stepOfPatch.get(p);
        if (named !== undefined) {
            report('error', 'GEN-PATCH-TWICE', `${path}/patch`, `is ${p}, which step ${String((log[named] as Record<string, unknown>).step)} names already: a patch has one edit step`);
        } else {
            stepOfPatch.set(p, i);
            if (highest && p < highest.patch) {
                report('error', 'GEN-PATCH-ORDER', `${path}/patch`, `is ${p}, after step ${String(highest.step)} named patch ${highest.patch}: edit steps name the patches in the order they were made`);
            }
        }
        if (!highest || p > highest.patch) highest = { patch: p, step: s.step };
        const patch = patches[p];
        const skipped = skippedOf(patch);
        if (skipped !== undefined) {
            report('error', 'GEN-PATCH-SKIPPED', `${path}/patch`, `is ${p}, a skipped patch ("${skipped}"): a skipped patch changed nothing and has no step`);
        }
        if (isObject(patch) && isObject(patch.target) && isObject(s.about) && keyOf(s.about) !== undefined && keyOf(s.about) !== keyOf(patch.target)) {
            report('warning', 'GEN-EDIT-ABOUT', `${path}/about`, `is ${labelOf(s.about)}, and patch ${p} is made on ${labelOf(patch.target)}: an edit step is about its patch's target`);
        }
        const asOf = isObject(doc.recipe) && typeof doc.recipe.asOf === 'string' ? doc.recipe.asOf : undefined;
        const before = i > 0 ? (isObject(log[i - 1]) ? (log[i - 1] as Record<string, unknown>).at : undefined) : asOf ?? doc.createdAt;
        const whose = i > 0 ? `the at of step ${String((log[i - 1] as Record<string, unknown>).step)}` : asOf ? 'recipe.asOf' : 'createdAt, the recipe having no asOf';
        if (typeof before === 'string' && typeof s.at === 'string' && !Number.isNaN(Date.parse(before)) && Date.parse(before) !== Date.parse(s.at)) {
            report('warning', 'GEN-EDIT-AT', `${path}/at`, `is ${s.at}: an edit step stands at the generation's clock where it is appended, ${before} (${whose})`);
        }
        if (isObject(patch) && skipped === undefined) undoOf(s, patch, p, path);
    });

    /**
     * A step starts where the steps before it left its instances (rule 15): a
     * transition from the state the last accepted step on that instance and machine
     * reached, one from [*] before any other on the instance; a change's from, the
     * last change's to on that slot, where both are known. A refused step changes
     * nothing; a step that removes an instance ends its history, one that is not
     * exact may have set what it does not list, and an edit may set a state field,
     * so what they leave unknown is not checked against.
     */
    function followsOn(s: Record<string, unknown>, path: string): void {
        const about = isObject(s.about) ? s.about : undefined;
        const instance = (r: unknown) => (isObject(r) ? `${String(r.$ref ?? r.$entity)}\u0000${String('$entity' in r ? r.$id : r.id)}` : undefined);
        const label = (r: unknown) => (isObject(r) ? labelOf(r) : 'its instance');
        if (s.outcome === 'rejected' || s.probe === true) return;
        // the state each transition starts from
        const taken = Array.isArray(s.transitions) ? s.transitions.map((t, j) => ({ t, at: `${path}/transitions/${j}` })) : isObject(s.transition) ? [{ t: s.transition, at: `${path}/transition` }] : [];
        for (const { t, at } of taken) {
            if (!isObject(t) || typeof t.machine !== 'string' || typeof t.from !== 'string' || typeof t.to !== 'string') continue;
            const on = isObject(t.about) ? t.about : about;
            const key = instance(on);
            if (key === undefined) continue;
            const machine = `${key}\u0000${t.machine}`;
            const before = states.get(machine);
            if (t.from === '[*]') {
                const any = [...states.keys()].find(k => k.startsWith(`${key}\u0000`));
                if (any) report('error', 'GEN-FOLLOW', `${at}/from`, `is [*], and step ${String(states.get(any)!.step)} had already put ${label(on)} in ${states.get(any)!.state}: an instance is created once, before any other transition of it`);
            } else if (before && before.state !== t.from) {
                report('error', 'GEN-FOLLOW', `${at}/from`, `is ${t.from}, and step ${String(before.step)} left ${label(on)} in ${before.state} on ${t.machine}: a transition starts where the step before it on the same instance left it`);
            }
            states.set(machine, { state: t.to, step: s.step });
        }
        // the value each change starts from
        const unknownAfter = s.exact === false;
        for (const [j, c] of (Array.isArray(s.changes) ? s.changes : []).entries()) {
            if (!isObject(c) || typeof c.path !== 'string') continue;
            const key = instance(c.target);
            if (key === undefined) continue;
            const known = slots.get(key) ?? new Map<string, { value: string; step: unknown }>();
            slots.set(key, known);
            const before = known.get(c.path);
            if (before && 'from' in c && canonicalJson(c.from) !== before.value) {
                report('error', 'GEN-FOLLOW', `${path}/changes/${j}/from`, `is ${canonicalJson(c.from)}, and step ${String(before.step)} set ${c.path} of ${label(c.target)} to ${before.value}: a change starts from the value the change before it on the same slot left`);
            }
            // a slot and its parts: a change of one makes what was known of the other unknown
            for (const p of [...known.keys()]) if (p.startsWith(`${c.path}.`) || p.startsWith(`${c.path}[`) || c.path.startsWith(`${p}.`) || c.path.startsWith(`${p}[`)) known.delete(p);
            if ('to' in c) known.set(c.path, { value: canonicalJson(c.to), step: s.step });
        }
        // what the step leaves unknown
        if (unknownAfter) slots.clear();
        if (s.kind === 'edit') for (const k of [...states.keys()]) if (about && k.startsWith(`${instance(about)}\u0000`)) states.delete(k);
        for (const r of Array.isArray(s.removed) ? s.removed : []) {
            const key = instance(r);
            if (key === undefined) continue;
            slots.delete(key);
            for (const k of [...states.keys()]) if (k.startsWith(`${key}\u0000`)) states.delete(k);
        }
    }

    /** Who added a step (Log, Who added a step; rule 14). */
    function originOf(s: Record<string, unknown>, path: string): void {
        const origin = s.origin ?? (s.kind === 'edit' ? 'edit' : 'recipe');
        if (s.origin !== undefined && (s.origin === 'edit') !== (s.kind === 'edit')) {
            report('error', 'GEN-ORIGIN', `${path}/origin`, s.kind === 'edit' ? `is ${String(s.origin)} on an edit step: an edit step is the reader's edit, origin edit` : `is edit on a step of kind ${String(s.kind)}: origin edit is a hand edit's, on an edit step`);
        }
        if (origin === 'recipe') {
            if (firstReader !== undefined) {
                report('error', 'GEN-ORIGIN', `${path}/origin`, `is recipe (or left out), after step ${String(firstReader)}, a reader's: the recipe's steps come first, and once a step is a reader's every later step is one too`);
            }
        } else if (typeof s.step === 'number') {
            firstReader ??= s.step;
        }
    }

    /** What an interpreter's step records (Log, Exact steps and Probes; rules 10 to 13). */
    function exactStep(s: Record<string, unknown>, path: string): void {
        if (s.transition !== undefined && s.transitions !== undefined) {
            report('error', 'GEN-TRANSITIONS', `${path}/transitions`, 'is on a step that has a transition: a step has transition, or transitions when it took several, not both');
        }
        // a refresh that states no outcome is accepted (rule 16)
        const stated = s.outcome ?? (s.kind === 'refresh' ? 'accepted' : undefined);
        const outcome = stated === undefined ? 'not stated' : String(stated);
        if (s.rejection !== undefined && stated !== 'rejected') {
            report('error', 'GEN-OUTCOME', `${path}/rejection`, `is on a step whose outcome is ${outcome}: a rejection is on a rejected step`);
        }
        for (const member of ['returned', 'alerts'] as const) {
            if (s[member] !== undefined && stated !== 'accepted') {
                report('error', 'GEN-OUTCOME', `${path}/${member}`, `is on a step whose outcome is ${outcome}: ${member} is on an accepted step`);
            }
        }
        if (isObject(s.rejection)) {
            const unknownFor = (r: Record<string, unknown>, where: string) => {
                if (Array.isArray(r.unresolved) && r.unresolved.length && r.unknown !== true) {
                    report('error', 'GEN-UNKNOWN', `${where}/unresolved`, 'names unresolved bindings, and unknown is not true: a precondition with an unresolved binding is unknown, and says so');
                }
                if (Array.isArray(r.notHeld) && r.notHeld.length && r.unknown !== true) {
                    report('error', 'GEN-UNKNOWN', `${where}/notHeld`, 'names paths the document does not hold, and unknown is not true: a precondition that reads what is not held is unknown, and says so');
                }
            };
            const kind = s.rejection.kind;
            if (s.rejection.invariant !== undefined && kind !== undefined && kind !== 'invariant') {
                report('error', 'GEN-REJECTION', `${path}/rejection/invariant`, `is on a rejection of kind ${String(kind)}: a rejection names the invariant that refused it for kind invariant only`);
            }
            for (const member of ['field', 'constraint'] as const) {
                if (s.rejection[member] !== undefined && kind !== undefined && kind !== 'constraint' && kind !== 'malformed') {
                    report('error', 'GEN-REJECTION', `${path}/rejection/${member}`, `is on a rejection of kind ${String(kind)}: a rejection names the field and the constraint it broke for kinds constraint and malformed only`);
                }
            }
            for (const member of ['machine', 'from'] as const) {
                if (s.rejection[member] !== undefined && kind !== undefined && kind !== 'not-in-state') {
                    report('error', 'GEN-REJECTION', `${path}/rejection/${member}`, `is on a rejection of kind ${String(kind)}: a rejection names the machine that refused and the states it leaves from for kind not-in-state only`);
                }
            }
            unknownFor(s.rejection, `${path}/rejection`);
            (Array.isArray(s.rejection.also) ? s.rejection.also : []).forEach((a, j) => {
                if (isObject(a)) unknownFor(a, `${path}/rejection/also/${j}`);
            });
        }
        if (s.probe === true) {
            if (s.kind !== 'command' || s.outcome !== 'rejected') {
                report('error', 'GEN-PROBE', `${path}/probe`, `is on a ${s.kind === 'command' ? `command whose outcome is ${outcome}` : `step of kind ${String(s.kind)}`}: a probe is a command refused on purpose, to test a precondition`);
            }
            for (const member of ['events', 'changes', 'created', 'removed', 'transition', 'transitions', 'returned'] as const) {
                const v = s[member];
                if (v !== undefined && !(Array.isArray(v) && v.length === 0)) {
                    report('error', 'GEN-PROBE', `${path}/${member}`, 'is on a probe: a probe has no consequences, no error event and nothing a replay would apply');
                }
            }
            if (typeof s.step === 'number') probes.add(s.step);
        }
        namesStub(s.stub, s.stubSha256, `${path}/stub`, "a step's stub");
        (Array.isArray(s.calls) ? s.calls : []).forEach((c, j) => {
            if (isObject(c)) namesStub(c.stub, c.stubSha256, `${path}/calls/${j}/stub`, "a call's stub");
        });
        (Array.isArray(s.changes) ? s.changes : []).forEach((c, j) => {
            if (isObject(c) && c.by !== 'default') namesStub(c.by, c.stubSha256, `${path}/changes/${j}/by`, "a change's by, unless it is default,");
        });
    }

    /**
     * The life of each key as the log tells it: its own events, and, for an owned
     * individual removed with its owner, the owner's later creation, which brings
     * it back. Within a step, removed before created.
     */
    const lifeline = (key: string): Life[] => {
        const own = lives.get(key) ?? [];
        const back: Life[] = [];
        for (const e of own) {
            if (e.state !== 'removed' || e.via === undefined) continue;
            const again = (lives.get(e.via) ?? []).find(o => o.state === 'created' && o.at > e.at);
            if (again) back.push({ ...again, label: e.label });
        }
        return [...own, ...back].sort((a, b) => a.at - b.at || (a.state === b.state ? 0 : a.state === 'removed' ? -1 : 1));
    };

    for (const key of lives.keys()) {
        const life = lifeline(key);
        // not removed twice without being created in between
        life.forEach((e, n) => {
            const before = life[n - 1];
            if (e.state === 'removed' && before?.state === 'removed') {
                report('error', 'GEN-REMOVED', e.path, `${e.label} is removed at step ${String((log[e.at] as Record<string, unknown>).step)}, and step ${String((log[before.at] as Record<string, unknown>).step)} removed it already (${before.path}) with no step creating it in between`);
            }
        });
        // a removed instance is no longer among the individuals, unless a later step created it again
        const last = life[life.length - 1];
        const now = present.get(key);
        if (last?.state === 'removed' && now) {
            report('error', 'GEN-REMOVED', now.path, `${last.label} is among the individuals, and step ${String((log[last.at] as Record<string, unknown>).step)} removed it (${last.path}) with no later step creating it again: a removed instance is held by the step that removed it, not by the individuals`);
        }
    }

    // --- the patches -------------------------------------------------------
    /** Did something after this patch delete the instance, or create it again? A later patch, or a later step. */
    const later = (k: number, key: string, op: 'remove' | 'add'): boolean => {
        const byPatch = patches.slice(k + 1).some(q => isObject(q) && q.op === op && q.path === undefined && skippedOf(q) === undefined && isObject(q.target) && keyOf(q.target) === key);
        const from = stepOfPatch.get(k);
        const byStep = from !== undefined && (lives.get(key) ?? []).some(l => l.at > from && l.state === (op === 'remove' ? 'removed' : 'created'));
        return byPatch || byStep;
    };

    patches.forEach((p, k) => {
        if (!isObject(p)) return;
        const path = `/patches/${k}`;
        const skipped = skippedOf(p) !== undefined;
        const at = typeof p.path === 'string' ? p.path : undefined;
        const target = isObject(p.target) ? p.target : undefined;
        const targetKey = target ? keyOf(target) : undefined;

        // rule 8: an add without path creates the individual its target names
        if (p.op === 'add' && at === undefined && p.value !== undefined) {
            if (!isIndividual(p.value)) {
                report('error', 'GEN-ADD-VALUE', `${path}/value`, 'is not an individual ($entity and $id): an add without path creates an instance of its own, and its value is that individual');
            } else if (targetKey !== undefined && keyOf(p.value) !== targetKey) {
                report('error', 'GEN-ADD-TARGET', `${path}/value`, `is ${labelOf(p.value)}, and the target is ${labelOf(target!)}: the value of an add without path is the individual its target names ($entity, $id and $context)`);
            }
        }

        // the members of the format
        if (at !== undefined && at.startsWith('$')) {
            if (KEY_MEMBER.test(at)) {
                if (!skipped) report('error', 'GEN-PATCH-ID', `${path}/path`, `is ${at}: no patch changes an instance's identity, class or context; a patch that tries does not apply, and carries skipped`);
            } else if (!(p.op === 'set' && (at === '$label' || at === '$description'))) {
                report('warning', 'GEN-PATCH-PATH', `${path}/path`, `is ${at}, a member of the format: a patch reaches the slots of an instance, and a set also its $label and $description`);
            }
        }

        // the spelling of the path, and the shape its op allows
        checkPath(at, `${path}/path`);
        if (at !== undefined && SLOT_PATH.test(at) && !skipped) {
            const position = ENDS_WITH_POSITION.test(at);
            const shape =
                p.op === 'remove' && !position ? 'a remove with path ends with a position in a list of values (tags[2]); an instance is removed as a target, without path'
                : p.op === 'add' && position ? 'an add with path names the collection by its slot, without a position: the value becomes its last element'
                : p.op === 'relink' && position ? 'a relink names the reference itself: the whole list of references is its value'
                : undefined;
            if (shape) report('error', 'GEN-PATCH-SHAPE', `${path}/path`, `is ${at}: ${shape}`);
        }

        // the carried form holds the state the applied patches left
        if (!carried || skipped || targetKey === undefined) return;
        const there = present.get(targetKey);
        if (p.op === 'remove' && at === undefined) {
            if (there && !later(k, targetKey, 'add')) {
                report('warning', 'GEN-PATCH-TARGET', `${path}/target`, `is ${labelOf(target!)}, which this applied patch deletes, and it is still among the individuals (${there.path}): a deleted instance is no longer there, unless something later created it again`);
            }
        } else if (!there && !later(k, targetKey, 'remove')) {
            const what = p.op === 'add' && at === undefined ? 'which this applied patch creates' : 'which this applied patch edits';
            report('warning', 'GEN-PATCH-TARGET', `${path}/target`, `is ${labelOf(target!)}, ${what}, and it is not among the individuals: in the carried form it is there, unless something later deleted it or its owner`);
        }
    });

    // rule 7: in the carried form, every patch that applied has its edit step
    if (carried) {
        patches.forEach((p, k) => {
            if (isObject(p) && skippedOf(p) === undefined && !stepOfPatch.has(k)) {
                report('error', 'GEN-PATCH-STEP', `/patches/${k}`, `applied (it is not skipped), and no edit step names it: in the carried form, every patch that applied has its edit step`);
            }
        });
    }

    // --- the other slot paths ----------------------------------------------
    (Array.isArray(doc.checks) ? doc.checks : []).forEach((c, i) => {
        if (isObject(c)) checkPath(c.path, `/checks/${i}/path`);
    });
    (Array.isArray(doc.sameValues) ? doc.sameValues : []).forEach((v, i) => {
        if (isObject(v) && Array.isArray(v.pairs)) v.pairs.forEach((pair, j) => Array.isArray(pair) && pair.forEach((x, n) => checkPath(x, `/sameValues/${i}/pairs/${j}/${n}`)));
    });

    // --- the view ----------------------------------------------------------
    // only the carried form holds its whole log: in the recipe form a reader makes the edit steps when it replays
    const cursor = isObject(doc.view) ? doc.view.cursor : undefined;
    if (carried && typeof cursor === 'number' && cursor > log.length) {
        report('warning', 'GEN-CURSOR', '/view/cursor', `is ${cursor}, past the last step of the log (${log.length})`);
    }
    return out;
}
