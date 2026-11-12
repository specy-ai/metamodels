/**
 * The domain validator on what the parser recovers from a syntax error: it
 * reports, it never throws. The case that crashed: an aggregate without
 * `entities { … }`. The metamodel gives an aggregate 1..n child entities
 * (DOMAIN-METAMODEL.md, Aggregate) and the grammar requires the block, so the
 * model is refused; it is refused with a diagnostic that says what to write,
 * and `specy-domain parse` still emits its best-effort output.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { read } from '../src/formats/index.js';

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

describe('an aggregate without entities { … }', () => {
    it('is refused with a diagnostic that says what to write, not a crash', async () => {
        const r = await read({ text: childless, fileName: 'shop.domain' });
        expect(r.ok).toBe(false);
        const messages = r.diagnostics.map(d => d.message);
        expect(messages).toContain("Expecting token of type 'entities' but found `}`.");
        expect(messages).toContain('Aggregate "Product" names no child entity: an aggregate is a root with the entities of its cluster, listed in `entities { … }` after its fields. A class with no children is an `entity`.');
        expect(messages.join('\n')).not.toMatch(/TypeError|An error occurred during validation/);
        // the best-effort model still comes out, with an empty list of children
        expect(JSON.stringify(r.model)).toContain('"entities":[]');
    }, TIMEOUT);

    it('is accepted as soon as it names a child, and a class without children is an entity', async () => {
        const withChild = childless.replace('            name : string\n        }\n', '            name : string\n        }\n        entities { Variant }\n').replace('\n}\n', '\n    entity Variant {\n        identity id : uuid\n        fields {\n            colour : string\n        }\n    }\n}\n');
        expect((await read({ text: withChild, fileName: 'shop.domain' })).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
        expect((await read({ text: childless.replace('aggregate Product', 'entity Product'), fileName: 'shop.domain' })).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    }, TIMEOUT);

    it.skipIf(!existsSync(resolve(root, 'out/cli/index.js')))('does not crash the CLIs', () => {
        const dir = mkdtempSync(join(tmpdir(), 'specy-aggregate-'));
        try {
            const file = join(dir, 'shop.domain');
            writeFileSync(file, childless);
            for (const [cli, args] of [['out/cli/index.js', ['parse', file]], ['out/cli/specy.js', ['validate', file]]] as const) {
                const r = spawnSync(process.execPath, [resolve(root, cli), ...args], { encoding: 'utf8' });
                expect(r.stderr, cli).not.toMatch(/TypeError|An error occurred during validation/);
                expect(r.stderr, cli).toMatch(/names no child entity/);
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, TIMEOUT);
});
