/**
 * Normalizer: .synth AST -> the scenario JSON synthy consumes.
 *
 * The shape is synthy's `Scenario` (src/scenario/model.ts): populations as
 * `{ entity, count }` or `{ entity, per, exactly | min, max }`, outcomes with a
 * `kind` discriminator and `values` maps, givens, vocabulary, distributions,
 * options. It opens with
 * `$schema` (src/schemas/synth-scenario.schema.json, the same document stored as
 * JSON or YAML) and a `parser` header, like the domain JSON, and carries
 * `domain`, the model the scenario was written against, relative to the .synth file.
 *
 * Percentages become fractions (72% -> 0.72); numbers are numbers; dot-paths
 * are the text as written, since synthy resolves them again on its own index.
 * Keys come in the canonical order synthy's writer also uses (kind and name
 * first, the outcome's own fields in .synth order, description and satisfies
 * last), so the parser and synthy write the same bytes for the same scenario.
 */
import * as ast from '../generated/ast.js';
import { PARSER_VERSION, SYNTH_SCENARIO_SCHEMA } from './version.js';

export interface ScenarioJson {
    $schema: string;
    parser: { name: string; version: string };
    name: string;
    description?: string;
    domain: string;
    requirementsSource?: string;
    seed?: string | number;
    horizon?: { from: string; to: string };
    asOf?: string;
    populations: Record<string, unknown>[];
    outcomes?: Record<string, unknown>[];
    givens?: Record<string, unknown>[];
    pins?: Record<string, unknown>[];
    copies?: Record<string, unknown>[];
    vocabulary?: Record<string, unknown>;
    distributions?: Record<string, unknown>[];
    options?: Record<string, unknown>;
}

export function normalizeScenario(file: ast.SynthFile): ScenarioJson {
    const s = file.scenario;
    if (!s) return { $schema: SYNTH_SCENARIO_SCHEMA, parser: header(), name: '', domain: '', populations: [] };
    return compact({
        $schema: SYNTH_SCENARIO_SCHEMA,
        parser: header(),
        name: s.name,
        description: s.description?.text,
        domain: s.domainSource?.path,
        requirementsSource: s.requirementsSource?.path,
        satisfies: ids(s.satisfies),
        seed: s.seed ? (s.seed.number !== undefined ? numberOf(s.seed.number) : s.seed.text) : undefined,
        horizon: s.horizon ? { from: s.horizon.from, to: s.horizon.to } : undefined,
        asOf: s.asOf?.instant,
        populations: (s.populations?.populations ?? []).map(population),
        outcomes: s.outcomes ? s.outcomes.outcomes.map(outcome) : undefined,
        givens: s.givens ? s.givens.givens.map(given) : undefined,
        pins: s.pins ? s.pins.pins.map(pin) : undefined,
        copies: s.copies ? s.copies.copies.map(copy) : undefined,
        vocabulary: s.vocabulary ? vocabulary(s.vocabulary) : undefined,
        distributions: s.distributions && s.distributions.distributions.length ? s.distributions.distributions.map(distribution) : undefined,
        options: s.options ? options(s.options) : undefined,
    }) as ScenarioJson;
}

function header() {
    return { name: 'specy-synth', version: PARSER_VERSION };
}

function population(p: ast.PopulationDecl): Record<string, unknown> {
    const base: Record<string, unknown> = { entity: p.entity?.$refText };
    if (p.count !== undefined) base.count = numberOf(p.count);
    if (p.parent) {
        base.per = p.parent.$refText;
        if (p.exactly !== undefined) base.exactly = numberOf(p.exactly);
        if (p.range !== undefined) {
            const [min, max] = p.range.split('..');
            base.min = numberOf(min);
            base.max = /[nN]/.test(max) ? undefined : numberOf(max);
        }
    }
    base.since = p.since;
    base.clock = p.clock?.$refText;
    base.description = p.description?.text;
    return compact(base);
}

