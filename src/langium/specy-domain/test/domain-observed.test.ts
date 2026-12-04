/**
 * The `observed` conformance level of a bounded context (DOMAIN-METAMODEL.md,
 * Conformance levels; domain.ebnf, rules 21 to 27): a model extracted from
 * code. What `strict` requires and an extraction cannot always establish is
 * optional there, and its absence is a finding (an `info` diagnostic whose code
 * is the finding's), not an error. `opaque "…"` stands where a type or an
 * expression cannot be stated, under `observed` only. A quoted name `@"…"` is
 * legal wherever a name is, at both levels. A `strict` model notices none of it.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { convert, read } from '../src/formats/index.js';
import type { DomainModel } from '../src/cli/domain-model.js';
import { identToken, memberToken, typeNameToken } from '../src/formats/domain/ident.js';

const TIMEOUT = 60_000;
const examples = resolve(import.meta.dirname, '../../../../examples');

const inContext = (level: string, body: string) => `context Ordering${level} {\n    module Orders {\n${body}\n    }\n}\n`;
const observed = (body: string) => inContext(' observed', body);
const strict = (body: string) => inContext('', body);

const diagnostics = async (text: string) => (await read({ text, fileName: 'ordering.domain' })).diagnostics;
const errors = async (text: string) => (await diagnostics(text)).filter(d => d.severity === 'error').map(d => d.message);
const findings = async (text: string) =>
    (await diagnostics(text))
        .filter(d => d.severity === 'info')
        .map(d => d.code)
        .sort();

describe('the level of a bounded context', () => {
    it('is written after the name and the shortname, and carried by the parsed form', async () => {
        const r = await read({ text: 'context Ordering (ord) observed :: "Orders" {\n}\n', fileName: 'ordering.domain' });
        expect(r.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
        expect((r.model as DomainModel).contexts?.[0]).toMatchObject({ name: 'Ordering', shortname: 'ord', level: 'observed' });
        const s = await read({ text: 'context Ordering strict {\n}\n', fileName: 'ordering.domain' });
        expect((s.model as DomainModel).contexts?.[0]).toMatchObject({ name: 'Ordering', level: 'strict' });
        const none = await read({ text: 'context Ordering {\n}\n', fileName: 'ordering.domain' });
        expect((none.model as DomainModel).contexts?.[0]).not.toHaveProperty('level');
    }, TIMEOUT);

    it('keeps observed and strict as names elsewhere', async () => {
        expect(await errors(strict('        value Reading {\n            fields {\n                observed : boolean\n                strict : boolean\n                opaque : string\n            }\n        }'))).toEqual([]);
    }, TIMEOUT);
});

const REQUIRED: { what: string; body: string; codes: string[]; strictErrors: RegExp[] }[] = [
    {
        what: 'an entity with no identity',
        body: '        entity Order {\n            fields {\n                total : decimal\n            }\n        }',
        codes: ['no-identity'],
        strictErrors: [/Order .*identity/],
    },
    {
        what: 'an aggregate with no identity',
        body: '        aggregate Basket {\n            fields {\n                total : decimal\n            }\n        }',
        codes: ['no-identity'],
        strictErrors: [/Basket .*identity/],
    },
    {
        what: 'a read-only entity with no source and no identity',
        body: '        read-only entity Product {\n            fields {\n                title : string\n            }\n        }',
        codes: ['no-identity', 'no-source'],
        strictErrors: [/Product .*sourced-from/, /Product .*identity/],
    },
    {
        what: 'a command with no identity',
        body: '        command SettleOrders {\n            fields {\n                mode : string\n            }\n        }',
        codes: ['no-identity'],
        strictErrors: [/SettleOrders .*identity/],
    },
    {
        what: 'a query with no repository and no return',
        body: '        query GetOrderLabel {\n            fields {\n                reference : string\n            }\n        }',
        codes: ['no-repository', 'no-return'],
        strictErrors: [/GetOrderLabel .*reads-from/, /GetOrderLabel .*returns/],
    },
    {
        what: 'a compensation with no command',
        body: '        value Money {\n            fields {\n                cents : long\n            }\n            invariants {\n                notNegative { cents >= 0 enforcement compensation }\n            }\n        }',
        codes: ['no-compensating-command'],
        strictErrors: [/compensation .*command/],
    },
];

describe('what strict requires and observed makes optional', () => {
    for (const c of REQUIRED) {
        it(`${c.what}: refused under strict, a finding under observed`, async () => {
            const refused = await errors(strict(c.body));
            for (const re of c.strictErrors) expect(refused.some(m => re.test(m)), `${re} in ${JSON.stringify(refused)}`).toBe(true);
            expect(await errors(observed(c.body))).toEqual([]);
            expect(await findings(observed(c.body))).toEqual(c.codes);
        }, TIMEOUT);
    }

    it('an spi with no describes: a warning under strict, the finding no-provider under observed', async () => {
        const body = '        spi interface Priceable {\n            price() : decimal\n        }';
        const s = await diagnostics(strict(body));
        expect(s.filter(d => d.severity === 'warning').map(d => d.message).join('\n')).toMatch(/describes/);
        const o = await diagnostics(observed(body));
        expect(o.filter(d => d.severity === 'warning')).toEqual([]);
        expect(o.filter(d => d.severity === 'info').map(d => d.code)).toEqual(['no-provider']);
    }, TIMEOUT);

    it('a definition outside any context is strict', async () => {
        const refused = await errors('module Orders {\n    entity Order {\n        fields {\n            total : decimal\n        }\n    }\n}\n');
        expect(refused.some(m => /identity/.test(m))).toBe(true);
    }, TIMEOUT);
});

describe('opaque', () => {
    const body = [
        '        value Money {',
        '            fields {',
        '                cents : long',
        '                trail : opaque "java.lang.StringBuilder"',
        '                parts : list<opaque "? extends Part">',
        '            }',
        '            operations {',
        '                allocator() : opaque "IntFunction<int[]>"',
        '            }',
        '            invariants {',
        '                notNegative { opaque "the amount is zero or more" enforcement rejection }',
        '            }',
        '        }',
        '        domain service Guard {',
        '            operations {',
        '                ensure(quantity : int) {',
        '                    precondition quantityNotNegative { opaque "the quantity is zero or more" } rejects "negative quantity"',
        '                }',
        '            }',
        '        }',
    ].join('\n');

    it('stands for a type or an expression under observed, each a finding', async () => {
        expect(await errors(observed(body))).toEqual([]);
        expect(await findings(observed(body))).toEqual(['opaque', 'opaque', 'opaque', 'opaque', 'opaque']);
    }, TIMEOUT);

    it('is refused under strict', async () => {
        const refused = await errors(strict(body));
        expect(refused.filter(m => /opaque/.test(m))).toHaveLength(5);
    }, TIMEOUT);

    it('is kept by the parsed form: a type as its DSL text, an expression as a node of kind opaque', async () => {
        const r = await read({ text: observed(body), fileName: 'ordering.domain' });
        const json = JSON.stringify(r.model);
        expect(json).toContain('"type":"opaque \\"java.lang.StringBuilder\\""');
        expect(json).toContain('"type":"list<opaque \\"? extends Part\\">"');
        expect(json).toContain('{"kind":"opaque","text":"the amount is zero or more"}');
    }, TIMEOUT);
});

describe('quoted names', () => {
    const body = [
        '        value Cents {',
        '            fields { }',
        '        }',
        '        value Money {',
        '            fields {',
        '                @"#secret" : string',
        '                cents : @"Cents"',
        '            }',
        '            operations {',
        '                @"as.text"() : string',
        '            }',
        '        }',
        '        entity @"Basket.Line" {',
        '            identity @"reference" : string',
        '            fields {',
        '                amount : decimal',
        '            }',
        '        }',
        '        aggregate Basket {',
        '            identity id : uuid',
        '            fields {',
        '                total : decimal',
        '            }',
        '            entities { @"Basket.Line" }',
        '            references {',
        '                lines : @"Basket.Line" 0..n',
        '            }',
        '        }',
    ].join('\n');
    const pathModule = (text: string) => text.replace('module Orders', 'module @"packages/order/src/money.ts"');

    it('are legal wherever a name is, at both levels, and parse to the name they quote', async () => {
        for (const text of [observed(body), strict(body), pathModule(strict(body))]) {
            const r = await read({ text, fileName: 'ordering.domain' });
            expect(r.diagnostics.filter(d => d.severity === 'error' || d.severity === 'warning')).toEqual([]);
        }
        const r = await read({ text: pathModule(observed(body)), fileName: 'ordering.domain' });
        const json = JSON.stringify(r.model);
        expect((r.model as DomainModel).contexts?.[0].modules?.[0].name).toBe('packages/order/src/money.ts');
        expect(json).toContain('"name":"#secret"');
        expect(json).toContain('"name":"as.text"');
        expect(json).toContain('"name":"Basket.Line"');
        expect(json).toContain('"name":"reference"');
        // `@"Cents"` is `Cents`: the type is declared, so no undeclared-type advisory, and its text is bare
        expect(json).toContain('"name":"cents","type":"Cents"');
        expect(json).toContain('"entities":["Basket.Line"]');
    }, TIMEOUT);

    it('an empty quoted name is refused', async () => {
        expect((await errors(strict('        value @"" {\n            fields { }\n        }'))).length).toBeGreaterThan(0);
    }, TIMEOUT);

    it('survive the four encodings', async () => {
        const text = pathModule(observed(body));
        const parsed = (await read({ text, fileName: 'ordering.domain' })).model;
        for (const to of ['dsl', 'json', 'yaml', 'markdown'] as const) {
            const out = await convert({ text, fileName: 'ordering.domain', to, strict: true });
            expect(out.ok, to).toBe(true);
            const back = await read({ text: out.output, fileName: 'ordering.domain', from: to, language: 'domain' });
            expect(back.diagnostics.filter(d => d.severity === 'error'), to).toEqual([]);
            const strip = (m: unknown) => JSON.parse(JSON.stringify(m, (k, v) => (k === 'parser' ? undefined : v)));
            expect(strip(back.model), to).toEqual(strip(parsed));
        }
    }, TIMEOUT);
});

describe('names in PascalCase or upper case where an identifier is expected', () => {
    it('an enum value and a field name may be capitalised, as the grammar has always said', async () => {
        const body = '        enum Channel {\n            WEB\n            PHONE\n            Store = 10\n        }\n        value Order {\n            fields {\n                CURRENCY : string\n                MAX_LINES : int\n            }\n        }';
        expect(await errors(strict(body))).toEqual([]);
        const r = await read({ text: strict(body), fileName: 'ordering.domain' });
        expect(JSON.stringify(r.model)).toContain('"values":[{"name":"WEB"},{"name":"PHONE"},{"name":"Store","value":10}]');
    }, TIMEOUT);
});

describe('findings and evidence comments', () => {
    const entity = (comments: string) => `        entity Order {\n${comments}\n            fields {\n                total : decimal\n            }\n        }`;

    it('a finding of the closed list, an anchor with its basis, a basis alone: no diagnostic of their own', async () => {
        const text = observed(entity('            // source: src/Order.java:6-35 claimed\n            // basis: derived\n            // description: claimed\n            // FINDING: no-identity: none was answered'));
        expect((await diagnostics(text)).filter(d => d.severity !== 'info')).toEqual([]);
    }, TIMEOUT);

    it('a finding whose code is not on the list is reported', async () => {
        const text = observed(entity('            // FINDING: made-up: a code nobody listed'));
        const d = (await diagnostics(text)).filter(x => x.severity === 'warning');
        expect(d.map(x => x.code)).toEqual(['unknown-finding-code']);
        expect(d[0].message).toMatch(/made-up/);
    }, TIMEOUT);

    it('a finding written in a strict context is reported: a strict model has none to write', async () => {
        const text = strict('        value Money {\n            // FINDING: opaque: nothing\n            fields {\n                cents : long\n            }\n        }');
        const d = (await diagnostics(text)).filter(x => x.severity === 'warning');
        expect(d.map(x => x.code)).toEqual(['finding-in-strict']);
    }, TIMEOUT);
});

describe('the observed examples', () => {
    const files = ['observed/java/orders.domain', 'observed/typescript/orders.domain'];
    for (const file of files) {
        const text = readFileSync(join(examples, file), 'utf8');

        it(`${file} validates as written`, async () => {
            expect(await errors(text)).toEqual([]);
            expect((await findings(text)).length).toBeGreaterThan(0);
        }, TIMEOUT);

        it(`${file} is refused as strict, with errors that name what is missing`, async () => {
            const asStrict = text.replace(/^context (\S+) observed \{/m, 'context $1 {');
            expect(asStrict).not.toBe(text);
            const refused = await errors(asStrict);
            expect(refused.some(m => /no identity/.test(m))).toBe(true);
            expect(refused.some(m => /opaque/.test(m))).toBe(true);
        }, TIMEOUT);
    }
});

describe('the printers quote a name only where the grammar cannot hold it bare', () => {
    it('type names, identifiers and members', () => {
        expect(typeNameToken('Order')).toBe('Order');
        expect(typeNameToken('Basket.Line')).toBe('@"Basket.Line"');
        expect(typeNameToken('ACL')).toBe('@"ACL"'); // a context-map pattern: a keyword
        expect(typeNameToken('packages/order/src/routes.ts')).toBe('@"packages/order/src/routes.ts"');
        expect(identToken('total')).toBe('total');
        expect(identToken('observed')).toBe('observed'); // a keyword the identifier rule lists
        expect(identToken('then')).toBe('@"then"'); // a keyword it does not
        expect(identToken('Total')).toBe('@"Total"'); // a named argument: a capitalised one is quoted
        expect(memberToken('Button')).toBe('Button'); // an operation, a parameter, a shortname: bare
        expect(identToken('as.text')).toBe('@"as.text"');
        expect(memberToken('CURRENCY')).toBe('CURRENCY');
        expect(memberToken('MAX_LINES')).toBe('MAX_LINES');
        expect(memberToken('#secret')).toBe('@"#secret"');
    });

    it('a model whose names are all bare prints them bare: no example of the corpus gains a quote', async () => {
        for (const file of ['ecommerce/v2/orders.domain', 'conformance/all-constructs.domain', 'conformance/lending.domain']) {
            const text = readFileSync(join(examples, file), 'utf8');
            const dsl = (await convert({ text, fileName: file, to: 'dsl', strict: true })).output;
            expect(dsl, file).not.toContain('@"');
        }
    }, TIMEOUT);
});

/** A model through DSL, JSON, YAML and Markdown: each read back gives the model, with no error. */
async function fourEncodings(text: string): Promise<void> {
    const strip = (m: unknown) => JSON.parse(JSON.stringify(m, (k, v) => (k === 'parser' ? undefined : v)));
    const parsed = await read({ text, fileName: 'acme.domain' });
    expect(parsed.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    for (const to of ['dsl', 'json', 'yaml', 'markdown'] as const) {
        const out = await convert({ text, fileName: 'acme.domain', to, strict: true });
        expect(out.ok, to).toBe(true);
        const back = await read({ text: out.output, fileName: 'acme.domain', from: to, language: 'domain' });
        expect(back.diagnostics.filter(d => d.severity === 'error'), to).toEqual([]);
        expect(strip(back.model), to).toEqual(strip(parsed.model));
    }
}

describe('a capitalised name wherever the EBNF takes an identifier, at both levels', () => {
    // one model per level: every position the parser aligned with the EBNF, each holding a capitalised name
    const capitalised = (level: string) => `context Ordering (ORD)${level} {
    module Orders {
        command PlaceOrder {
            identity Ref : uuid
            fields {
                Qty : int
            }
        }
        event OrderPlaced {
            fields {
                Ref : uuid
            }
        }
        entity Order {
            identity Ref : string
            fields {
                CURRENCY : string
                Total : decimal
            }
            references {
                Lines : Order 0..n
            }
            operations {
                Place(Qty : int) : Order {
                    precondition QtyPositive { Qty > 0 } rejects "no quantity"
                    postcondition Placed { Total >= 0 }
                    emits OrderPlaced { Ref = Ref }
                }
                "Place an order" on PlaceOrder {
                    emits OrderPlaced
                }
            }
            invariants {
                TotalPositive { Total >= 0 enforcement rejection }
            }
        }
        value Money {
            fields {
                Cents : long
            }
            operations {
                Zero() : Money
            }
        }
        infrastructure service Mailer {
            operations {
                Send(To : string)
            }
        }
        repository OrderRepository for Order {
            Find(Ref : string) : Order
        }
        agreement StockMatches {
            participants { Order, Order }
            predicate { true }
            reconciliation Recount {
                trigger schedule "0 6 * * *"
                detection query
                compensation { PlaceOrder }
                escalation {
                    step Alert { when { true } action alert "stock drift" }
                }
            }
        }
    }
}
`;

    it('the shortname, an operation, a parameter, an identity, a reference, an invariant, a condition, a step, an assignment', async () => {
        for (const level of ['', ' observed']) {
            const errs = await errors(capitalised(level));
            // the agreement's two participants are one aggregate: its own rule, not a parse error
            expect(errs.filter(m => !/DISTINCT/.test(m)), level).toEqual([]);
        }
        const r = await read({ text: capitalised(''), fileName: 'ordering.domain' });
        const json = JSON.stringify(r.model);
        for (const name of ['"shortname":"ORD"', '"name":"Place"', '"accepts":["Qty : int"]', '"identity":{"name":"Ref","type":"string"}', '"name":"Lines"', '"name":"TotalPositive"', '"name":"QtyPositive"', '"name":"Alert"', '"field":"Ref"', '"name":"Zero"', '"name":"Send"', '"name":"Find"']) {
            expect(json, name).toContain(name);
        }
    }, TIMEOUT);

    it('prints them bare, and they survive the four encodings', async () => {
        const text = capitalised(' observed').replace(/        agreement StockMatches \{[\s\S]*?\n        \}\n(?=    \}\n\}\n$)/, '');
        const dsl = (await convert({ text, fileName: 'ordering.domain', to: 'dsl', strict: true })).output;
        expect(dsl).toContain('context Ordering (ORD) observed');
        expect(dsl).toContain('Place(Qty : int) : Order');
        expect(dsl).not.toContain('@"');
        await fourEncodings(text);
    }, TIMEOUT);

    it('a named argument keeps the identifier rule: `f(Status = x)` is still a comparison passed positionally', async () => {
        const text = '        value Money {\n            fields {\n                Status : string\n            }\n            invariants {\n                known { isEmpty(Status = "x") enforcement rejection }\n            }\n        }';
        const r = await read({ text: strict(text), fileName: 'ordering.domain' });
        expect(r.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
        expect(JSON.stringify(r.model)).not.toContain('"kind":"named"');
    }, TIMEOUT);
});

