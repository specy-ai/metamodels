/**
 * The RDF projection (src/rdf/, src/rdf/DESIGN.md): what `specy rdf` writes.
 *
 * SHACL validation and the SPARQL queries run in src/rdf/check.sh (pySHACL);
 * here: no silent loss over the whole example corpus, the IRI scheme and its
 * stability, determinism, and the vocabulary / JSON-LD context agreement.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DomainFile } from '../src/generated/ast.js';
import { parseText } from '../src/formats/kit/parse.js';
import { Coverage } from '../src/rdf/coverage.js';
import { CONTEXT } from '../src/rdf/generated/context.js';
import { SPECY } from '../src/rdf/graph.js';
import { project, type ProjectInput, type ProjectOptions } from '../src/rdf/project.js';
import { toJsonLd, toTurtle } from '../src/rdf/serialize.js';

/**
 * The tests here parse whole models, the corpus's largest included, on a shared
 * machine that may be loaded: a timeout sized for that, so a failure says
 * something about the code, not about the load.
 */
const CORPUS = { timeout: 180_000 };

const repo = resolve(import.meta.dirname, '../../../..');
const examples = join(repo, 'examples');
const vocabulary = readFileSync(join(repo, 'src/rdf/specy.ttl'), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (name.endsWith('.domain')) out.push(p);
    }
    return out.sort();
}

async function input(fileName: string, text: string): Promise<ProjectInput & { syntaxErrors: number }> {
    const parsed = await parseText<DomainFile>(fileName, text, { fileName });
    const doc = parsed.ast.$document;
    return { fileName, text, ast: parsed.ast, syntaxErrors: (doc?.parseResult.lexerErrors.length ?? 0) + (doc?.parseResult.parserErrors.length ?? 0) };
}

async function projectText(text: string, fileName = 'model.domain', options: ProjectOptions = {}) {
    return project([await input(fileName, text)], options);
}

const subjects = (p: ReturnType<typeof project>) => new Set(p.graph.triples.map(t => t.s));
const objects = (p: ReturnType<typeof project>, s: string, local: string) =>
    p.graph.triples.filter(t => t.s === s && t.p === SPECY + local).map(t => t.o.value);

/** Terms the vocabulary declares, by kind. */
function declared(kind: 'ObjectProperty' | 'DatatypeProperty'): Set<string> {
    return new Set([...vocabulary.matchAll(new RegExp(`^specy:(\\w+)\\s+a\\s+owl:${kind}`, 'gm'))].map(m => m[1]));
}

const SMALL = `
organization Acme {
    context Sales (sales) {
        module Orders {
            // NOTE: kept for the audit trail
            command PlaceOrder {
                identity commandId : uuid
                fields { customerId : uuid  managerSlug : string required }
            }
            aggregate Order {
                identity id : uuid
                fields { status : string }
                entities { OrderLine }
                operations {
                    "Place an order" on PlaceOrder { emits OrderPlaced { id = command.commandId } }
                }
            }
            entity OrderLine { identity lineId : uuid  fields { sku : string } }
            aggregate Manager {
                identity slug : string
                fields { name : string }
                entities { OrderLine }
            }
            event OrderPlaced { fields { id : uuid } }
        }
    }
}
`;