function outcome(o: ast.OutcomeDecl): Record<string, unknown> {
    if (ast.isCurveOutcome(o)) {
        const counts = o.points.every(p => p.rows !== undefined) && o.points.length > 0 ? Object.fromEntries(o.points.map(p => [p.key, numberOf(p.rows!)])) : undefined;
        return compact({ kind: 'curve', name: o.name, measure: path(o.measure), by: path(o.by), period: o.period, alpha: opt(o.alpha), values: Object.fromEntries(o.points.map(p => [p.key, numberOf(p.value)])), counts, description: o.description?.text, satisfies: ids(o.satisfies) });
    }
    if (ast.isTotalOutcome(o)) {
        return compact({ kind: 'total', name: o.name, measure: path(o.measure), value: numberOf(o.value), alpha: opt(o.alpha), description: o.description?.text, satisfies: ids(o.satisfies) });
    }
    if (ast.isShareOutcome(o)) {
        const split = (entries: ast.ShareEntry[]) => Object.fromEntries(entries.map(e => [e.member?.$refText ?? e.literal, fraction(e.value)]));
        const values = o.given ? Object.fromEntries(o.groups.map(g => [g.member?.$refText ?? g.literal, split(g.shares)])) : split(o.shares);
        return compact({ kind: 'share', name: o.name, dimension: path(o.dimension), given: o.given ? path(o.given) : undefined, values, description: o.description?.text, satisfies: ids(o.satisfies) });
    }
    if (ast.isMixOutcome(o)) {
        return compact({ kind: 'mix', name: o.name, machine: path(o.machine), values: Object.fromEntries(o.states.map(e => [e.state?.$refText, fraction(e.value)])), description: o.description?.text, satisfies: ids(o.satisfies) });
    }
    if (ast.isRateOutcome(o)) {
        const predicate = ratePredicate(o.predicate);
        if (o.value) return compact({ kind: 'rate', name: o.name, predicate, values: fraction(o.value), description: o.description?.text, satisfies: ids(o.satisfies) });
        return compact({ kind: 'rate', name: o.name, predicate, by: o.by ? path(o.by) : undefined, period: o.period, values: Object.fromEntries(o.points.map(pt => [pt.key, fraction(pt.value)])), description: o.description?.text, satisfies: ids(o.satisfies) });
    }
    return compact({ kind: 'rollup', name: o.name, total: path(o.total), parts: path(o.parts), description: o.description?.text, satisfies: ids(o.satisfies) });
}

function given(g: ast.GivenDecl): Record<string, unknown> {
    return compact({
        entity: g.entity?.$refText,
        rows: g.csv === undefined && g.json === undefined ? g.rows.map(row) : undefined,
        csv: g.csv,
        json: g.json,
        columns: g.columns.length ? Object.fromEntries(g.columns.map(c => [c.steps.map(st => st.target?.$refText ?? '').join('.'), c.source])) : undefined,
        description: g.description?.text,
    });
}

/**
 * A pin: key, entity, copyOf, id, in, label, description, values, links, history,
 * notes (the order of SYNTH-METAMODEL.md, Pin). Values are slot paths to values
 * in a given row's spelling: `none` is null, a member a text, and a value taken
 * from another pin `{ "$pin": "key.path" }`.
 */
function pin(p: ast.PinDecl): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    const links: Record<string, unknown> = {};
    const history: Record<string, unknown>[] = [];
    const notes: Record<string, unknown>[] = [];
    for (const e of p.entries) {
        if (ast.isPinValue(e)) {
            const v = pinValue(e.value);
            // a description labels a value taken from another pin, the pair it makes
            values[e.steps.map(st => st.target?.$refText ?? '').join('.')] = e.description && v && typeof v === 'object' && '$pin' in v ? { ...v, description: e.description.text } : v;
        }
        else if (ast.isPinLink(e)) links[e.slot?.$refText ?? ''] = e.many ? [...e.targets] : e.targets[0] === 'none' ? null : e.targets[0];
        else if (ast.isPinHistory(e)) history.push(...e.moves.map(m => compact({ state: m.machine ? `${m.machine}.${m.state}` : m.state, at: m.at, on: m.operation })));
        else if (ast.isPinNote(e)) notes.push(compact({ path: e.steps.length ? e.steps.join('.') : undefined, label: e.label, detail: e.detail, holds: e.broken ? false : undefined }));
    }
    return compact({
        key: p.key,
        entity: p.entity?.$refText,
        copyOf: p.copyOf,
        id: p.id ? (p.id.number !== undefined ? numberOf(p.id.number) : p.id.text) : undefined,
        in: p.owner !== undefined ? `${p.owner}.${p.slot ?? ''}` : undefined,
        label: p.label,
        description: p.description?.text,
        values: Object.keys(values).length ? values : undefined,
        links: Object.keys(links).length ? links : undefined,
        history: history.length ? history : undefined,
        notes: notes.length ? notes : undefined,
    });
}

