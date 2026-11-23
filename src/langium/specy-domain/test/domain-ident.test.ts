/**
 * Bare or quoted where the domain grammar takes `Ident | STRING` (a
 * transition's trigger, a condition's name). The lexer reads keywords and a
 * capitalised TYPE_NAME before ID, so the printer cannot go by the shape of the
 * text; a transition's trigger follows the declaration of the operation it
 * names. examples/conformance/operation-labels.domain pins the same cases in
 * the four encodings (test/formats.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { codecFor, read, write } from '../src/formats/index.js';
import { isIdent, keywordsIdentRefuses } from '../src/formats/domain/ident.js';
import { jsonDiff } from '../src/formats/kit/text.js';

/**
 * The tests here parse whole models, the corpus's largest included, on a shared
 * machine that may be loaded: a timeout sized for that, so a failure says
 * something about the code, not about the load.
 */
const CORPUS = { timeout: 180_000 };

const model = (operations: string, transitions: string) => `module Shop {
    enum OrderStatus {
        draft
        confirmed
        archived
    }

    command ArchiveOrder {
        identity orderId : uuid
        fields { }
    }

    entity Order {
        identity id : uuid
        fields {
            status : OrderStatus default("draft")
        }
        operations {
${operations}
        }
        states {
            machine OrderLifecycle {
                state draft
                state confirmed
                final archived
${transitions}
            }
        }
    }
}
`;

/** The DSL printed back from the model's JSON, and that DSL parsed again. */
async function throughJson(text: string) {
    const a = await read({ text, fileName: 'shop.domain' });
    expect(a.diagnostics.filter(d => d.severity === 'error').map(d => d.message)).toEqual([]);
    const json = write(codecFor('domain'), a.model, 'json');
    const b = await read({ text: json, fileName: 'shop.domain.json' });
    return { dsl: b.dsl, errors: b.diagnostics.filter(d => d.severity === 'error').map(d => d.message), diff: jsonDiff(a.model, b.model) };
}

describe('what the lexer reads back as an identifier', () => {
    it('is an ID that is neither a TYPE_NAME nor a keyword Ident refuses', () => {
        // d, h, s, w, y and ms: the compact duration is one token (parser 2.0.0), so they are names
        for (const s of ['close', 'cancel_order', 'Archive_1', '_draft', 'suspend', 'state', 'name', 'd', 'h', 's', 'w', 'y', 'ms']) expect(isIdent(s), s).toBe(true);
        for (const s of ['Archive', 'Lend', 'ACL', 'then', 'contains', 'defined', 'two words', 'émettre', '1st', '']) expect(isIdent(s), s).toBe(false);
    });

    it('takes the refused keywords from the grammar', () => {
        const refused = keywordsIdentRefuses();
        for (const k of ['then', 'else', 'contains', 'defined', 'effects']) expect(refused.has(k), k).toBe(true);
        // keywords the grammar lets be names
        for (const k of ['suspend', 'state', 'status', 'name', 'on']) expect(refused.has(k), k).toBe(false);
    });
});

describe('a transition trigger printed back from the JSON', CORPUS, () => {
    it('quotes a one-word label: the case that broke ("on Archive" is a TYPE_NAME)', async () => {
        const r = await throughJson(
            model(
                `            "Archive" on ArchiveOrder {
                unsafe
                sets Order {
                    status = archived
                }
            }
            "Confirm an order" on ArchiveOrder {
                unsafe
            }`,
                `                draft --> confirmed on "Confirm an order"
                confirmed --> archived on "Archive"
                draft --> archived on "Archive"`,
            ),
        );
        expect(r.errors).toEqual([]);
        expect(r.dsl).toContain('confirmed --> archived on "Archive"');
        expect(r.dsl).toContain('draft --> archived on "Archive"');
        expect(r.diff).toEqual([]);
    });

    it('keeps a lower-case one-word label quoted, and an internal operation bare', async () => {
        const r = await throughJson(
            model(
                `            "archive" on ArchiveOrder {
                unsafe
            }
            confirm() {
                unsafe
            }`,
                `                draft --> confirmed on confirm
                confirmed --> archived on "archive"`,
            ),
        );
        expect(r.errors).toEqual([]);
        expect(r.dsl).toContain('confirmed --> archived on "archive"');
        expect(r.dsl).toContain('draft --> confirmed on confirm\n');
        expect(r.diff).toEqual([]);
    });

    it('quotes a trigger that names no operation of the class only when the lexer needs it', async () => {
        const r = await throughJson(model('', '                draft --> confirmed on elsewhere\n                confirmed --> archived on "Elsewhere"'));
        expect(r.errors).toEqual([]);
        expect(r.dsl).toContain('draft --> confirmed on elsewhere\n');
        expect(r.dsl).toContain('confirmed --> archived on "Elsewhere"');
    });

    it('quotes a condition name the lexer would not read as an identifier', async () => {
        const op = (name: string) => `            "Archive" on ArchiveOrder {
                unsafe
                precondition ${name} {
                    status = confirmed
                } rejects "Only a confirmed order is archived"
            }`;
        for (const [written, printed] of [['"Confirmed"', '"Confirmed"'], ['"then"', '"then"'], ['isConfirmed', 'isConfirmed'], ['"is confirmed"', '"is confirmed"']]) {
            const r = await throughJson(model(op(written), '                confirmed --> archived on "Archive"'));
            expect(r.errors, written).toEqual([]);
            expect(r.dsl).toContain(`precondition ${printed} {`);
        }
    });
});