describe('an observed organization: subdomains, models, a map, and the comments of a contexts file', () => {
    const acme = `// A domain model lowered by codegraph, with a contexts file (fictional).
organization Acme {
  // basis: said
  subdomain OrderTaking core
    // basis: said
  subdomain PriceSetting supporting
    // basis: said

  context Ordering (ORD) observed {
    // basis: said
    models OrderTaking
    map {
      downstream Pricing : ACL
        // source: packages/order/src/order.ts:1-1 declared
        // pattern: said
    }

    module @"packages/order/src/order.ts" :: "The order." {
      // source: packages/order/src/order.ts:1-38 declared
      // description: claimed
      depends on {
        @"packages/pricing/src/index.ts"
          // source: packages/order/src/order.ts:1-1 declared
      }

      entity Order :: "A customer order." {
        // source: packages/order/src/order.ts:7-38 claimed
        // FINDING: no-identity: none was answered and no field carries an identity annotation
        fields {
          total : opaque "?"
            // source: packages/order/src/order.ts:12-12 declared
        }
      }
    }
  }

  context Pricing (PRC) observed {
    // basis: said
    models PriceSetting
    map {
      upstream Ordering : OHS
        // pattern: said
    }

    module @"packages/pricing/src/index.ts" :: "Tax rules." {
      // source: packages/pricing/src/index.ts:1-10 declared

      domain service Tax :: "Tax rules applied to an amount." {
        // source: packages/pricing/src/index.ts:1-10 claimed
        operations {
          applyTax(amount : decimal) : decimal {
            // source: packages/pricing/src/index.ts:8-10 claimed
            safe idempotent
          }
        }
      }
    }
  }
}
`;

    it('validates, with its findings and no warning', async () => {
        const d = await diagnostics(acme);
        expect(d.filter(x => x.severity === 'error' || x.severity === 'warning')).toEqual([]);
        expect(d.filter(x => x.severity === 'info').map(x => x.code).sort()).toEqual(['no-identity', 'opaque']);
    }, TIMEOUT);

    it('survives the four encodings', async () => {
        await fourEncodings(acme);
    }, TIMEOUT);
});

