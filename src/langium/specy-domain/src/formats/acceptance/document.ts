/**
 * Acceptance tests exported from a run (ACCEPTANCE-METAMODEL.md): a JSON document
 * (`<name>.acceptance.json`, YAML read too), not one of the five languages. It is
 * recognised, decoded and validated here: the schema
 * (`src/schemas/acceptance.schema.json`), then the rules the schema cannot express
 * (codes `ACC-*`, source `document`):
 *
 * - a test's steps, and the causes of each, are numbered as the source's steps,
 *   increasing, within `source.from` to `source.to` (ACC-STEP);
 * - a command's then has an outcome, an event's has none; a rejection is on a
 *   rejected step only, and what an accepted step did (transitions, changes,
 *   created, removed, returned, alerts) on an accepted one only; a reason on a
 *   rejection of kind precondition only (ACC-OUTCOME);
 * - causes go with a when that runs until quiet, or until an instant, whose then is
 *   its causes only (ACC-QUIET, ACC-OUTCOME);
 * - the given holds literal values only, and a reader's when names a drawn
 *   identity only once a then before it has bound it (ACC-BIND);
 * - a given that says it is complete has no slot it does not know (ACC-COMPLETE).
 *
 * It has no model: whether a command, a slot or a state exists is for the tools
 * that run the tests.
 */
import { parse as parseYaml } from 'yaml';
import type { Diagnostic } from '../kit/codec.js';
import { validateDocument } from '../kit/schema.js';
import { SCHEMAS } from '../generated/schemas.js';
import { ACCEPTANCE_SCHEMA } from '../../cli/version.js';

export { ACCEPTANCE_SCHEMA };

export type AcceptanceFormat = 'json' | 'yaml';

export interface AcceptanceReadResult {
    from: AcceptanceFormat;
    document?: Record<string, unknown>;
    diagnostics: Diagnostic[];
    ok: boolean;
}

const FILE_NAME = /\.acceptance\.(json|ya?ml)$/i;

/** `<name>.acceptance.json` (or `.yaml`, `.yml`). */
export function isAcceptanceFileName(fileName: string | undefined): boolean {
    return !!fileName && FILE_NAME.test(fileName);
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A decoded document that is acceptance tests: its `$schema` says so, or it has the members only they have. */
export function looksLikeAcceptance(doc: unknown): boolean {
    if (!isObject(doc)) return false;
    if (typeof doc.$schema === 'string') return /\/schemas\/acceptance\/\d+\.json$/.test(doc.$schema);
    return Array.isArray(doc.tests) && isObject(doc.source) && isObject(doc.model);
}

function formatOf(fileName: string | undefined, from: string | undefined, text: string): AcceptanceFormat | undefined {
    const f = from?.toLowerCase();
    if (f === 'json') return 'json';
    if (f === 'yaml' || f === 'yml') return 'yaml';
    if (f) return undefined;
    const ext = fileName ? /\.(json|ya?ml)$/i.exec(fileName)?.[1].toLowerCase() : undefined;
    if (ext) return ext === 'json' ? 'json' : 'yaml';
    if (fileName && /\.[A-Za-z]+$/.test(fileName)) return undefined;
    return text.trimStart().startsWith('{') ? 'json' : undefined;
}

function decode(format: AcceptanceFormat, text: string): { doc?: Record<string, unknown>; error?: string } {
    try {
        const v = format === 'json' ? JSON.parse(text) : parseYaml(text, { version: '1.2' });
        return isObject(v) ? { doc: v } : { error: `the ${format} document must be an object` };
    } catch (e) {
        return { error: `invalid ${format}: ${(e as Error).message.split('\n')[0]}` };
    }
}

/** Acceptance tests, by file name (`<name>.acceptance.json`) or by content; undefined for anything else. */
export function detectAcceptance(req: { text: string; fileName?: string; from?: string }): { from: AcceptanceFormat; doc?: Record<string, unknown>; error?: string } | undefined {
    const byName = isAcceptanceFileName(req.fileName);
    const from = formatOf(req.fileName, req.from, req.text);
    if (!from) return undefined;
    if (!byName && req.fileName && !/\.(json|ya?ml)$/i.test(req.fileName)) return undefined;
    const d = decode(from, req.text);
    if (byName) return { from, ...d };
    return d.doc && looksLikeAcceptance(d.doc) ? { from, doc: d.doc } : undefined;
}

/** Read acceptance tests from their text: decode, then validate (schema and document rules). */
export function readAcceptance(req: { text: string; fileName?: string; from?: string }): AcceptanceReadResult {
    const from = formatOf(req.fileName, req.from, req.text) ?? 'json';
    const d = decode(from, req.text);
    if (!d.doc) return { from, diagnostics: [{ severity: 'error', line: 1, column: 1, message: d.error ?? 'not acceptance tests', source: 'detect' }], ok: false };
    const diagnostics = validateAcceptance(d.doc);
    return { from, document: d.doc, diagnostics, ok: !diagnostics.some(x => x.severity === 'error') };
}

/** The schema's diagnostics, then the document rules' (ACC-*). */
export function validateAcceptance(doc: unknown): Diagnostic[] {
    const schema = validateDocument(SCHEMAS.acceptance, doc);
    return isObject(doc) ? [...schema, ...acceptanceRules(doc)] : schema;
}

const PLACEHOLDER = ['$bind', '$now', '$today', '$any'];
const isPlaceholder = (v: unknown): v is Record<string, unknown> => isObject(v) && Object.keys(v).length === 1 && PLACEHOLDER.includes(Object.keys(v)[0]);

/** Every placeholder in a value, with its JSON Pointer. */
function placeholders(v: unknown, at: string, out: { at: string; p: Record<string, unknown> }[] = []): { at: string; p: Record<string, unknown> }[] {
    if (isPlaceholder(v)) out.push({ at, p: v });
    else if (Array.isArray(v)) v.forEach((x, i) => placeholders(x, `${at}/${i}`, out));
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) placeholders(x, `${at}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`, out);
    return out;
}

