/**
 * The guard of an effect (parser 2.3.0; DOMAIN-METAMODEL.md, Guarded effect):
 * `when { predicate }` after a `creates`, a `sets`, an `emits` or a service
 * call, and after an `emits` of a transition. It parses into the parsed form as
 * `when`, prints back in the four encodings, is checked like any expression,
 * and reaches the RDF graph as a predicate of its operation.
 */
import { describe, expect, it } from 'vitest';
import type { DomainFile } from '../src/generated/ast.js';
import { codecFor, read, write } from '../src/formats/index.js';
import { parseText } from '../src/formats/kit/parse.js';
import { jsonDiff } from '../src/formats/kit/text.js';
import { Coverage } from '../src/rdf/coverage.js';
import { SPECY } from '../src/rdf/graph.js';
import { project } from '../src/rdf/project.js';

const TIMEOUT = 120_000; // a loaded shared machine: parsing takes seconds there

type Node = Record<string, any>;

const SHOP = `organization Shop {
    context Ordering (ord) {
        module Orders {
            command PlaceOrder {
                identity id : uuid
                fields { total : decimal  lines : list<string> }
            }
            event OrderPlaced { fields { orderId : uuid } }
            event LargeOrderPlaced { fields { orderId : uuid } }
            infrastructure service Notifier {
                operations {
                    notify(orderId: uuid, message: string)
                }
            }
            entity Review {
                identity id : uuid
                fields { orderId : uuid }
            }
            aggregate Order {
                identity id : uuid
                fields {
                    total : decimal
                    flagged : boolean
                    when : datetime optional
                    status : OrderStatus
                }
                operations {
                    "Place an order" on PlaceOrder {
                        unsafe
                        creates Order {
                            total = placeOrder.total
                            flagged = false
                        }
                        sets Order { flagged = true } when { Order.total >= 10000 }
                        creates Review { orderId = Order.id } when { Order.total >= 10000 }
                        emits OrderPlaced { orderId = Order.id }
                        emits LargeOrderPlaced { orderId = Order.id } when { Order.total >= 10000 }
                        emits LargeOrderPlaced when { Order.flagged }
                        Notifier.notify(Order.id, "A large order was placed") :: "Tell the desk" when { Order.total >= 10000 and Order.when is not defined }
                        foreach placeOrder.lines as line {
                            Notifier.notify(Order.id, line) when { line != "gift" }
                        }
                        sets Order { when = now() }
                    }
                }
                states {
                    machine Lifecycle {
                        state placed
                        [*] --> placed on "Place an order" {
                            emits LargeOrderPlaced { orderId = Order.id } when { Order.total >= 10000 }
                        }
                    }
                }
            }
            enum OrderStatus { placed }
        }
    }
}
`;

const LARGE = { left: { path: 'Order.total' }, op: '>=', right: { kind: 'number', value: '10000' } };

async function parsed(text = SHOP) {
    const r = await read({ text, fileName: 'shop.domain' });
    return { model: r.model as Node, diagnostics: r.diagnostics.map(d => `[${d.severity}] ${d.message}`) };
}

const order = (m: Node) => (m.organizations[0].contexts[0].modules[0].definitions.aggregates as Node[]).find(a => a.name === 'Order')!;