function pinValue(v: ast.PinValueExpr | undefined): unknown {
    if (!v) return null;
    if (ast.isPinText(v) || ast.isPinTemporal(v)) return v.value;
    if (ast.isPinNumber(v)) return numberOf(v.value);
    if (ast.isPinBoolean(v)) return v.value === 'true';
    if (ast.isPinNull(v)) return null;
    if (ast.isPinObject(v)) return v.row ? row(v.row) : {};
    if (ast.isPinList(v)) return v.list ? v.list.items.map(rowValue) : [];
    // a word: none, an enum member, or key.path, the value another pin holds
    if (v.steps.length) return { $pin: [v.word, ...v.steps].join('.') };
    return v.word === 'none' ? null : v.word;
}

/**
 * A copy: target, source, where, refresh or after, description, fields (the
 * order of SYNTH-METAMODEL.md, Copy). Paths and the condition are read on the
 * source row, written as they are; the condition in a rate predicate's spelling.
 */
function copy(c: ast.CopyDecl): Record<string, unknown> {
    return compact({
        target: c.target?.$refText,
        source: c.source?.$refText,
        where: c.where ? copyWhere(c.where) : undefined,
        refresh: c.refresh ? compact({ every: c.refresh.daily ? '1d' : c.refresh.every, at: c.refresh.at }) : undefined,
        after: c.after ? compact({ min: c.after.min, max: c.after.max }) : undefined,
        description: c.description?.text,
        // always written, empty when the model's read-only entity gives the mapping
        fields: c.fields.map(f =>
            compact({
                field: f.steps.map(st => st.target?.$refText ?? '').join('.'),
                from: f.from ? copyPath(f.from) : undefined,
                drift: f.omitted ? compact({ kind: 'omitted', rate: f.rate ? fraction(f.rate) : undefined }) : f.drift ? compact({ kind: f.drift.kind, rate: f.drift.rate ? fraction(f.drift.rate) : undefined }) : undefined,
            }),
        ),
    });
}

function copyPath(p: ast.CopyPath): string {
    return p.steps.map(st => st.target?.$refText ?? '').join('.');
}

/** A copy's condition in the one spelling of a rate's predicate (ratePredicate), its paths read on the source row. */
export function copyWhere(e: ast.CopyWhere | undefined, parent?: 'and' | 'or' | 'not'): string {
    if (!e) return '';
    if (ast.isCopyCondition(e)) {
        const value = e.member ?? e.literal;
        return value === undefined ? copyPath(e.path) : `${copyPath(e.path)} ${e.op ?? '='} ${value}`;
    }
    if (ast.isCopyNot(e)) return `not ${copyWhere(e.operand, 'not')}`;
    const k = e.op as 'and' | 'or';
    const s = `${copyWhere(e.left, k)} ${k} ${copyWhere(e.right, k)}`;
    return parent === 'not' || (parent === 'and' && k === 'or') ? `(${s})` : s;
}

function vocabulary(v: ast.VocabularyBlock): Record<string, unknown> | undefined {
    const out = compact({
        locale: v.locale,
        pack: v.pack,
        words: v.words.length
            ? v.words.map(w => compact({ field: path(w.field), file: w.file, values: w.file === undefined ? [...w.values] : undefined, description: w.description?.text }))
            : undefined,
        grammars: v.grammars.length ? v.grammars.map(g => compact({ field: path(g.field), file: g.file, by: g.by ? path(g.by) : undefined, description: g.description?.text })) : undefined,
        // after words, so a document without bindings keeps its bytes
        bindings: v.bindings.length ? v.bindings.map(b => compact({ target: path(b.target), kind: b.kind, description: b.description?.text })) : undefined,
    });
    return Object.keys(out).length ? out : undefined;
}

function distribution(d: ast.DistributionDecl): Record<string, unknown> {
    return compact({
        field: path(d.field),
        when: d.when ? { field: path(d.when.field), value: scalar(d.when.value) } : undefined,
        shape: d.shape,
        median: opt(d.median),
        sigma: opt(d.sigma),
        exponent: opt(d.exponent),
        source: d.shape === 'from' && d.source ? path(d.source) : undefined,
        values: d.shape === 'among' ? amongValues(d.values) : undefined,
        description: d.description?.text,
    });
}