const WHAT_IT_DID = ['transitions', 'changes', 'created', 'removed', 'returned', 'alerts'] as const;

function acceptanceRules(doc: Record<string, unknown>): Diagnostic[] {
    const out: Diagnostic[] = [];
    const report = (severity: 'error' | 'warning', code: string, path: string, message: string) => out.push({ severity, line: 1, column: 1, message: `${path} ${message}`, code, source: 'document' });
    const source = isObject(doc.source) ? doc.source : {};
    const from = typeof source.from === 'number' ? source.from : undefined;
    const to = typeof source.to === 'number' ? source.to : undefined;
    if (from !== undefined && to !== undefined && from > to) report('error', 'ACC-STEP', '/source', `runs from step ${from} to step ${to}: from is at most to`);

    (Array.isArray(doc.tests) ? doc.tests : []).forEach((test, t) => {
        if (!isObject(test)) return;
        const path = `/tests/${t}`;
        const given = isObject(test.given) ? test.given : {};
        // the given is a state: literal values only
        for (const { at } of placeholders(given.individuals, `${path}/given/individuals`)) {
            report('error', 'ACC-BIND', at, 'is a placeholder in the given: the given is a state, written with literal values');
        }
        if (given.complete === true && Array.isArray(given.notKnown) && given.notKnown.length) {
            report('error', 'ACC-COMPLETE', `${path}/given/notKnown`, 'names slots whose value is not known, and the given says it is complete');
        }
        const bound = new Set<string>();
        let last = 0;
        const visit = (entry: unknown, at: string, issued: boolean) => {
            if (!isObject(entry)) return;
            const when = isObject(entry.when) ? entry.when : {};
            const then = isObject(entry.then) ? entry.then : {};
            if (typeof entry.step === 'number') {
                if (entry.step <= last) report('error', 'ACC-STEP', `${at}/step`, `is ${entry.step}, after step ${last}: the steps of a test, and the causes of each, follow the source's order`);
                if ((from !== undefined && entry.step < from) || (to !== undefined && entry.step > to)) report('error', 'ACC-STEP', `${at}/step`, `is ${entry.step}, outside the steps the source exports (${from ?? '?'} to ${to ?? '?'})`);
                last = entry.step;
            }
            // a reader's when uses only what it gives or a then before it bound; a command the agenda issued may carry drawn values
            for (const { at: p, p: ph } of placeholders(when, `${at}/when`)) {
                if (typeof ph.$bind === 'string' && !bound.has(ph.$bind) && !issued) report('error', 'ACC-BIND', p, `names ${ph.$bind}, which no then before it binds: a drawn identity is bound where it first appears, in a then`);
                if (ph.$bind === undefined && !issued) report('error', 'ACC-BIND', p, 'is a placeholder in what a reader gives: a reader gives literal values');
            }
            const isCommand = typeof when.command === 'string';
            if (typeof when.runUntil === 'string') {
                for (const m of [...WHAT_IT_DID, 'outcome', 'rejection', 'events', 'calls'] as const) {
                    const v = then[m];
                    if (v !== undefined && !(Array.isArray(v) && v.length === 0)) report('error', 'ACC-OUTCOME', `${at}/then/${m}`, 'is on a run until an instant: what ran is its causes, each with its then');
                }
            }
            if (isCommand && then.outcome === undefined) report('error', 'ACC-OUTCOME', `${at}/then`, 'has no outcome: a command is accepted or rejected');
            if (!isCommand && then.outcome !== undefined) report('error', 'ACC-OUTCOME', `${at}/then/outcome`, 'is on an event: an event has no outcome');
            if (then.rejection !== undefined && then.outcome !== 'rejected') report('error', 'ACC-OUTCOME', `${at}/then/rejection`, `is on a step whose outcome is ${String(then.outcome ?? 'not stated')}: a rejection is on a rejected step`);
            if (then.outcome === 'rejected') {
                for (const m of WHAT_IT_DID) {
                    const v = then[m];
                    if (v !== undefined && !(Array.isArray(v) && v.length === 0)) report('error', 'ACC-OUTCOME', `${at}/then/${m}`, 'is on a rejected step: a refused command changes nothing');
                }
            }
            if (isObject(then.rejection) && then.rejection.reason !== undefined && then.rejection.kind !== 'precondition') {
                report('error', 'ACC-OUTCOME', `${at}/then/rejection/reason`, `is on a rejection of kind ${String(then.rejection.kind)}: only a precondition's reason is the model's (its rejects text); the others are the interpreter's words, never asserted`);
            }
            const causes = Array.isArray(then.causes) ? then.causes : [];
            if (causes.length && when.runUntilQuiet !== true && typeof when.runUntil !== 'string') report('error', 'ACC-QUIET', `${at}/then/causes`, 'lists steps the agenda ran, and the when neither runs until quiet nor runs until an instant: set runUntilQuiet');
            for (const { p } of placeholders(then, `${at}/then`)) if (typeof p.$bind === 'string') bound.add(p.$bind);
            causes.forEach((c, j) => visit(c, `${at}/then/causes/${j}`, true));
        };
        (Array.isArray(test.steps) ? test.steps : []).forEach((s, i) => visit(s, `${path}/steps/${i}`, false));
    });
    return out;
}