describe('the guard of an effect, in the parsed form', () => {
    it('reads the model clean', async () => {
        expect((await parsed()).diagnostics).toEqual([]);
    }, TIMEOUT);

    it('keeps the guard of a sets, a creates, an emits and a call as `when`', async () => {
        const detail = order((await parsed()).model).operations[0].detail as Node[];
        expect(detail.map(c => [c.kind, c.type ?? c.event ?? c.path ?? c.collection, c.when !== undefined])).toEqual([
            ['creates', 'Order', false],
            ['sets', 'Order', true],
            ['creates', 'Review', true],
            ['emits', 'OrderPlaced', false],
            ['emits', 'LargeOrderPlaced', true],
            ['emits', 'LargeOrderPlaced', true],
            ['serviceCall', 'Notifier.notify', true],
            ['foreach', 'placeOrder.lines', false],
            ['sets', 'Order', false],
        ]);
        expect(detail[1].when).toEqual(LARGE);
        expect(detail[2].when).toEqual(LARGE);
        expect(detail[4]).toEqual({ kind: 'emits', event: 'LargeOrderPlaced', assignments: [{ field: 'orderId', value: { path: 'Order.id' } }], when: LARGE });
        // an `emits` with no payload: the guard follows the event's name
        expect(detail[5]).toEqual({ kind: 'emits', event: 'LargeOrderPlaced', when: { path: 'Order.flagged' } });
        // after a call's description
        expect(detail[6]).toMatchObject({ description: 'Tell the desk', when: { left: LARGE, op: 'and', right: { kind: 'isNotDefined', path: 'Order.when' } } });
    }, TIMEOUT);

    it('reads a guard inside a foreach over its variable', async () => {
        const each = (order((await parsed()).model).operations[0].detail as Node[]).find(c => c.kind === 'foreach')!;
        expect(each.body).toEqual([expect.objectContaining({ kind: 'serviceCall', path: 'Notifier.notify', when: { left: { path: 'line' }, op: '!=', right: { kind: 'string', value: 'gift' } } })]);
    }, TIMEOUT);

    it('keeps the guard of an event a transition raises', async () => {
        const [start] = order((await parsed()).model).stateMachines[0].transitions as Node[];
        expect(start.emits).toEqual([{ kind: 'emits', event: 'LargeOrderPlaced', assignments: [{ field: 'orderId', value: { path: 'Order.id' } }], when: LARGE }]);
    }, TIMEOUT);

    it('leaves the events an operation may raise as they were: guarded or not', async () => {
        expect(order((await parsed()).model).operations[0].emits).toEqual(['OrderPlaced', 'LargeOrderPlaced', 'LargeOrderPlaced']);
    }, TIMEOUT);

    it('keeps `when` a name: a field, read by a guard', async () => {
        const m = (await parsed()).model;
        expect(order(m).fields.map((f: Node) => f.name)).toContain('when');
        expect((order(m).operations[0].detail as Node[]).at(-1)).toEqual({ kind: 'sets', type: 'Order', assignments: [{ field: 'when', value: { kind: 'call', path: { path: 'now' } } }] });
    }, TIMEOUT);
});

describe('the guard of an effect, in the four encodings', () => {
    it('prints after the clause it guards', async () => {
        const { model } = await parsed();
        const dsl = write(codecFor('domain'), model, 'dsl');
        expect(dsl).toContain('sets Order {\n              flagged = true\n            } when { Order.total >= 10000 }');
        expect(dsl).toContain('emits LargeOrderPlaced when { Order.flagged }');
        expect(dsl).toContain('Notifier.notify(Order.id, "A large order was placed") :: "Tell the desk" when { Order.total >= 10000 and Order.when is not defined }');
        expect(dsl).toContain('Notifier.notify(Order.id, line) when { line != "gift" }');
    }, TIMEOUT);

    it('round-trips through DSL, JSON, YAML and Markdown', async () => {
        const a = await read({ text: SHOP, fileName: 'shop.domain' });
        for (const format of ['dsl', 'json', 'yaml', 'markdown'] as const) {
            const text = write(codecFor('domain'), a.model, format);
            const ext = format === 'markdown' ? 'domain.md' : format === 'dsl' ? 'domain' : `domain.${format}`;
            const b = await read({ text, fileName: `shop.${ext}` });
            expect(b.diagnostics.map(d => `[${d.severity}] ${d.message}`), format).toEqual([]);
            expect(jsonDiff(a.model, b.model), format).toEqual([]);
        }
    }, TIMEOUT);

    it('writes an empty creates or sets with its guard', async () => {
        const { model, diagnostics } = await parsed(SHOP.replace('creates Review { orderId = Order.id } when', 'creates Review { } when'));
        expect(diagnostics).toEqual([]);
        const dsl = write(codecFor('domain'), model, 'dsl');
        expect(dsl).toContain('creates Review { } when { Order.total >= 10000 }');
        expect((await parsed(dsl)).diagnostics).toEqual([]);
    }, TIMEOUT);
});

