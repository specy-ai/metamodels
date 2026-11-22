/**
 * A minimal RDF graph: IRIs and literals only (the projection mints an IRI for
 * every node, so there are no blank nodes), each triple tagged with the named
 * graph it belongs to (one per bounded context, for TriG / N-Quads).
 */

export const SPECY = 'https://specy.ai/ns/domain#';
export const XSD = 'http://www.w3.org/2001/XMLSchema#';
export const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
export const RDF_TYPE = `${RDF}type`;

export interface Iri {
    readonly kind: 'iri';
    readonly value: string;
}

export interface Literal {
    readonly kind: 'literal';
    readonly value: string;
    /** Absent for a plain xsd:string. */
    readonly datatype?: string;
}

export type Term = Iri | Literal;

export interface Triple {
    readonly s: string;
    readonly p: string;
    readonly o: Term;
    /** The named graph (a context or organization IRI). */
    readonly g: string;
}

export const iri = (value: string): Iri => ({ kind: 'iri', value });
export const str = (value: string): Literal => ({ kind: 'literal', value });
export const bool = (value: boolean): Literal => ({ kind: 'literal', value: String(value), datatype: `${XSD}boolean` });
export const int = (value: number | string): Literal => ({ kind: 'literal', value: String(value), datatype: `${XSD}integer` });
export const dec = (value: number | string): Literal => ({ kind: 'literal', value: String(value), datatype: `${XSD}decimal` });
export const specy = (local: string): Iri => iri(SPECY + local);

/** A DSL literal (`"text"`, `42`, `1.5`, `true`) as a typed RDF literal. */
export function scalar(value: string, kind: 'string' | 'number' | 'boolean'): Literal {
    if (kind === 'boolean') return bool(value === 'true');
    if (kind === 'number') return /^-?\d+$/.test(value) ? int(value) : dec(value);
    return str(value);
}

function termKey(t: Term): string {
    return t.kind === 'iri' ? `<${t.value}>` : `"${t.value}"^^${t.datatype ?? ''}`;
}

export class Graph {
    readonly triples: Triple[] = [];
    private readonly keys = new Set<string>();

    add(s: string, p: string, o: Term, g: string): void {
        const key = `${s} ${p} ${termKey(o)}`;
        if (this.keys.has(key)) return;
        this.keys.add(key);
        this.triples.push({ s, p, o, g });
    }

    /** Subjects, sorted, each with its triples. */
    bySubject(triples: readonly Triple[] = this.triples): Map<string, Triple[]> {
        const map = new Map<string, Triple[]>();
        for (const t of [...triples].sort((a, b) => cmp(a.s, b.s))) {
            const list = map.get(t.s);
            if (list) list.push(t);
            else map.set(t.s, [t]);
        }
        return map;
    }

    has(s: string, p?: string): boolean {
        return this.triples.some(t => t.s === s && (p === undefined || t.p === p));
    }

    objects(s: string, p: string): Term[] {
        return this.triples.filter(t => t.s === s && t.p === p).map(t => t.o);
    }
}

export function cmp(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** rdf:type first, then predicates alphabetically, then objects. */
export function sortTriples(list: Triple[]): Triple[] {
    return [...list].sort((a, b) => {
        if (a.p !== b.p) {
            if (a.p === RDF_TYPE) return -1;
            if (b.p === RDF_TYPE) return 1;
            return cmp(a.p, b.p);
        }
        return cmp(termKey(a.o), termKey(b.o));
    });
}
