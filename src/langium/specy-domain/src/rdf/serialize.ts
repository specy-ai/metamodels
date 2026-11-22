/**
 * Serializers of a projection: Turtle, TriG (one named graph per context) and
 * JSON-LD (against the hand-written context src/rdf/specy.context.jsonld).
 * Output is deterministic: subjects, predicates and objects are sorted, so a
 * model change is a readable diff.
 */
import { CONTEXT, CONTEXT_URL } from './generated/context.js';
import { RDF_TYPE, SPECY, XSD, cmp, sortTriples, type Term, type Triple } from './graph.js';
import type { Namespace, Projection } from './project.js';

const PN_LOCAL = /^[A-Za-z0-9_:]([A-Za-z0-9_.:-]*[A-Za-z0-9_:-])?$/;

interface Prefixes {
    compact(value: string): string;
    used: Set<string>;
    all: Namespace[];
}

function prefixes(namespaces: Namespace[]): Prefixes {
    const all = [{ prefix: 'specy', iri: SPECY }, { prefix: 'xsd', iri: XSD }, ...namespaces];
    const byLength = [...all].sort((a, b) => b.iri.length - a.iri.length);
    const used = new Set<string>();
    return {
        all,
        used,
        compact(value: string): string {
            for (const ns of byLength) {
                if (!value.startsWith(ns.iri)) continue;
                const local = value.slice(ns.iri.length);
                if (local === '' || !PN_LOCAL.test(local)) continue;
                used.add(ns.prefix);
                return `${ns.prefix}:${local}`;
            }
            return `<${value}>`;
        },
    };
}

function escapeShort(s: string): string {
    return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
}

/** Inside `"""…"""` a quote needs escaping only where it would close the string: before `""`, or last. */
function escapeLong(s: string): string {
    return s.replace(/\\/g, '\\\\').replace(/"(?=""|$)/g, '\\"').replace(/\r/g, '\\r');
}

function turtleTerm(t: Term, p: Prefixes): string {
    if (t.kind === 'iri') return p.compact(t.value);
    const dt = t.datatype;
    if (dt === `${XSD}integer` && /^-?\d+$/.test(t.value)) return t.value;
    if (dt === `${XSD}decimal` && /^-?\d+\.\d+$/.test(t.value)) return t.value;
    if (dt === `${XSD}boolean` && /^(true|false)$/.test(t.value)) return t.value;
    const lexical = t.value.includes('\n') ? `"""${escapeLong(t.value)}"""` : `"${escapeShort(t.value)}"`;
    return dt ? `${lexical}^^${p.compact(dt)}` : lexical;
}

function subjectBlocks(triples: Triple[], p: Prefixes, indent: string): string[] {
    const bySubject = new Map<string, Triple[]>();
    for (const t of [...triples].sort((a, b) => cmp(a.s, b.s))) {
        const list = bySubject.get(t.s);
        if (list) list.push(t);
        else bySubject.set(t.s, [t]);
    }
    const blocks: string[] = [];
    for (const [s, list] of bySubject) {
        const lines: string[] = [];
        let current: string | undefined;
        let objects: string[] = [];
        const flush = () => {
            if (current !== undefined) lines.push(`${indent}    ${current} ${objects.join(', ')}`);
        };
        for (const t of sortTriples(list)) {
            const pred = t.p === RDF_TYPE ? 'a' : p.compact(t.p);
            if (pred !== current) {
                flush();
                current = pred;
                objects = [];
            }
            objects.push(turtleTerm(t.o, p));
        }
        flush();
        blocks.push(`${indent}${p.compact(s)}\n${lines.join(' ;\n')} .`);
    }
    return blocks;
}

function header(p: Prefixes, banner: string): string {
    const lines = [`# ${banner}`, ''];
    for (const ns of p.all) if (p.used.has(ns.prefix)) lines.push(`@prefix ${ns.prefix}: <${ns.iri}> .`);
    return `${lines.join('\n')}\n\n`;
}

export function toTurtle(projection: Projection, banner: string): string {
    const p = prefixes(projection.namespaces);
    const body = subjectBlocks(projection.graph.triples, p, '').join('\n\n');
    return `${header(p, banner)}${body}\n`;
}

export function toTrig(projection: Projection, banner: string): string {
    const p = prefixes(projection.namespaces);
    const graphs = new Map<string, Triple[]>();
    for (const t of projection.graph.triples) {
        const list = graphs.get(t.g);
        if (list) list.push(t);
        else graphs.set(t.g, [t]);
    }
    const parts: string[] = [];
    for (const g of [...graphs.keys()].sort(cmp)) {
        parts.push(`${p.compact(g)} {\n${subjectBlocks(graphs.get(g)!, p, '    ').join('\n\n')}\n}`);
    }
    return `${header(p, banner)}${parts.join('\n\n')}\n`;
}

// ---------------------------------------------------------------------------
// JSON-LD
// ---------------------------------------------------------------------------

type TermDef = string | { '@type'?: string };

function coercion(local: string): string | undefined {
    const def = CONTEXT['@context'][local] as TermDef | undefined;
    return typeof def === 'object' ? def['@type'] : undefined;
}

function jsonValue(t: Term, local: string, p: Prefixes): unknown {
    const c = coercion(local);
    if (t.kind === 'iri') {
        // With "@type": "@vocab", a vocabulary term is written bare (API, Rejection, StringType).
        if (c === '@vocab' && t.value.startsWith(SPECY) && PN_LOCAL.test(t.value.slice(SPECY.length))) return t.value.slice(SPECY.length);
        const compact = p.compact(t.value);
        const id = compact.startsWith('<') ? t.value : compact;
        return c === '@vocab' || c === '@id' ? id : { '@id': id };
    }
    const dt = t.datatype;
    if (dt === undefined) return t.value;
    if (dt === `${XSD}integer` && /^-?\d+$/.test(t.value) && (c === undefined || c === 'xsd:integer')) return Number(t.value);
    if (dt === `${XSD}boolean` && (c === undefined || c === 'xsd:boolean')) return t.value === 'true';
    if (c === `xsd:${dt.slice(XSD.length)}`) return t.value;
    return { '@value': t.value, '@type': `xsd:${dt.slice(XSD.length)}` };
}

export function toJsonLd(projection: Projection, options: { inlineContext?: boolean } = {}): string {
    const p = prefixes(projection.namespaces);
    const nodes: Record<string, unknown>[] = [];
    for (const [s, list] of projection.graph.bySubject()) {
        const node: Record<string, unknown> = { '@id': p.compact(s).replace(/^<(.*)>$/, '$1') };
        const types: string[] = [];
        const props = new Map<string, unknown[]>();
        for (const t of sortTriples(list)) {
            if (t.p === RDF_TYPE && t.o.kind === 'iri' && t.o.value.startsWith(SPECY)) {
                types.push(t.o.value.slice(SPECY.length));
                continue;
            }
            const local = t.p.startsWith(SPECY) ? t.p.slice(SPECY.length) : t.p;
            const values = props.get(local) ?? [];
            values.push(jsonValue(t.o, local, p));
            props.set(local, values);
        }
        if (types.length) node['@type'] = types.length === 1 ? types[0] : types;
        for (const [k, v] of props) node[k] = v.length === 1 ? v[0] : v;
        nodes.push(node);
    }
    const local: Record<string, string> = {};
    for (const ns of projection.namespaces) if (p.used.has(ns.prefix)) local[ns.prefix] = ns.iri;
    const context = [options.inlineContext ? CONTEXT['@context'] : CONTEXT_URL, local];
    return `${JSON.stringify({ '@context': context, '@graph': nodes }, null, 2)}\n`;
}