describe('the guard of an effect, checked like any expression', () => {
    it('reports a name the guard reads that the model does not declare', async () => {
        const { diagnostics } = await parsed(SHOP.replace('when { Order.flagged }', 'when { vip }'));
        expect(diagnostics).toEqual([expect.stringMatching(/^\[warning\] vip names nothing in this model/)]);
    }, TIMEOUT);

    it('refuses an opaque guard in a strict context', async () => {
        const { diagnostics } = await parsed(SHOP.replace('when { Order.flagged }', 'when { opaque "the order was flagged by hand" }'));
        expect(diagnostics).toEqual([expect.stringMatching(/^\[error\] opaque "the order was flagged by hand" is legal in an observed context only/)]);
    }, TIMEOUT);

    it('takes an opaque guard in an observed context, as the finding `opaque`', async () => {
        const observed = SHOP.replace('context Ordering (ord) {', 'context Ordering (ord) observed {').replace('when { Order.flagged }', 'when { opaque "the order was flagged by hand" }');
        const { model, diagnostics } = await parsed(observed);
        expect(diagnostics.filter(d => !d.startsWith('[info]'))).toEqual([]);
        expect(diagnostics).toContainEqual(expect.stringMatching(/^\[info\] opaque: an opaque expression, "the order was flagged by hand"/));
        expect((order(model).operations[0].detail as Node[])[5].when).toEqual({ kind: 'opaque', text: 'the order was flagged by hand' });
    }, TIMEOUT);

    it('does not take a guard on a clause that is no effect', async () => {
        for (const [from, to] of [
            ['emits OrderPlaced { orderId = Order.id }', 'resolves Review from Order.id when { Order.flagged }'],
            ['sets Order { when = now() }', 'returns Order.total when { Order.flagged }'],
        ]) {
            expect(SHOP).toContain(from);
            const { diagnostics } = await parsed(SHOP.replace(from, to));
            expect(diagnostics.filter(d => d.startsWith('[error]')).length, to).toBeGreaterThan(0);
        }
    }, TIMEOUT);
});

describe('the guard of an effect, in the RDF graph', () => {
    const OP = 'https://specy.ai/m/shop/ord/Order.op.PlaceOrder';
    const NS = 'https://specy.ai/m/shop/ord/';

    async function graph() {
        const parsedFile = await parseText<DomainFile>('shop.domain', SHOP, { fileName: 'shop.domain' });
        const coverage = new Coverage();
        const p = project([{ fileName: 'shop.domain', text: SHOP, ast: parsedFile.ast }], { coverage });
        const objects = (s: string, local: string) => p.graph.triples.filter(t => t.s === s && t.p === SPECY + local).map(t => t.o.value);
        return { p, objects, uncovered: coverage.uncovered(parsedFile.ast) };
    }

    it('is one predicate per guarded clause, numbered in source order, with what it guards', async () => {
        const { p, objects, uncovered } = await graph();
        expect(uncovered).toEqual([]);
        expect(p.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
        const guards = objects(OP, 'effectGuard');
        expect(guards).toEqual([1, 2, 3, 4, 5, 6].map(n => `${OP}.when.${n}`));
        expect(guards.map(g => [objects(g, 'expression')[0], objects(g, 'guards')[0]?.replace(NS, '')])).toEqual([
            ['Order.total >= 10000', 'Order'],
            ['Order.total >= 10000', 'Review'],
            ['Order.total >= 10000', 'LargeOrderPlaced'],
            ['Order.flagged', 'LargeOrderPlaced'],
            ['Order.total >= 10000 and Order.when is not defined', 'Notifier.op.notify'],
            ['line != "gift"', 'Notifier.op.notify'],
        ]);
        for (const g of guards) expect(objects(g, 'type')).toEqual([]);
        expect(p.graph.triples.filter(t => t.s === guards[0] && t.p.endsWith('#type')).map(t => t.o.value)).toEqual([`${SPECY}Predicate`]);
    }, TIMEOUT);

    it('links a guard to the fields it reads, and leaves the effects asserted', async () => {
        const { objects } = await graph();
        expect(objects(`${OP}.when.4`, 'reads').map(r => r.replace(NS, '')).sort()).toEqual(['Order', 'Order.flagged']);
        // `emits` says the operation may raise the event, guarded or not
        expect(objects(OP, 'emits').map(e => e.replace(NS, '')).sort()).toEqual(['LargeOrderPlaced', 'OrderPlaced']);
        expect(objects(OP, 'body')[0]).toContain('emits LargeOrderPlaced when { Order.flagged }');
    }, TIMEOUT);

    it('hangs the guard of an event a transition raises off the transition', async () => {
        const { p, objects } = await graph();
        const transition = [...new Set(p.graph.triples.filter(t => t.p === SPECY + 'effectGuard' && t.s !== OP).map(t => t.s))];
        expect(transition).toHaveLength(1);
        expect(objects(transition[0], 'effectGuard')).toEqual([`${transition[0]}.when.1`]);
        expect(objects(`${transition[0]}.when.1`, 'guards')).toEqual([`${NS}LargeOrderPlaced`]);
    }, TIMEOUT);
});