describe('rdf: no silent loss', CORPUS, () => {
    const files = walk(examples).filter(f => !f.startsWith(join(examples, 'ride-now')));

    for (const file of files) {
        it(`${relative(examples, file)}: every AST property reaches the graph`, async () => {
            const one = await input(relative(repo, file), readFileSync(file, 'utf8'));
            expect(one.syntaxErrors).toBe(0);
            const coverage = new Coverage();
            const p = project([one], { coverage });
            expect(coverage.uncovered(one.ast)).toEqual([]);
            expect(p.diagnostics.filter(d => d.severity === 'error').map(d => d.message)).toEqual([]);
        });
    }

    it('ride-now: six files, one organization, names resolved across them', async () => {
        const dir = join(examples, 'ride-now');
        const inputs = await Promise.all(readdirSync(dir).filter(n => n.endsWith('.domain')).sort().map(n => input(`ride-now/${n}`, readFileSync(join(dir, n), 'utf8'))));
        const coverage = new Coverage();
        const p = project(inputs, { coverage, org: 'ridenow' });
        for (const i of inputs) expect(coverage.uncovered(i.ast)).toEqual([]);
        expect(p.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
        expect(p.diagnostics.filter(d => /resolves to no definition/.test(d.message))).toEqual([]);
    });
});

describe('rdf: the IRI scheme', CORPUS, () => {
    it('organization, context shortname and name; members hang off their parent', async () => {
        const p = await projectText(SMALL);
        const s = subjects(p);
        expect(s.has('https://specy.ai/m/acme')).toBe(true);
        expect(s.has('https://specy.ai/m/acme/sales')).toBe(true);
        expect(s.has('https://specy.ai/m/acme/sales/module.Orders')).toBe(true);
        expect(s.has('https://specy.ai/m/acme/sales/PlaceOrder')).toBe(true);
        expect(s.has('https://specy.ai/m/acme/sales/PlaceOrder.customerId')).toBe(true);
        expect(s.has('https://specy.ai/m/acme/sales/Order.op.PlaceOrder')).toBe(true);
    });

    it('does not depend on the file name or on the module', async () => {
        const moved = SMALL.replace('module Orders {', 'module Ordering {');
        const a = await projectText(SMALL, 'a/orders.domain');
        const b = await projectText(moved, 'z/elsewhere/renamed.domain');
        const cmd = 'https://specy.ai/m/acme/sales/PlaceOrder';
        expect(subjects(b).has(cmd)).toBe(true);
        expect(objects(b, cmd, 'hasField')).toEqual(objects(a, cmd, 'hasField'));
        expect(objects(b, cmd, 'belongsTo')).toEqual(['https://specy.ai/m/acme/sales/module.Ordering']);
    });

    it('a rename keeps its IRI with meta { iri = "OldName" }, children included', async () => {
        const renamed = SMALL.replace('command PlaceOrder {', 'command SubmitOrder meta { iri = "PlaceOrder" } {').replace('on PlaceOrder', 'on SubmitOrder');
        const p = await projectText(renamed);
        const cmd = 'https://specy.ai/m/acme/sales/PlaceOrder';
        expect(objects(p, cmd, 'name')).toEqual(['SubmitOrder']);
        expect(subjects(p).has(`${cmd}.customerId`)).toBe(true);
        expect(objects(p, 'https://specy.ai/m/acme/sales/Order.op.SubmitOrder', 'handles')).toEqual([cmd]);
    });

    it('elided containers take --org / --context, else the `_` segment', async () => {
        const bare = 'module M { command DoIt { identity id : uuid fields { } } }';
        expect(subjects(await projectText(bare)).has('https://specy.ai/m/_/_/DoIt')).toBe(true);
        expect(subjects(await projectText(bare, 'm.domain', { org: 'acme', context: 'ops' })).has('https://specy.ai/m/acme/ops/DoIt')).toBe(true);
    });

    it('two elements on one IRI are reported, never merged silently', async () => {
        const clash = SMALL.replace('entities { OrderLine }\n                operations', 'entities { OrderLine }\n references { status : OrderLine 0..1 }\n                operations');
        const one = await input('clash.domain', clash);
        expect(one.syntaxErrors).toBe(0);
        const p = project([one]);
        expect(p.diagnostics.some(d => d.severity === 'error' && d.message.includes('/sales/Order.status>'))).toBe(true);
    });
});

describe('rdf: content', CORPUS, () => {
    it('a key field links to the entity whose identity it holds, and keeps its type', async () => {
        const p = await projectText(SMALL);
        const f = 'https://specy.ai/m/acme/sales/PlaceOrder.managerSlug';
        expect(objects(p, f, 'refersTo')).toEqual(['https://specy.ai/m/acme/sales/Manager']);
        expect(objects(p, f, 'typeExpression')).toEqual(['string']);
    });

    it('a `// NOTE:` comment becomes specy:note on the element below it', async () => {
        const p = await projectText(SMALL);
        expect(objects(p, 'https://specy.ai/m/acme/sales/PlaceOrder', 'note')).toEqual(['kept for the audit trail']);
    });

    it('the derived is not stored: no command target, no raised-by, no start state', async () => {
        const p = await projectText(SMALL);
        const predicates = new Set(p.graph.triples.map(t => t.p.replace(SPECY, '')));
        for (const derived of ['targets', 'triggers', 'raisedBy', 'produces', 'initialState', 'owns']) expect(predicates.has(derived)).toBe(false);
    });

    it('every predicate and class used on trainings is declared in specy.ttl', async () => {
        const file = join(examples, 'trainings/trainings.domain');
        const p = project([await input('trainings.domain', readFileSync(file, 'utf8'))]);
        const terms = new Set([...vocabulary.matchAll(/^specy:(\w+)\s+a\s/gm)].map(m => m[1]));
        const used = new Set<string>();
        for (const t of p.graph.triples) {
            if (t.p.startsWith(SPECY)) used.add(t.p.slice(SPECY.length));
            if (t.o.kind === 'iri' && t.o.value.startsWith(SPECY)) used.add(t.o.value.slice(SPECY.length));
        }
        expect([...used].filter(u => !terms.has(u))).toEqual([]);
    });

    it('is deterministic', async () => {
        const banner = 'test';
        expect(toTurtle(await projectText(SMALL), banner)).toBe(toTurtle(await projectText(SMALL), banner));
        expect(toJsonLd(await projectText(SMALL))).toBe(toJsonLd(await projectText(SMALL)));
    });
});

describe('rdf: the JSON-LD context agrees with the vocabulary', () => {
    const terms = CONTEXT['@context'] as Record<string, unknown>;
    const coercion = (t: string) => (typeof terms[t] === 'object' ? (terms[t] as { '@type'?: string })['@type'] : undefined);

    it('every object property is a term coerced to @vocab', () => {
        for (const p of declared('ObjectProperty')) expect([p, coercion(p)]).toEqual([p, '@vocab']);
    });

    it('every datatype property is a term, never coerced to an IRI', () => {
        for (const p of declared('DatatypeProperty')) {
            expect(terms[p], p).toBeDefined();
            expect(coercion(p), p).not.toBe('@vocab');
        }
    });

    it('declares no term the vocabulary does not have', () => {
        const all = new Set([...declared('ObjectProperty'), ...declared('DatatypeProperty')]);
        const extra = Object.keys(terms).filter(k => !k.startsWith('@') && !['specy', 'xsd'].includes(k) && !all.has(k));
        expect(extra).toEqual([]);
    });
});