describe('what a lowering from code can lack, beyond the first list', () => {
    const CASES: { what: string; body: string; codes: string[]; strictErrors: RegExp[] }[] = [
        {
            what: 'a repository formed by a module, for no entity',
            body: [
                '        repository @"src/billing/invoice-store.ts" :: "Stores and loads invoices." {',
                '            // source: src/billing/invoice-store.ts:1-80 claimed',
                '            findById(id : string) : opaque "Promise<Invoice | undefined>"',
                '              // source: src/billing/invoice-store.ts:12-20 declared',
                '            save(invoice : opaque "Invoice") : void',
                '        }',
            ].join('\n'),
            codes: ['no-entity', 'opaque', 'opaque'],
            strictErrors: [/repository src\/billing\/invoice-store\.ts .*for/],
        },
        {
            what: 'a read-only repository for no entity',
            body: '        read-only repository Catalogue {\n            find(sku : string) : string\n        }',
            codes: ['no-entity'],
            strictErrors: [/repository Catalogue .*for/],
        },
        {
            what: 'an external event from no source',
            body: '        external event PaymentSettled {\n            fields {\n                paymentId : string\n            }\n        }',
            codes: ['no-source'],
            strictErrors: [/external event PaymentSettled .*from/],
        },
        {
            what: 'a temporal event with no anchor',
            body: '        temporal event DeadlineElapsed {\n            fields { }\n        }',
            codes: ['no-anchor'],
            strictErrors: [/temporal event DeadlineElapsed .*anchor/],
        },
        {
            what: 'an enum with no value',
            body: '        enum Empty { }',
            codes: ['no-value'],
            strictErrors: [/enum Empty .*value/],
        },
    ];
    for (const c of CASES) {
        it(`${c.what}: refused under strict, a finding under observed, through the four encodings`, async () => {
            const refused = await errors(strict(c.body));
            for (const re of c.strictErrors) expect(refused.some(m => re.test(m)), `${re} in ${JSON.stringify(refused)}`).toBe(true);
            expect(await errors(observed(c.body))).toEqual([]);
            expect(await findings(observed(c.body))).toEqual(c.codes);
            await fourEncodings(observed(c.body));
        }, TIMEOUT);
    }

    it('a repository keeps its signatures in its body: an operations { } wrapper is still refused', async () => {
        const wrapped = '        repository Store {\n            operations {\n                find(id : string) : string\n            }\n        }';
        expect((await errors(observed(wrapped))).length).toBeGreaterThan(0);
    }, TIMEOUT);

    it('a state machine with no start state is legal at both levels: rule 6 is not the validator\'s', async () => {
        const body = '        entity Order {\n            identity id : uuid\n            fields {\n                status : string\n            }\n            operations {\n                pay() {\n                    unsafe\n                }\n            }\n            states {\n                machine Lifecycle {\n                    state open\n                    state paid\n                    open --> paid on pay\n                }\n            }\n        }';
        expect(await errors(strict(body))).toEqual([]);
        expect(await errors(observed(body))).toEqual([]);
    }, TIMEOUT);
});

describe('after a syntax error, the level is kept', () => {
    it('members read outside their context by the recovery keep its level: one error, not one per opaque', async () => {
        const text = `context Src observed {
    module A {
        value Broken {
            fields {
                x : : string
            }
        }
    }
    module B {
        value Money {
            fields {
                cents : opaque "?"
                trail : opaque "StringBuilder"
            }
            // FINDING: opaque: two of them
        }
    }
}
`;
        const d = await diagnostics(text);
        const errs = d.filter(x => x.severity === 'error').map(x => x.message);
        expect(errs.some(m => /legal in an observed context only/.test(m)), JSON.stringify(errs)).toBe(false);
        expect(d.filter(x => x.severity === 'info' && x.code === 'opaque')).toHaveLength(2);
        expect(d.filter(x => x.code === 'finding-in-strict')).toEqual([]);
    }, TIMEOUT);
});