/** A condition's or an among's value: a text (quoted, or an identifier naming a member), a number, a boolean. */
export function scalar(v: ast.ScalarValue | undefined): string | number | boolean {
    if (!v) return '';
    if (v.text !== undefined) return v.text;
    if (v.bool !== undefined) return v.bool === 'true';
    if (v.number !== undefined) return numberOf(v.number);
    return v.member ?? '';
}

/** `among [ a, b ]` is a list; `among [ a: 70%, b: 30% ]` a map of value -> fraction. */
function amongValues(values: ast.AmongValue[]): unknown {
    if (values.some(x => x.weight)) return Object.fromEntries(values.map(x => [String(scalar(x.value)), x.weight ? fraction(x.weight) : undefined]));
    return values.map(x => scalar(x.value));
}

function row(r: ast.RowLiteral): Record<string, unknown> {
    return Object.fromEntries(r.entries.map(e => [e.key, rowValue(e.value)]));
}

function rowValue(v: ast.RowValue): unknown {
    if (ast.isRowString(v)) return v.value;
    if (ast.isRowNumber(v)) return numberOf(v.value);
    if (ast.isRowBoolean(v)) return v.value === 'true';
    if (ast.isRowNull(v)) return null;
    if (ast.isRowArray(v)) return v.items.map(rowValue);
    return row(v);
}

/**
 * A rate's predicate in the one spelling synthy writes back (src/scenario/predicate.ts):
 * single spaces, `not X`, parentheses only where an `or` sits under an `and` or a `not`,
 * or an `and` under a `not`.
 */
export function ratePredicate(e: ast.RateExpr | undefined, parent?: 'and' | 'or' | 'not'): string {
    if (!e) return '';
    if (ast.isRatePredicate(e)) {
        const value = e.member ? e.member.$refText : e.literal;
        return value === undefined ? path(e.path) : `${path(e.path)} ${e.op ?? '='} ${value}`;
    }
    if (ast.isRateNot(e)) return `not ${ratePredicate(e.operand, 'not')}`;
    const k = e.op as 'and' | 'or';
    const s = `${ratePredicate(e.left, k)} ${k} ${ratePredicate(e.right, k)}`;
    return parent === 'not' || (parent === 'and' && k === 'or') ? `(${s})` : s;
}

/** Options in the canonical key order (alpha, decimals, nullRate, defaultDwell, dwell, reactionLatency, rejections, recurringEvents), whatever order the text uses. */
function options(o: ast.OptionsBlock): Record<string, unknown> {
    const out: Record<string, unknown> = { alpha: undefined, decimals: undefined, nullRate: undefined, defaultDwell: undefined, dwell: undefined, reactionLatency: undefined, rejections: undefined, recurringEvents: undefined };
    for (const e of o.entries) {
        if (ast.isAlphaOption(e)) out.alpha = numberOf(e.value);
        else if (ast.isDecimalsOption(e)) out.decimals = numberOf(e.value);
        else if (ast.isNullRateOption(e)) out.nullRate = fraction(e.value);
        else if (ast.isDefaultDwellOption(e)) out.defaultDwell = e.value;
        else if (ast.isReactionLatencyOption(e)) out.reactionLatency = e.value;
        else if (ast.isRejectionsOption(e)) out.rejections = numberOf(e.value);
        else if (ast.isRecurringEventsOption(e)) out.recurringEvents = e.value;
        else if (ast.isDwellBlock(e)) {
            const dwell: Record<string, string> = (out.dwell as Record<string, string>) ?? {};
            for (const d of e.entries) dwell[`${d.from}->${d.to}`] = d.duration;
            out.dwell = dwell;
        }
    }
    return compact(out);
}

/** The path as written: synthy resolves it on its own index. */
export function path(p: ast.SynthPath | undefined): string {
    if (!p) return '';
    return [p.root?.$refText ?? '', ...p.steps.map(s => s.target?.$refText ?? '')].join('.');
}

function fraction(f: ast.Fraction | undefined): number {
    const n = numberOf(f?.value);
    return f?.percent ? n / 100 : n;
}

function numberOf(text: string | undefined): number {
    return Number(text);
}

function opt(text: string | undefined): number | undefined {
    return text === undefined ? undefined : numberOf(text);
}

function ids(s: ast.SatisfiesDecl | undefined): string[] | undefined {
    return s && s.ids.length ? [...s.ids] : undefined;
}

function compact<T extends Record<string, unknown>>(o: T): T {
    for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
    return o;
}
