/**
 * A scenario's pins and copies (SYNTH-METAMODEL.md, Pin and Copy): the
 * conformance story examples/conformance/bakery-story.synth parses clean, its
 * document has the shape the page gives, and every rule the parser checks
 * against the model holds both ways: SYN-E027 (a pin that does not fit the
 * model), SYN-E028 (a pin against a population), SYN-W018 (a pinned value that
 * breaks a constraint), SYN-E029 (a copy that does not resolve or hold),
 * SYN-W019 (a projection without a schedule). The round trips in the four
 * encodings are test/formats.test.ts's, on the same file.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSynth, type ParseDiagnostic } from '../src/browser.js';
import { codecFor, read, write } from '../src/formats/index.js';
import { validateDocument } from '../src/formats/kit/schema.js';
import { isSynthIdent, keywordsSynthIdentRefuses } from '../src/formats/synth/ident.js';

const examples = resolve(import.meta.dirname, '../../../../examples/conformance');
const domainText = readFileSync(resolve(examples, 'bakery.domain'), 'utf8');
const storyText = readFileSync(resolve(examples, 'bakery-story.synth'), 'utf8');
const TIMEOUT = 60_000;

/** The story with some text replaced, parsed against the bakery model. */
async function variant(...edits: [string, string][]): Promise<ParseDiagnostic[]> {
    let text = storyText;
    for (const [from, to] of edits) {
        expect(text, `the story holds ${JSON.stringify(from)}`).toContain(from);
        text = text.replace(from, to);
    }
    return (await parseSynth(text, domainText, 'bakery-story.synth')).diagnostics;
}

const withCode = (ds: ParseDiagnostic[], code: string) => ds.filter(d => d.code === code).map(d => d.message);

/** A pins block of its own, replacing the story's. */
const PINS = /    pins \{[\s\S]*?\n    \}\n\n    copies/;
async function pins(block: string): Promise<ParseDiagnostic[]> {
    const text = storyText.replace(PINS, `    pins {\n${block}\n    }\n\n    copies`);
    return (await parseSynth(text, domainText, 'bakery-story.synth')).diagnostics;
}

