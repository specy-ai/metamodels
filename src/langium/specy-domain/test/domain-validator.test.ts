/**
 * An aggregate without `entities { … }`. The metamodel gives an aggregate 0..n
 * child entities (DOMAIN-METAMODEL.md, Aggregate): without the block it is the
 * cluster of its root alone, accepted by the parser and the validator, and it
 * survives the four encodings without gaining an empty `entities { }`. An
 * aggregate that lists itself is still refused: it is its own root.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { convert, read } from '../src/formats/index.js';

const root = resolve(import.meta.dirname, '..');
const TIMEOUT = 60_000;

const childless = `module Catalogue {
    aggregate Product :: "A product of the catalogue" {
        identity id : uuid
        fields {
            name : string
        }
    }
}
`;

const errors = async (text: string) =>
    (await read({ text, fileName: 'shop.domain' })).diagnostics.filter(d => d.severity === 'error').map(d => d.message);

describe('an aggregate without entities { … }', () => {
    it('is accepted: the cluster of its root alone', async () => {
        const r = await read({ text: childless, fileName: 'shop.domain' });
        expect(r.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
        expect(r.ok).toBe(true);
        expect(JSON.stringify(r.model)).toContain('"kind":"aggregate"');
    }, TIMEOUT);

    it('round-trips through JSON, YAML and Markdown without gaining an empty block', async () => {
        for (const to of ['json', 'yaml', 'markdown'] as const) {
            const out = await convert({ text: childless, fileName: 'shop.domain', to, strict: true });
            expect(out.ok, to).toBe(true);
            const back = await convert({ text: out.output, from: to, language: 'domain', to: 'dsl', strict: true });
            expect(back.ok, to).toBe(true);
            expect(back.output, to).toContain('aggregate Product');
            expect(back.output, to).not.toMatch(/entities\s*\{/);
        }
    }, TIMEOUT);

    it('still lists its non-root children when it has some', async () => {
        const withChild = childless
            .replace('            name : string\n        }\n', '            name : string\n        }\n        entities { Variant }\n')
            .replace('\n}\n', '\n    entity Variant {\n        identity id : uuid\n        fields {\n            colour : string\n        }\n    }\n}\n');
        expect(await errors(withChild)).toEqual([]);
        const dsl = (await convert({ text: withChild, fileName: 'shop.domain', to: 'dsl', strict: true })).output;
        expect(dsl).toMatch(/entities \{ Variant \}/);
    }, TIMEOUT);

    it('is refused when it lists itself: it is its own root', async () => {
        const self = childless.replace('            name : string\n        }\n', '            name : string\n        }\n        entities { Product }\n');
        expect(await errors(self)).toEqual([
            'An aggregate is its own root, so "Product" must not appear in its own `entities` list — that block names the non-root children of the cluster, and an aggregate without any omits it.',
        ]);
    }, TIMEOUT);

    it.skipIf(!existsSync(resolve(root, 'out/cli/index.js')))('passes the CLIs', () => {
        const dir = mkdtempSync(join(tmpdir(), 'specy-aggregate-'));
        try {
            const file = join(dir, 'shop.domain');
            writeFileSync(file, childless);
            for (const [cli, args] of [['out/cli/index.js', ['parse', file]], ['out/cli/specy.js', ['validate', file]]] as const) {
                const r = spawnSync(process.execPath, [resolve(root, cli), ...args], { encoding: 'utf8' });
                expect(r.stderr, cli).not.toMatch(/TypeError|An error occurred during validation|\[error\]/);
                expect(r.status, cli).toBe(0);
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, TIMEOUT);
});
