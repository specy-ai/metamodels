/**
 * The parsed form of a domain model's expressions, parser 2.0.0
 * (MODEL-FORMATS.md, Expressions in the parsed form): a quoted text is a string
 * literal, never a one-segment path; a named argument is marked, never a
 * comparison; a compact duration is one token, so that `d`, `h`, `s`, `w`, `y`
 * and `ms` are names. The model is fictional.
 */
import { describe, expect, it } from 'vitest';
import { codecFor, read, write } from '../src/formats/index.js';
import { printExpression } from '../src/formats/domain/expressions.js';
import { jsonDiff } from '../src/formats/kit/text.js';
import { PARSER_VERSION } from '../src/cli/version.js';

const TIMEOUT = 120_000; // a loaded shared machine: parsing and spawning take seconds there

const shop = `module Shop {
    enum Carrier {
        rider
        van
    }

    command ShipParcel {
        identity parcelId : uuid
        fields { }
    }

    entity Parcel {
        identity id : uuid
        fields {
            carrier : Carrier
            label : string
            note : string optional
            d : int
            h : int
            sentAt : datetime
            dueAt : datetime
        }
        operations {
            "Ship a parcel" on ShipParcel {
                unsafe
                sets Parcel {
                    label = "rider"
                    note = "Handle with care"
                    dueAt = now() + 24h
                }
                Dispatch.book(parcelId = Parcel.id, slots = [h, d])
                Mailer.send(Parcel.id, "Your parcel is on its way", (d = h))
            }
        }
        invariants {
            byRider :: "A parcel labelled for riders goes by rider" {
                if label = "rider" { carrier = rider }
                enforcement rejection
            }
            known :: "Known labels" {
                label in { "rider", "van", carrier }
                enforcement alert
            }
            soon :: "Due within a month" {
                dueAt <= sentAt + 30 days and dueAt >= sentAt + 30min and dueAt <= sentAt + 30days and dueAt >= sentAt + 60s and dueAt <= sentAt + 2businessDays
                enforcement alert
            }
            letters :: "Single letters are names" {
                every s in parcels { s.d + s.h >= 0 }
                enforcement alert
            }
        }
    }

    infrastructure service Dispatch {
        operations {
            book(parcelId: uuid, slots: list<int>)
        }
    }

    infrastructure service Mailer {
        operations {
            send(to: uuid, text: string, urgent: boolean)
        }
    }
}
`;

type Node = Record<string, unknown>;

async function parsed(text = shop): Promise<{ model: Node; errors: string[] }> {
    const r = await read({ text, fileName: 'shop.domain' });
    return { model: r.model as Node, errors: r.diagnostics.filter(d => d.severity === 'error').map(d => d.message) };
}

/** Every node of a tree whose `kind` is one of `kinds`. */
function nodes(tree: unknown, ...kinds: string[]): Node[] {
    const out: Node[] = [];
    const walk = (x: unknown) => {
        if (Array.isArray(x)) x.forEach(walk);
        else if (x && typeof x === 'object') {
            if (kinds.includes((x as Node).kind as string)) out.push(x as Node);
            Object.values(x).forEach(walk);
        }
    };
    walk(tree);
    return out;
}

const parcel = (m: Node) => ((m.modules as Node[])[0].definitions as Node).entities as Node[];