describe('the bakery story', () => {
    it('parses clean against its model', async () => {
        const r = await parseSynth(storyText, domainText, 'bakery-story.synth');
        expect(r.diagnostics.map(d => `${d.line}: [${d.code}] ${d.message}`)).toEqual([]);
    }, TIMEOUT);

    it('gives the document the page describes', async () => {
        const doc = (await parseSynth(storyText, domainText, 'bakery-story.synth')).scenario as Record<string, any>;
        // after givens, pins then copies, before vocabulary
        expect(Object.keys(doc)).toEqual(['$schema', 'parser', 'name', 'description', 'domain', 'seed', 'horizon', 'populations', 'pins', 'copies', 'options']);
        expect(doc.pins.map((p: { key: string }) => p.key)).toEqual(['regular', 'newcomer', 'saturday', 'croissants', 'loaf', 'forgotten', 'nightly', 'typed']);
        expect(doc.pins[5].history[0]).toEqual({ state: 'OrderLifecycle.placed', at: '2026-03-09T17:00:00Z' });
        expect(doc.pins[6]).toEqual({ key: 'nightly', entity: 'PaidOrder', copyOf: 'saturday', label: "Saturday's order in the books" });
        expect(doc.pins[7]).toEqual({
            key: 'typed', entity: 'Invoice', copyOf: 'saturday', label: 'The invoice with a wrong total', description: '12.40 typed as 12.04',
            values: { amount: 12.04, note: null },
            notes: [{ path: 'amount', label: 'the invoice matches its order', detail: '12.04 against 12.40', holds: false }],
        });
        expect(doc.options).toEqual({ recurringEvents: 'with-effects' });
        expect(doc.pins[0]).toEqual({
            key: 'regular',
            entity: 'Customer',
            id: '0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e',
            label: 'The regular',
            description: 'comes every morning',
            values: { name: 'Sample regular', loyaltyCode: 'CRUMB-7' },
            links: { referredBy: null },
        });
        expect(doc.pins[1].values).toEqual({ loyaltyCode: { $pin: 'regular.loyaltyCode', description: 'the card the regular passed on' } });
        expect(doc.pins[2].values.total).toEqual({ amount: 12.4, currency: 'EUR' });
        expect(doc.pins[2].history[1]).toEqual({ state: 'paid', at: '2026-03-07T08:12:00Z', on: 'Pay' });
        expect(doc.pins[3]).toMatchObject({ key: 'croissants', entity: 'OrderLine', in: 'saturday.lines' });
        expect(doc.pins[5].notes).toEqual([{ label: 'nobody came for it', detail: 'cancelled the next morning' }]);
        expect(doc.copies[0]).toMatchObject({ target: 'PaidOrder', source: 'Order', where: 'status = paid or status = collected', refresh: { every: '1d', at: '02:00' } });
        expect(doc.copies[1]).toMatchObject({ target: 'Invoice', where: 'status = paid or status = collected', after: { min: '1d', max: '5d' } });
        expect(doc.copies[1].fields).toEqual([
            { field: 'orderId', from: 'id' },
            { field: 'amount', from: 'total.amount', drift: { kind: 'mistyped', rate: 0.02 } },
            { field: 'customerName', from: 'customer.name', drift: { kind: 'retyped', rate: 0.3 } },
            { field: 'note', drift: { kind: 'omitted', rate: 0.7 } },
        ]);
        expect(validateDocument(codecFor('synth').schema(), doc).map(d => d.message)).toEqual([]);
    }, TIMEOUT);

    it('prints back what it parsed, and reads the printed text into the same document', async () => {
        const a = await read({ text: storyText, fileName: resolve(examples, 'bakery-story.synth'), resolve: rel => readFileSync(resolve(examples, rel), 'utf8') });
        const printed = write(codecFor('synth'), a.model, 'dsl');
        expect(printed).toContain('newcomer = Customer label "The newcomer" {');
        expect(printed).toContain('loyaltyCode = regular.loyaltyCode :: "the card the regular passed on"');
        expect(printed).toContain('note amount "the invoice matches its order" "12.04 against 12.40" broken');
        expect(printed).toContain('recurring-events with-effects');
        expect(printed).toContain('cancelled at 2026-03-10T07:00:00Z on "cancel"');
        expect(printed).toContain('PaidOrder from Order where status = paid or status = collected refreshed daily at 02:00 :: "the nightly synchronization" {');
        expect(printed).toContain('note = omitted 70%');
        const markdown = write(codecFor('synth'), a.model, 'markdown');
        expect(markdown).toMatch(/## Pins\n\n```specy\nregular = Customer/);
        expect(markdown).toMatch(/## Copies\n\n```specy\nPaidOrder from Order/);
    }, TIMEOUT);
});

describe('pins: SYN-E027, a pin that does not fit the model', () => {
    it('keys are unique and never none', async () => {
        expect(withCode(await variant(['newcomer = Customer', 'regular = Customer']), 'SYN-E027')).toContain('The key regular names two pins; a pin\'s key is unique in the scenario.');
        expect(withCode(await pins('        none = Customer label "Nobody"'), 'SYN-E027')).toEqual(['none is the absent value and cannot name a pin; give the pin another key.']);
    }, TIMEOUT);

    it('an identity of the identity\'s type, taken once per class, never on a value type', async () => {
        expect(withCode(await variant(['id "0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e"', 'id "c-0001"']), 'SYN-E027')).toEqual(['The identity of Customer is a uuid; "c-0001" is not one.']);
        expect(withCode(await variant(['newcomer = Customer label', 'newcomer = Customer id "0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e" label']), 'SYN-E027')).toEqual([
            'newcomer and regular are both Customer 0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e: two pins of one class never share an identity.',
        ]);
        expect(withCode(await pins('        price = Money id "p-1"'), 'SYN-E027')).toEqual(['Money is a value type: its rows have no identity to give.']);
    }, TIMEOUT);

    it('values of the slot\'s kind, members of its enum, fixed on the pin\'s own class', async () => {
        const cases: [string, string, string][] = [
            ['quantity = 2', 'quantity = "two"', 'quantity = "two": a int takes a number.'],
            ['quantity = 2', 'quantity = 2.5', 'quantity = 2.5: int takes a whole number.'],
            ['product = "croissant"', 'product = croissant', 'product = croissant: a text is written in quotes ("croissant").'],
            ['placedAt = 2026-03-07T08:10:00Z', 'placedAt = "Saturday"', 'placedAt = "Saturday": an instant is written 2025-06-02T10:00:00Z.'],
            ['total = { amount: 12.40, currency: "EUR" }', 'total = { amount: 12.40, colour: "gold" }', 'total = a value { … }: Money has no member colour.'],
            ['total = { amount: 12.40, currency: "EUR" }', 'total = { amount: 12.40, curency: "EUR" }', "total = a value { … }: Money has no member curency. Did you mean 'currency'?"],
            ['total = { amount: 12.40, currency: "EUR" }', 'total = 12.40', 'total = 12.40: Money is a value: write it whole, { member: value, … }, or fix its members one by one (path.member = value).'],
            ['placedAt = 2026-03-07T08:10:00Z', 'status = shipped', 'status = shipped: shipped is not a member of OrderStatus.'],
            ['placedAt = 2026-03-07T08:10:00Z', 'status = payd', "status = payd: payd is not a member of OrderStatus. Did you mean 'paid'?"],
            ['placedAt = 2026-03-07T08:10:00Z', 'customer.name = "Sample"', 'customer.name goes through a reference: a pin fixes the slots of its own class; give the other instance a pin of its own and link it with ->.'],
            ['placedAt = 2026-03-07T08:10:00Z', 'customer = "regular"', 'customer is a reference: point it at a pin with customer -> key, or leave it empty with customer -> none.'],
        ];
        for (const [from, to, message] of cases) expect(withCode(await variant([from, to]), 'SYN-E027'), to).toEqual([message]);
        // an enum member bare or quoted, a date quoted, a value emptied with none
        expect(withCode(await variant(['placedAt = 2026-03-07T08:10:00Z', 'status = collected\n            paidAt = "2026-03-07T08:12:00Z"']), 'SYN-E027')).toEqual([]);
        expect(withCode(await variant(['placedAt = 2026-03-07T08:10:00Z', 'status = "collected"\n            paidAt = none']), 'SYN-E027')).toEqual([]);
    }, TIMEOUT);

    it('a value taken from another pin names a pin, a slot of its class, a value of the same type', async () => {
        expect(withCode(await variant(['loyaltyCode = regular.loyaltyCode', 'loyaltyCode = regulr.loyaltyCode']), 'SYN-E027')).toEqual(["regulr.loyaltyCode: no pin is keyed regulr. Did you mean 'regular'?"]);
        expect(withCode(await variant(['loyaltyCode = regular.loyaltyCode', 'loyaltyCode = regular.fidelity']), 'SYN-E027')).toEqual(['regular.fidelity: Customer has no such slot.']);
        expect(withCode(await variant(['quantity = 1', 'quantity = croissants.product']), 'SYN-E027')).toEqual(['quantity is int and croissants.product is string: a value taken from another pin is of the same type.']);
    }, TIMEOUT);

    it('a link points a reference at a pin of the class it accepts', async () => {
        const cases: [string, string, string][] = [
            ['referredBy -> regular', 'referredBy -> regulr', "referredBy -> regulr: no pin is keyed regulr. Did you mean 'regular'?"],
            ['customer -> regular', 'customer -> loaf', 'customer points at Customer; loaf is a OrderLine.'],
            ['customer -> regular', 'customer -> [ regular ]', 'customer points at one Customer: link it to one pin, not a list.'],
            ['referredBy -> regular', 'name -> regular', 'name is not a reference: fix its value with name = …'],
        ];
        for (const [from, to, message] of cases) expect(withCode(await variant([from, to]), 'SYN-E027'), to).toEqual([message]);
    }, TIMEOUT);

    it('in names a pin and one of its collections that holds the class', async () => {
        expect(withCode(await variant(['croissants = OrderLine in saturday.lines', 'croissants = OrderLine in sunday.lines']), 'SYN-E027')).toEqual(['in sunday.lines: no pin is keyed sunday.']);
        expect(withCode(await variant(['croissants = OrderLine in saturday.lines', 'croissants = OrderLine in saturday.customer']), 'SYN-E027')).toEqual(['customer is not a collection of Order.']);
        expect(withCode(await pins('        o = Order label "An order"\n        c = Customer in o.lines'), 'SYN-E027')).toEqual(['Order.lines holds OrderLine, not Customer.']);
    }, TIMEOUT);

    it('a history follows the machine: from [*], one transition at a time, on the operation named, instants in order', async () => {
        const cases: [string, string, string][] = [
            ['placed at 2026-03-07T08:10:00Z on "Place an order"', 'baked at 2026-03-07T08:10:00Z', 'baked is not a state of OrderLifecycle.'],
            ['placed at 2026-03-07T08:10:00Z on "Place an order"', 'placd at 2026-03-07T08:10:00Z', "placd is not a state of OrderLifecycle. Did you mean 'placed'?"],
            ['placed at 2026-03-07T08:10:00Z on "Place an order"\n', ''],
            ['paid at 2026-03-07T08:12:00Z on "Pay"\n', ''],
            ['paid at 2026-03-07T08:12:00Z on "Pay"', 'paid at 2026-03-07T08:12:00Z on "Collect"', 'on "Collect": placed --> paid is taken on "Pay".'],
            ['paid at 2026-03-07T08:12:00Z', 'paid at 2026-03-07T08:00:00Z', 'paid at 2026-03-07T08:00:00Z comes before placed at 2026-03-07T08:10:00Z: a history\'s instants never go back.'],
        ].filter(c => c.length === 3) as [string, string, string][];
        for (const [from, to, message] of cases) expect(withCode(await variant([from, to]), 'SYN-E027'), to).toEqual([message]);
        expect(withCode(await variant(['                placed at 2026-03-07T08:10:00Z on "Place an order"\n', '']), 'SYN-E027')).toEqual(['paid is not where OrderLifecycle starts: no transition [*] --> paid.']);
        expect(withCode(await variant(['                paid at 2026-03-07T08:12:00Z on "Pay"\n', '']), 'SYN-E027')).toEqual(['No transition of OrderLifecycle joins placed --> collected.']);
        expect(withCode(await variant(['referredBy -> none', 'referredBy -> none\n            history { active at 2026-03-01T09:00:00Z }']), 'SYN-E027')).toEqual(['Customer has no state machine: a history lists the states of one.']);
    }, TIMEOUT);

    it('a history may begin before the horizon, never after the snapshot', async () => {
        // the regular's first order, long before the month the scenario covers: an instance has a past
        expect(withCode(await variant(['placed at 2026-03-07T08:10:00Z on "Place an order"', 'placed at 2024-11-02T08:10:00Z on "Place an order"']), 'SYN-E027')).toEqual([]);
        // the horizon ends on 2026-04-01, the default as-of
        expect(withCode(await variant(['collected at 2026-03-07T09:30:00Z on "Collect"', 'collected at 2026-04-02T09:30:00Z on "Collect"']), 'SYN-E027')).toEqual([
            'collected at 2026-04-02T09:30:00Z lies after the snapshot (2026-04-01): at the instant the data is observed it has not happened yet.',
        ]);
        // an as-of earlier than the horizon's end is the snapshot
        const asOf = await variant(['horizon 2026-03-01 .. 2026-04-01', 'horizon 2026-03-01 .. 2026-04-01\n    as-of 2026-03-09T18:00:00Z']);
        expect(withCode(asOf, 'SYN-E027')).toEqual(['cancelled at 2026-03-10T07:00:00Z lies after the snapshot (2026-03-09T18:00:00Z): at the instant the data is observed it has not happened yet.']);
    }, TIMEOUT);

    it('a history names states of the class\'s first machine, alone or as Machine.state', async () => {
        expect(withCode(await variant(['OrderLifecycle.placed at', 'Lifecycle.placed at']), 'SYN-E027')).toEqual(['Lifecycle.placed: Order has no machine Lifecycle.']);
        expect(withCode(await variant(['OrderLifecycle.placed at', 'OrderLifecycle.baked at']), 'SYN-E027')).toEqual(['baked is not a state of OrderLifecycle.']);
    }, TIMEOUT);

    it('a value of the field the machine drives is the history\'s last state', async () => {
        expect(withCode(await variant(['placedAt = 2026-03-07T08:10:00Z', 'status = collected']), 'SYN-E027')).toEqual([]);
        expect(withCode(await variant(['placedAt = 2026-03-07T08:10:00Z', 'status = paid']), 'SYN-E027')).toEqual([
            'status = paid, and the history of saturday ends in collected: status follows OrderLifecycle, so its value is the last state.',
        ]);
    }, TIMEOUT);

    it('a description labels a value taken from another pin, and nothing else', async () => {
        expect(withCode(await variant(['name = "Sample regular"', 'name = "Sample regular" :: "as written on the card"']), 'SYN-E027')).toEqual([
            'name = … :: "as written on the card": a description labels a value taken from another pin (the pair it makes), not a value the pin states.',
        ]);
    }, TIMEOUT);

    it('a note names a slot of the class, or none', async () => {
        expect(withCode(await variant(['note total "the total', 'note totl "the total']), 'SYN-E027')).toEqual(['note totl: Order has no such slot.']);
    }, TIMEOUT);

    it('names that do not resolve carry SYN-E027 too', async () => {
        const ds = await variant(['newcomer = Customer label', 'newcomer = Customr label']);
        expect(ds.filter(d => d.severity === 'error').map(d => d.code)).toEqual(['SYN-E027']);
    }, TIMEOUT);
});

describe('pins of a copy\'s target: copy of a pinned source row', () => {
    it('names a pin of the copy\'s source class, once per target', async () => {
        expect(withCode(await variant(['nightly = PaidOrder copy of saturday', 'nightly = PaidOrder copy of saturdy']), 'SYN-E027')).toEqual(["copy of saturdy: no pin is keyed saturdy. Did you mean 'saturday'?"]);
        expect(withCode(await variant(['nightly = PaidOrder copy of saturday', 'nightly = PaidOrder copy of regular']), 'SYN-E028')).toEqual(['regular is a Customer, and PaidOrder copies Order.']);
        expect(withCode(await variant(['typed = Invoice copy of saturday', 'typed = Invoice copy of forgotten'], ['nightly = PaidOrder copy of saturday label', 'again = PaidOrder copy of saturday label "twice"\n        nightly = PaidOrder copy of saturday label']), 'SYN-E028')).toEqual([
            'nightly and again are both the PaidOrder copy of saturday: a source row has one copy.',
        ]);
        expect(withCode(await variant(['nightly = PaidOrder copy of saturday', 'nightly = Customer copy of saturday']), 'SYN-E028')).toEqual(['Customer is the target of no copy: copy of names the source row of a row some copy writes.']);
    }, TIMEOUT);

    it('a row of a copy\'s target says which source row it copies', async () => {
        expect(withCode(await variant(['nightly = PaidOrder copy of saturday', 'nightly = PaidOrder']), 'SYN-E028')).toEqual([
            'PaidOrder rows are copies of Order rows: say which one nightly copies with copy of <key>, a pin of Order.',
        ]);
    }, TIMEOUT);

    it('a projection\'s pin gives a label, a description and notes; a copy has no in, no history, no id of its own when the identity is copied', async () => {
        expect(withCode(await variant(['nightly = PaidOrder copy of saturday label "Saturday\'s order in the books"', 'nightly = PaidOrder copy of saturday label "Saturday\'s order in the books" {\n            total = 12.4\n            note "checked" "the books agree"\n        }']), 'SYN-E028')).toEqual([
            'PaidOrder is a projection, which follows its source: a pin of it gives a label, a description and notes, not values or links.',
        ]);
        expect(withCode(await variant(['nightly = PaidOrder copy of saturday', 'nightly = PaidOrder copy of saturday id "5f6e7d8c-9b0a-4f1e-8d2c-3b4a5f6e7d8c"']), 'SYN-E028')).toEqual([
            "PaidOrder's identity is copied from Order: the copy of saturday takes saturday's, give it no id.",
        ]);
        expect(withCode(await variant(['typed = Invoice copy of saturday', 'typed = Invoice copy of saturday id "INV-2026-031"']), 'SYN-E028')).toEqual([]);
        expect(withCode(await variant(['            amount = 12.04\n', '            amount = 12.04\n            history { placed at 2026-03-08T10:00:00Z }\n']), 'SYN-E028')).toEqual([
            'typed is a copy: it has no history of its own, its first step is the copy\'s.',
        ]);
    }, TIMEOUT);
});

describe('pins on a fictional shop: a queried projection, an unnamed collection, a parent without a collection', () => {
    const shop = `organization Shop :: "A fictional shop" {
    context Catalogue (cat) {
        module Products {
            entity Product {
                identity id : uuid
                fields {
                    name : string
                }
            }
            entity Review {
                identity id : uuid
                fields {
                    stars : int min(1) max(5)
                }
                references {
                    product : Product 1..1
                }
            }
            aggregate Bundle {
                identity id : uuid
                fields {
                    title : string
                }
                entities { BundleItem }
                invariants {
                    itemsCounted :: "Every item of a bundle has a quantity" {
                        every item in bundleItems { item.quantity > 0 }
                        enforcement rejection
                    }
                }
            }
            entity BundleItem {
                identity id : uuid
                fields {
                    quantity : int min(1)
                }
            }
        }
    }
    context Storefront (front) {
        module Shelves {
            read-only entity CatalogueEntry {
                sourced-from Catalogue
                synced-via synchronous-query
                identity id : uuid
                fields {
                    name : string
                }
            }
            entity Shelf {
                identity id : uuid
                fields {
                    label : string
                }
                references {
                    entry : CatalogueEntry 1..1
                }
            }
        }
    }
}
`;
    const story = `scenario ShopStory {
    domain-source "shop.domain"
    horizon 2026-01-01 .. 2026-02-01
    populations {
        Product    count 3
        Review     per Product 0..2
        Bundle     count 2
        BundleItem per Bundle 1..3
        Shelf      count 2
    }
    pins {
        lamp = Product label "Brass desk lamp" {
            name = "Brass desk lamp"
        }
        lampReview = Review {
            product -> lamp
            stars = 5
        }
        deskSet = Bundle label "Desk set" {
            note bundleItems "two items" "a lamp and a mat"
        }
        deskLamp = BundleItem in deskSet.bundleItems {
            quantity = 1
        }
        window = Shelf {
            entry -> lamp
        }
    }
    copies {
        CatalogueEntry from Product {
            name = name
        }
    }
}
`;
    const parse = async (scenario: string, domain = shop) => (await parseSynth(scenario, domain, 'shop-story.synth')).diagnostics;
    const edit = (...edits: [string, string][]) => edits.reduce((t, [from, to]) => {
        expect(t, `the story holds ${JSON.stringify(from)}`).toContain(from);
        return t.replace(from, to);
    }, story);

    it('reads clean', async () => {
        expect((await parse(story)).map(d => `[${d.code}] ${d.message}`)).toEqual([]);
    }, TIMEOUT);

    it('links a reference to a read-only entity read by synchronous query to a pin of its source', async () => {
        expect(withCode(await parse(edit(['entry -> lamp', 'entry -> deskSet'])), 'SYN-E027')).toEqual(['entry points at CatalogueEntry; deskSet is a Bundle.']);
        // without the scenario's copy, the reference names no source
        expect(withCode(await parse(edit(['    copies {\n        CatalogueEntry from Product {\n            name = name\n        }\n    }\n', ''])), 'SYN-E027')).toEqual(['entry points at CatalogueEntry; lamp is a Product.']);
    }, TIMEOUT);

    it('names an aggregate\'s unnamed collection as the model\'s expressions do, else after the child', async () => {
        expect(withCode(await parse(edit(['in deskSet.bundleItems', 'in deskSet.items'])), 'SYN-E027')).toEqual(['items is not a collection of Bundle.']);
        expect(withCode(await parse(edit(['note bundleItems "two items"', 'note items "two items"'])), 'SYN-E027')).toEqual(['note items: Bundle has no such slot.']);
        // no expression names it: the child's name with a lower-case initial
        const silent = shop.replace(/                invariants \{[\s\S]*?\n                \}\n            \}\n            entity BundleItem/, '            }\n            entity BundleItem');
        expect(silent).not.toContain('bundleItems');
        expect(withCode(await parse(edit(['in deskSet.bundleItems', 'in deskSet.bundleItem'], ['note bundleItems', 'note bundleItem']), silent), 'SYN-E027')).toEqual([]);
        expect(withCode(await parse(story, silent), 'SYN-E027').sort()).toEqual(['bundleItems is not a collection of Bundle.', 'note bundleItems: Bundle has no such slot.']);
    }, TIMEOUT);

    it('draws a per child under a parent that has only pins: its pins are its rows', async () => {
        // Product has no population, only its pin lamp: Review per Product is drawn under it
        const pinsOnly = edit(['        Product    count 3\n', '']);
        const ds = await parse(pinsOnly);
        expect(ds.filter(d => d.code === 'SYN-E003').map(d => d.message)).toEqual([]);
        expect(ds.filter(d => d.severity === 'error')).toEqual([]);
        // a parent with neither population, given nor pin is still refused
        const none = edit(['        Product    count 3\n', ''], ['        lamp = Product label "Brass desk lamp" {\n            name = "Brass desk lamp"\n        }\n', ''], ['            product -> lamp\n', ''], ['            entry -> lamp\n', '']);
        expect(withCode(await parse(none), 'SYN-E003')).toEqual(['Review is declared per Product, which has no population, given or pin.']);
    }, TIMEOUT);

    it('places a pin whose parent holds no collection of it by its own link back to the parent', async () => {
        expect(withCode(await parse(edit(['            product -> lamp\n', ''])), 'SYN-E028')).toEqual([
            'Review rows are drawn per Product, which holds no collection of them: place lampReview by its link product -> <a pin of Product>.',
        ]);
        // a parent that holds a collection still asks for in
        expect(withCode(await parse(edit(['deskLamp = BundleItem in deskSet.bundleItems', 'deskLamp = BundleItem'])), 'SYN-E028')).toEqual([
            'BundleItem rows are drawn per Bundle: say which one deskLamp belongs to with in <pin>.<collection>.',
        ]);
    }, TIMEOUT);
});

describe('copies: what the model\'s read-only entity says of its projection', () => {
    const library = (projection: string) => `organization Shelfwise :: "A fictional lending library" {
    context Circulation (circ) {
        map {
            upstream Shopfront : OHS
        }
        module Loans {
            entity Book {
                identity id : uuid
                fields {
                    name : string
                    shelf : string
                    pages : int
                }
            }
        }
    }
    context Shopfront (shop) {
        map {
            downstream Circulation : Conformist
        }
        module Browsing {
            read-only entity ListedBook {
                ${projection}
                projected-by CatalogueFeed
                identity id : uuid
                fields {
                    title : string
                    shelf : string
                    pages : int
                }
            }
            infrastructure service CatalogueFeed {
                operations {
                    refresh(id: uuid)
                }
            }
        }
    }
}
`;
    const mapped = library('sourced-from Circulation.Book { title = name }\n                synced-via asynchronous-projection');
    const scheduled = library('sourced-from Circulation.Book { title = name }\n                synced-via asynchronous-projection every "0 2 * * *"');
    const story = (copy: string) => `scenario ShelfStory {
    domain-source "library.domain"
    horizon 2026-01-01 .. 2026-02-01
    populations {
        Book count 20
    }
    copies {
        ${copy}
    }
}
`;
    const parse = async (copy: string, domain = mapped) => (await parseSynth(story(copy), domain, 'shelf-story.synth')).diagnostics;
    const coded = async (copy: string, domain = mapped) => (await parse(copy, domain)).filter(d => d.severity === 'error' || d.code === 'SYN-W019').map(d => `[${d.code}] ${d.message}`);

    it('leaves the source, the fields and the schedule the model gives out of the copy', async () => {
        expect(await coded('ListedBook refreshed daily at 02:00 {\n            title retyped 10%\n            pages mistyped 2%\n        }')).toEqual([]);
        // no field list at all: the model maps them
        expect(await coded('ListedBook refreshed daily at 02:00')).toEqual([]);
        // written, from and a path agree with the model
        expect(await coded('ListedBook from Book refreshed daily at 02:00 {\n            title = name retyped\n            shelf = shelf\n        }')).toEqual([]);
        // the schedule is the model's: none in the copy, and no warning for its absence
        expect(await coded('ListedBook {\n            title retyped\n        }', scheduled)).toEqual([]);
        expect(await coded('ListedBook', library('sourced-from Circulation.Book\n                synced-via asynchronous-projection on change'))).toEqual([]);
    }, TIMEOUT);

    it('reads the parsed form: no source, a field with its drift alone', async () => {
        const r = await parseSynth(story('ListedBook refreshed daily at 02:00 {\n            title retyped 10%\n        }'), mapped, 'shelf-story.synth');
        expect(r.scenario.copies).toEqual([{ target: 'ListedBook', refresh: { every: '1d', at: '02:00' }, fields: [{ field: 'title', drift: { kind: 'retyped', rate: 0.1 } }] }]);
    }, TIMEOUT);

    it('refuses what contradicts the model', async () => {
        expect(await coded('ListedBook from Book refreshed daily at 02:00 {\n            title = shelf\n        }')).toEqual([
            '[SYN-E029] The model maps ListedBook.title to Circulation.Book.name, not shelf: write title = name, or title alone.',
        ]);
        expect(await coded('ListedBook {\n            title retyped\n        }', library('sourced-from Circulation\n                synced-via asynchronous-projection'))).toEqual([
            '[SYN-E029] ListedBook from <Entity>: say which entity ListedBook copies, or let the model say it, sourced-from <Context>.<Entity> on ListedBook.',
        ]);
        expect((await coded('ListedBook from Book {\n            title retyped\n        }', library('sourced-from Circulation\n                synced-via asynchronous-projection'))).sort()).toEqual([
            '[SYN-E029] ListedBook.title retyped: the model maps no source field to title (ListedBook names no source entity); say which, title = <path> retyped.',
            '[SYN-W019] ListedBook is a projection without a schedule: it is copied at each change of Book, with no lag. Say when it runs with refreshed daily at hh:mm or refreshed every <duration>.',
        ]);
        expect(await coded('ListedBook refreshed daily at 02:00', scheduled)).toEqual([
            '[SYN-E029] The model refreshes ListedBook every "0 2 * * *": the copy keeps its drift, and the schedule is the model\'s.',
        ]);
    }, TIMEOUT);
});

describe('pins: a value taken from another pin may name an identity', () => {
    const club = `organization Club :: "A fictional reading club" {
    context Lending (lend) {
        module Members {
            value MemberNumber {
                fields {
                    code : string
                }
            }
            value Place {
                fields {
                    room : string
                    shelf : string
                }
            }
            value Banner {
                fields {
                    text : string
                    colour : string
                }
            }
            entity Member {
                identity memberNo : MemberNumber
                fields {
                    name : string
                    referredBy : MemberNumber
                }
            }
            entity Card {
                identity id : uuid
                fields {
                    holder : string
                    pages : int
                }
            }
            entity Sale {
                identity code : string
                fields {
                    title : string optional
                    banner : Banner optional
                }
            }
            entity Shelf {
                identity code : string
                fields {
                    label : string
                }
            }
            entity Corner {
                identity place : Place
                fields {
                    label : string
                }
            }
        }
    }
}
`;
    const story = `scenario ClubStory {
    domain-source "club.domain"
    horizon 2026-01-01 .. 2026-02-01
    populations {
        Card count 1
    }
    pins {
        ann = Member id "M-0001" {
            name = "Ann"
        }
        annCard = Card {
            holder = ann.memberNo :: "the card's holder is the member"
            pages = 12
        }
        summer = Sale id "S-24" {
            title = "Summer sale"
        }
        saleShelf = Shelf {
            code = summer.code
            label = summer.title
        }
        guest = Member {
            memberNo = summer.code
        }
    }
}
`;
    const parse = async (scenario: string) => (await parseSynth(scenario, club, 'club-story.synth')).diagnostics;
    const edit = (...edits: [string, string][]) => edits.reduce((t, [from, to]) => {
        expect(t, `the story holds ${JSON.stringify(from)}`).toContain(from);
        return t.replace(from, to);
    }, story);
    const errors = async (scenario: string) => (await parse(scenario)).filter(d => d.severity === 'error').map(d => `[${d.code}] ${d.message}`);

    it('reads clean: an identity typed by a value of one member reads as that member, either way', async () => {
        // ann.memberNo is a MemberNumber, one string member: it fills a string; guest's MemberNumber identity takes a string
        expect((await parse(story)).map(d => `[${d.code}] ${d.message}`)).toEqual([]);
    }, TIMEOUT);

    it('keeps the type rule everywhere else', async () => {
        // a field typed by the value, not the identity: of the same type only
        expect(await errors(edit(['            name = "Ann"\n', '            name = "Ann"\n            referredBy = summer.code\n']))).toEqual([
            '[SYN-E027] referredBy is MemberNumber and summer.code is string: a value taken from another pin is of the same type.',
        ]);
        // an identity typed by a value of two members has no one member to read as
        expect(await errors(edit(['            pages = 12\n', '            pages = 12\n        }\n        nook = Corner {\n            label = annCard.holder\n            place = annCard.holder\n']))).toEqual([
            '[SYN-E027] place is Place and annCard.holder is string: a value taken from another pin is of the same type.',
        ]);
        // the member's type, not any scalar
        expect(await errors(edit(['holder = ann.memberNo', 'pages = ann.memberNo'], ['            pages = 12\n', '']))).toEqual([
            '[SYN-E027] pages is int and ann.memberNo is MemberNumber: a value taken from another pin is of the same type.',
        ]);
    }, TIMEOUT);

    it('sets a pin\'s own identity from a value the other pin states', async () => {
        expect(await errors(edit(['summer = Sale id "S-24"', 'summer = Sale']))).toEqual([
            '[SYN-E027] Pin saleShelf: its identity code takes summer.code, which summer does not state: give summer its id.',
            '[SYN-E027] Pin guest: its identity memberNo takes summer.code, which summer does not state: give summer its id.',
        ]);
        // an identity another pin takes rather than states is not known before rows are drawn either
        expect(await errors(edit(['memberNo = summer.code', 'memberNo = saleShelf.code']))).toEqual([
            '[SYN-E027] Pin guest: its identity memberNo takes saleShelf.code, which saleShelf does not state: give saleShelf its id.',
        ]);
        expect(await errors(edit(['memberNo = summer.code', 'memberNo = saleShelf.code'], ['saleShelf = Shelf {', 'saleShelf = Shelf id "S-24" {']))).toEqual([]);
        expect(await errors(edit(['saleShelf = Shelf {', 'saleShelf = Shelf id "S-25" {']))).toEqual([
            '[SYN-E027] Pin saleShelf: its id "S-25" and the identity it takes from summer ("S-24") differ.',
        ]);
        // from a slot that is not the other pin's identity: that pin states it
        expect(await errors(edit(['code = summer.code', 'code = summer.title']))).toEqual([]);
        expect(await errors(edit(['code = summer.code', 'code = summer.title'], ['            title = "Summer sale"\n', '']))).toEqual([
            '[SYN-E027] Pin saleShelf: its identity code takes summer.title, which summer does not state: give summer a value for title.',
        ]);
        expect(await errors(edit(['code = summer.code', 'code = summer.title'], ['saleShelf = Shelf {', 'saleShelf = Shelf id "S-24" {']))).toEqual([
            '[SYN-E027] Pin saleShelf: its id "S-24" and the value it takes from summer.title ("Summer sale") differ.',
        ]);
    }, TIMEOUT);

    it('counts as stated a scalar the other pin writes itself, as the generator reads it', async () => {
        const fromTitle = (title: string) => edit(['code = summer.code', 'code = summer.title'], ['title = "Summer sale"', title]);
        const refused = ['[SYN-E027] Pin saleShelf: its identity code takes summer.title, which summer does not state: give summer a value for title.'];
        // taken in turn, or none: not stated
        expect(await errors(fromTitle('title = ann.name'))).toEqual(refused);
        expect(await errors(fromTitle('title = none'))).toEqual(refused);
        // a member of a value the other pin states is
        expect(await errors(edit(['code = summer.code', 'code = summer.banner.text'], ['title = "Summer sale"', 'banner = { text: "Summer", colour: "red" }']))).toEqual([]);
        expect(await errors(edit(['code = summer.code', 'code = summer.banner.text'], ['title = "Summer sale"', 'banner = { colour: "red" }']))).toEqual([
            '[SYN-E027] Pin saleShelf: its identity code takes summer.banner.text, which summer does not state: give summer a value for banner.text.',
        ]);
        // a whole value is not a scalar: the type rule refuses it, and says no more about that value
        expect(await errors(edit(['code = summer.code', 'code = summer.banner'], ['title = "Summer sale"', 'banner = { text: "Summer", colour: "red" }']))).toEqual([
            '[SYN-E027] code is string and summer.banner is Banner: a value taken from another pin is of the same type.',
        ]);
    }, TIMEOUT);
});

describe('pins: SYN-W018, a pinned value that breaks a constraint, kept as stated', () => {
    it('bounds, lengths and patterns are rules: a warning, not a refusal', async () => {
        const ds = await variant(['quantity = 2', 'quantity = 99'], ['name = "Sample regular"', 'name = ""']);
        expect(withCode(ds, 'SYN-W018')).toEqual([
            'regular.name = "" breaks minLength(1) of the model; the pin is kept as stated and the generation\'s check shows the rule broken.',
            "croissants.quantity = 99 breaks max(50) of the model; the pin is kept as stated and the generation's check shows the rule broken.",
        ]);
        expect(ds.filter(d => d.severity === 'error')).toEqual([]);
    }, TIMEOUT);
});

describe('pins: SYN-E028, a pin against a population', () => {
    it('a count holds its pins', async () => {
        expect(withCode(await variant(['Customer  count 20', 'Customer  count 1']), 'SYN-E028')).toEqual(['Customer count 1 is below its 2 pins: a pin is one of the rows its population counts.']);
        expect(withCode(await variant(['Customer  count 20', 'Customer  count 2']), 'SYN-E028')).toEqual([]);
    }, TIMEOUT);

    it('a pin of a per row source says its owner, and an owner holds no more pins than its range', async () => {
        expect(withCode(await variant(['loaf = OrderLine in saturday.lines', 'loaf = OrderLine']), 'SYN-E028')).toEqual(['OrderLine rows are drawn per Order: say which one loaf belongs to with in <pin>.<collection>.']);
        expect(withCode(await variant(['OrderLine per Order 1..4', 'OrderLine per Order 1..1']), 'SYN-E028')).toEqual(['2 OrderLine pins in saturday, and OrderLine per Order allows 1 at most.']);
    }, TIMEOUT);
});

describe('copies: SYN-E029 and SYN-W019', () => {
    it('a projection for a read-only entity of the source\'s context, a re-entry for an entity of another context', async () => {
        const cases: [[string, string][], string][] = [
            [[['refreshed daily at 02:00', 'refreshed daily at 02:00 after 1d']], 'PaidOrder from Order is refreshed and typed again after a delay: a copy is a projection (refreshed …) or a re-entry (after …), not both.'],
            [[['refreshed daily at 02:00', 'after 1d']], 'PaidOrder is read-only: nobody types its rows again, so it takes no delay; a read-only entity is a projection (refreshed …).'],
            [[['or status = collected after 1d .. 5d', 'or status = collected refreshed every 4h']], 'Invoice is not read-only: a row someone writes again is a re-entry (after …), not a projection (refreshed …).'],
            [[['Customer  count 20', 'Customer  count 20\n        Invoice   count 10']], 'Invoice has a population and is the target of a copy: its rows are the copies, one per source row the copy selects.'],
        ];
        for (const [edits, message] of cases) expect(withCode(await variant(...edits), 'SYN-E029'), message).toEqual([message]);
        const sameContext = await variant(['Invoice from Order where status = paid or status = collected after 1d .. 5d :: "typed again by the accountant" {\n            orderId      = id\n            amount       = total.amount mistyped 2%\n            customerName = customer.name retyped 30%\n            note         = omitted 70%\n        }', 'Customer from Order after 1d {\n            name = customer.name\n        }']);
        // Customer has a population too, which a copy target cannot have: both are said
        expect(withCode(sameContext, 'SYN-E029')).toContain('Customer and Order belong to the same context (Ordering): a copy mirrors the rows of another bounded context.');
        expect(withCode(await variant(['PaidOrder from Order where', 'PaidOrder from Invoice where'], ['where status = paid or status = collected refreshed', 'refreshed'], ['            id     = id\n            total  = total.amount\n            paidAt = paidAt\n', '            total = amount\n']), 'SYN-E029')).toEqual([
            'PaidOrder is sourced from Ordering, and Invoice belongs to Accounting: a projection copies an entity of the context it is sourced from.',
        ]);
    }, TIMEOUT);

    it('warns of an asynchronous projection without a schedule', async () => {
        const ds = await variant(['where status = paid or status = collected refreshed daily at 02:00 ::', 'where status = paid or status = collected ::']);
        expect(withCode(ds, 'SYN-W019')).toEqual(['PaidOrder is a projection without a schedule: it is copied at each change of Order, with no lag. Say when it runs with refreshed daily at hh:mm or refreshed every <duration>.']);
        expect(ds.filter(d => d.severity === 'error')).toEqual([]);
    }, TIMEOUT);

    it('fields: each once, of a type the target holds, read on the row or through one reference, a drift it can vary at a rate up to 100%', async () => {
        const cases: [string, string, string][] = [
            ['paidAt = paidAt', 'total = total.amount', 'PaidOrder.total is copied twice.'],
            ['total  = total.amount', 'total  = placedAt', 'PaidOrder.total is decimal and cannot hold placedAt, which is datetime.'],
            ['customerName = customer.name retyped 30%', 'customerName = customer.referredBy.name retyped 30%', 'customer.referredBy.name crosses 2 references: a copied field is read on the source row or through one reference of it.'],
            ['paidAt = paidAt', 'paidAt = paidAt retyped', 'retyped varies a text or a number; PaidOrder.paidAt is datetime.'],
            ['orderId      = id', 'orderId      = id retyped', 'retyped varies a text or a number; Invoice.orderId is uuid.'],
            ['amount       = total.amount mistyped 2%', 'amount       = total.amount mistyped 150%', 'A drift rate is above 0 and at most 100%; got 150%.'],
            ['customerName = customer.name retyped 30%', 'customerName = customer retyped 30%', 'customer is a reference: a copy reads a field or a member of a value.'],
        ];
        for (const [from, to, message] of cases) expect(withCode(await variant([from, to]), 'SYN-E029'), to).toEqual([message]);
    }, TIMEOUT);

    it('a condition reads an enum or a boolean of the source row', async () => {
        expect(withCode(await variant(['where status = paid or status = collected refreshed', 'where status = baked refreshed']), 'SYN-E029')).toEqual(['where status = baked: baked is not a member of OrderStatus.']);
        expect(withCode(await variant(['where status = paid or status = collected refreshed', 'where status = payd refreshed']), 'SYN-E029')).toEqual(["where status = payd: payd is not a member of OrderStatus. Did you mean 'paid'?"]);
        expect(withCode(await variant(['where status = paid or status = collected refreshed', 'where placedAt refreshed']), 'SYN-E029')).toEqual(['where placedAt: a condition reads an enum or a boolean of the source row; placedAt is datetime.']);
        expect(withCode(await variant(['where status = paid or status = collected refreshed', 'where not (status = paid or status = cancelled) refreshed']), 'SYN-E029')).toEqual([]);
    }, TIMEOUT);

    it('copies never copy each other in a cycle', async () => {
        const ds = await variant(['Invoice from Order where status = paid or status = collected after', 'Invoice from PaidOrder after']);
        expect(withCode(ds, 'SYN-E029')).toContain('PaidOrder is not an entity or an aggregate: a copy copies the rows of one.');
    }, TIMEOUT);

    it('reads omitted and retyped without a rate, as the page writes them', async () => {
        const text = storyText.replace('note         = omitted 70%', 'note         = omitted').replace('customerName = customer.name retyped 30%', 'customerName = customer.name retyped');
        const r = await parseSynth(text, domainText, 'bakery-story.synth');
        expect(r.diagnostics).toEqual([]);
        expect((r.scenario as Record<string, any>).copies[1].fields.slice(2)).toEqual([
            { field: 'customerName', from: 'customer.name', drift: { kind: 'retyped' } },
            { field: 'note', drift: { kind: 'omitted' } },
        ]);
    }, TIMEOUT);

    it('names that do not resolve carry SYN-E029', async () => {
        const ds = await variant(['paidAt = paidAt', 'paidOn = paidAt']);
        expect(ds.filter(d => d.severity === 'error').map(d => d.code)).toEqual(['SYN-E029']);
    }, TIMEOUT);
});

describe('bare or quoted in the scenario printer', () => {
    it('follows the grammar: a keyword SynthIdent refuses is quoted, a capitalised word is not', () => {
        for (const k of ['and', 'or', 'not', 'true', 'false', 'null', 'satisfies']) expect(keywordsSynthIdentRefuses().has(k), k).toBe(true);
        for (const k of ['count', 'id', 'label', 'note', 'on', 'pins', 'copies', 'omitted', 'none']) expect(isSynthIdent(k), k).toBe(true);
        expect(isSynthIdent('Fr')).toBe(true);
        expect(isSynthIdent('en-GB')).toBe(false);
    });

    it('round-trips a value "not", a locale named like a keyword of the grammar and a row key "and"', async () => {
        const orders = resolve(import.meta.dirname, '../../../../examples/ecommerce/v2');
        const companions = (rel: string) => readFileSync(resolve(orders, rel), 'utf8');
        const a = await read({ text: companions('orders.synth'), fileName: resolve(orders, 'orders.synth'), resolve: companions });
        const doc = JSON.parse(JSON.stringify(a.model));
        doc.givens = [{ entity: 'Product', rows: [{ and: 1, name: 'not' }] }];
        doc.vocabulary = { locale: 'id' };
        doc.distributions = [{ field: 'Payment.method', when: { field: 'Order.status', value: 'not' }, shape: 'uniform' }];
        const printed = write(codecFor('synth'), doc, 'dsl');
        expect(printed).toContain('locale id');
        expect(printed).toContain('{ "and": 1, name: "not" }');
        expect(printed).toContain('Payment.method when Order.status = "not" uniform');
        // the printed text parses back: whatever the rules say of these values, no syntax error
        const b = await read({ text: printed, fileName: resolve(orders, 'orders.synth'), resolve: companions });
        expect(b.diagnostics.filter(d => d.source === 'parser' && /Expecting|Unexpected/.test(d.message)).map(d => d.message)).toEqual([]);
        expect((b.model as Record<string, any>).vocabulary).toEqual({ locale: 'id' });
        expect((b.model as Record<string, any>).givens[0].rows).toEqual([{ and: 1, name: 'not' }]);
    }, TIMEOUT);
});