describe('the parsed form of expressions, parser 2.0.0', () => {
    it('says which parser wrote it', async () => {
        expect(PARSER_VERSION).toBe('2.1.0');
        const { model, errors } = await parsed();
        expect(errors).toEqual([]);
        expect(model.parser).toEqual({ name: 'specy-domain', version: PARSER_VERSION });
    }, TIMEOUT);

    it('writes a quoted text as a string literal, a bare name as a path', async () => {
        const { model } = await parsed();
        const op = (parcel(model)[0].operations as Node[])[0];
        const sets = (op.detail as Node[]).find(c => c.kind === 'sets') as Node;
        expect((sets.assignments as Node[]).slice(0, 2)).toEqual([
            { field: 'label', value: { kind: 'string', value: 'rider' } },
            { field: 'note', value: { kind: 'string', value: 'Handle with care' } },
        ]);
        const [byRider, known] = parcel(model)[0].invariants as Node[];
        expect(byRider.expression).toEqual({
            kind: 'if',
            condition: { left: { path: 'label' }, op: '=', right: { kind: 'string', value: 'rider' } },
            body: { left: { path: 'carrier' }, op: '=', right: { path: 'rider' } },
        });
        expect(known.expression).toEqual({
            kind: 'in',
            path: 'label',
            values: { values: [{ kind: 'string', value: 'rider' }, { kind: 'string', value: 'van' }, { path: 'carrier' }] },
        });
    }, TIMEOUT);

    it('writes true, false and null as literals, never as paths', async () => {
        const text = shop.replace('carrier = rider }', 'carrier = rider and note != null and (label = "van") = false }');
        const { model, errors } = await parsed(text);
        expect(errors).toEqual([]);
        const byRider = (parcel(model)[0].invariants as Node[])[0];
        expect(JSON.stringify(byRider.expression)).not.toMatch(/"path":"(true|false|null)"/);
        expect(nodes(byRider.expression, 'null', 'boolean')).toEqual([{ kind: 'null', value: 'null' }, { kind: 'boolean', value: 'false' }]);
    }, TIMEOUT);

    it('writes a named argument as named, among the call\'s args; a parenthesised comparison stays positional', async () => {
        const { model } = await parsed();
        const op = (parcel(model)[0].operations as Node[])[0];
        const calls = (op.detail as Node[]).filter(c => c.kind === 'serviceCall');
        expect(calls[0]).toEqual({
            kind: 'serviceCall',
            path: 'Dispatch.book',
            args: {
                args: [
                    { kind: 'named', name: 'parcelId', value: { path: 'Parcel.id' } },
                    { kind: 'named', name: 'slots', value: { first: { path: 'h' }, more: [{ path: 'd' }] } },
                ],
            },
        });
        expect(calls[1].args).toEqual({
            args: [
                { path: 'Parcel.id' },
                { kind: 'string', value: 'Your parcel is on its way' },
                { kind: 'paren', expr: { left: { path: 'd' }, op: '=', right: { path: 'h' } } },
            ],
        });
        expect(JSON.stringify(model)).not.toContain('namedArgs');
    }, TIMEOUT);

    it('reads a compact duration as one token, with the amount and unit of the spaced form', async () => {
        const { model } = await parsed();
        expect(nodes(model, 'duration')).toEqual([
            { kind: 'duration', amount: '24', unit: 'h' },
            { kind: 'duration', amount: '30', unit: 'days' },
            { kind: 'duration', amount: '30', unit: 'min' },
            { kind: 'duration', amount: '30', unit: 'days' },
            { kind: 'duration', amount: '60', unit: 's' },
            { kind: 'duration', amount: '2', unit: 'businessDays' },
        ]);
    }, TIMEOUT);

    it('lets d, h, s, w, y and ms be fields, parameters and variables', async () => {
        const letters = `module Letters {
    entity Box {
        identity id : uuid
        fields {
            d : int
            h : int
            s : int
            w : int
            y : int
            ms : int
        }
        invariants {
            sum :: "The letters add up" {
                every y in boxes { y.d + y.h + y.s + y.w + y.ms >= 0 } and exists w in boxes where w.y > 0
                enforcement alert
            }
        }
    }

    repository BoxRepository for Box {
        find(d: date, h: int, ms: int) : Box
    }
}
`;
        const { model, errors } = await parsed(letters);
        expect(errors).toEqual([]);
        expect((parcel(model)[0].fields as Node[]).map(f => f.name)).toEqual(['d', 'h', 's', 'w', 'y', 'ms']);
        expect(nodes(model, 'duration')).toEqual([]);
    }, TIMEOUT);

    it('a spaced short unit is no duration any more: write it adjacent to its number', async () => {
        const { errors } = await parsed(shop.replace('now() + 24h', 'now() + 24 h'));
        expect(errors.length).toBeGreaterThan(0);
    }, TIMEOUT);

    it('round-trips through JSON: texts quoted, named arguments named, durations as written', async () => {
        const a = await read({ text: shop, fileName: 'shop.domain' });
        const json = write(codecFor('domain'), a.model, 'json');
        const b = await read({ text: json, fileName: 'shop.domain.json' });
        expect(b.diagnostics.filter(d => d.severity === 'error').map(d => d.message)).toEqual([]);
        expect(jsonDiff(a.model, b.model)).toEqual([]);
        for (const written of ['label = "rider"', 'now() + 24h', 'Dispatch.book(parcelId = Parcel.id, slots = [h, d])', '(d = h)', 'sentAt + 30 days', 'sentAt + 30min', 'sentAt + 2businessDays']) {
            expect(b.dsl).toContain(written);
        }
    }, TIMEOUT);
});

describe('the printer reads the parsed form of parser 1.x too', () => {
    it('a text written as a one-segment path goes back between quotes; a named list keeps its names', () => {
        expect(printExpression({ path: 'Your parcel is on its way' })).toBe('"Your parcel is on its way"');
        expect(printExpression({ kind: 'call', path: { path: 'f' }, args: { namedArgs: { args: [{ name: 'ids', value: { first: { path: 'a' } } }] } } })).toBe('f(ids = [a])');
        // 1.x spaced every unit; a short unit is now written adjacent to its number
        expect(printExpression({ kind: 'duration', amount: '5', unit: 'min' })).toBe('5min');
        expect(printExpression({ kind: 'duration', amount: '5', unit: 'minutes' })).toBe('5 minutes');
    });
});
