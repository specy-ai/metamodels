/**
 * The generation document (GENERATION-METAMODEL.md, src/schemas/generation.schema.json):
 * the schema accepts a full example and refuses malformed documents, the rules
 * of the document the schema cannot express are checked, and a generation is
 * recognised from its file name, its $schema or its members — never mistaken
 * for one of the five languages.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stringify as yamlStringify } from 'yaml';
import { GENERATION_SCHEMA, detectGeneration, read, readGeneration, validateGeneration, type Diagnostic } from '../src/formats/index.js';
import { isDateTime } from '../src/formats/kit/schema.js';
import { SCHEMAS } from '../src/formats/generated/schemas.js';

const root = resolve(import.meta.dirname, '..');
const schemaFile = resolve(root, '../../schemas/generation.schema.json');
const exampleFile = resolve(root, 'test/fixtures/orders.generation.json');
const exampleText = readFileSync(exampleFile, 'utf8');
const example = () => JSON.parse(exampleText) as Record<string, any>;

const errors = (ds: Diagnostic[]) => ds.filter(d => d.severity === 'error');
const messages = (ds: Diagnostic[]) => ds.map(d => `[${d.severity}${d.code ? ` ${d.code}` : ''}] ${d.message}`);

/** A small valid generation to break, rule by rule. */
function minimal(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        name: 'orders',
        kind: 'dataset',
        synthetic: true,
        createdAt: '2026-11-10T09:00:00Z',
        model: { digest: 'fa122f14260d1809' },
        recipe: { tool: 'specy-synthy', version: '0.13.0' },
        ...extra,
    };
}

const step = (n: number, at: string, more: Record<string, unknown> = {}) => ({ step: n, at, kind: 'command', ...more });

describe('the generation schema', () => {
    it('is the schema GENERATION_SCHEMA names, embedded as it is on disk', () => {
        const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
        expect(schema.$id).toBe(GENERATION_SCHEMA);
        expect(SCHEMAS.generation).toEqual(schema);
    });

    // npm test re-embeds the schemas into src/ but does not compile out/, which the CLI runs:
    // a schema change without `npx tsc` leaves `specy validate` and `specy instances` on the old one
    it.skipIf(!existsSync(resolve(root, 'out/formats/generated/schemas.js')))('is the schema the compiled CLI embeds (rebuild with npx tsc when this fails)', async () => {
        const compiled = (await import(pathToFileURL(resolve(root, 'out/formats/generated/schemas.js')).href)) as { SCHEMAS: Record<string, unknown> };
        expect(compiled.SCHEMAS.generation).toEqual(JSON.parse(readFileSync(schemaFile, 'utf8')));
    });

    it('accepts the full example: every section, a story on the orders model', () => {
        const r = readGeneration({ text: exampleText, fileName: exampleFile });
        expect(messages(r.diagnostics)).toEqual([]);
        expect(r.ok).toBe(true);
        expect(r.from).toBe('json');
        const doc = example();
        for (const key of ['individuals', 'log', 'checks', 'sameValues', 'patches', 'stubs', 'view', 'parent', 'warnings']) expect(doc).toHaveProperty(key);
        expect(new Set(doc.log.map((s: { kind: string }) => s.kind))).toEqual(new Set(['command', 'event', 'refresh', 'edit']));
        // the operation is the step's; the command only triggers it
        expect(doc.log[0]).toMatchObject({ operation: 'Place a new order', command: { name: 'PlaceOrder' } });
        expect(doc.log[1].rejection.state).toBe('draft');
        expect(doc.individuals[1]).toMatchObject({ $count: { lines: 2 }, $description: expect.any(String) });
        expect(doc.checks.some((c: { path?: string }) => c.path === 'lines[1]')).toBe(true);
        for (const key of ['locale', 'explode', 'boundaryLayouts']) expect(doc.view).toHaveProperty(key);
        expect(doc.view.contexts[0].foldedWidth).toBe(240);
    });

    it('accepts an operation that ran without a command', () => {
        const log = [{ step: 1, at: '2026-01-01T00:00:00Z', kind: 'command', outcome: 'accepted', operation: 'Restore stock for a product', about: { $ref: 'Product', id: 'p-1' } }];
        expect(messages(validateGeneration(minimal({ individuals: [], log })))).toEqual([]);
    });

    it('reads the same document from YAML', () => {
        const yaml = yamlStringify(example(), { version: '1.2' });
        const r = readGeneration({ text: yaml, fileName: 'orders-first-week.generation.yaml' });
        expect(r.from).toBe('yaml');
        expect(messages(r.diagnostics)).toEqual([]);
        expect(r.document).toEqual(example());
    });

    it('accepts the smallest generation: the six required members', () => {
        expect(messages(validateGeneration(minimal()))).toEqual([]);
        expect(messages(validateGeneration(minimal({ model: { sha256: 'a'.repeat(64) } })))).toEqual([]);
    });

    const malformed: [string, (d: Record<string, any>) => void, RegExp][] = [
        ['a missing name', d => delete d.name, /must have required property 'name'/],
        ['a missing recipe', d => delete d.recipe, /must have required property 'recipe'/],
        ['synthetic false', d => (d.synthetic = false), /\/synthetic must be equal to constant/],
        ['an unknown kind', d => (d.kind = 'movie'), /\/kind must be equal to one of the allowed values/],
        ['an unknown top-level member', d => (d.rows = []), /must NOT have additional properties: rows/],
        ['a name that cannot be a file stem', d => (d.name = '-orders'), /\/name must match pattern/],
        ['a model with neither sha256 nor digest', d => (d.model = { id: 'orders', file: 'orders.domain' }), /\/model must have required property/],
        ['a model sha256 that is not one', d => (d.model.sha256 = 'abc'), /\/model\/sha256 must match pattern/],
        ['a recipe without its version', d => delete d.recipe.version, /\/recipe must have required property 'version'/],
        ['a date where an instant is due', d => (d.createdAt = '2026-11-10'), /\/createdAt must match format "date-time"/],
        ['an instant without its offset', d => (d.createdAt = '2026-11-10T09:00:00'), /\/createdAt must match format "date-time"/],
        ['an individual without $id', d => delete d.individuals[0].$id, /\/individuals\/0 must have required property '\$id'/],
        ['a reference without its id', d => (d.individuals[1].customer = { $ref: 'Customer' }), /\/individuals\/1\/customer/],
        ['a negative $count', d => (d.individuals[1].$count.lines = -1), /\/individuals\/1\/\$count\/lines must be >= 0/],
        ['a $count that is not a whole number', d => (d.individuals[1].$count.lines = 1.5), /\/individuals\/1\/\$count\/lines must be integer/],
        ['the operation inside the command, where it used to be', d => (d.log[0].command.operation = 'Place a new order'), /\/log\/0\/command must NOT have additional properties: operation/],
        ['a step of an unknown kind', d => (d.log[0].kind = 'transition'), /\/log\/0\/kind must be equal to one of the allowed values/],
        ['a step numbered 0', d => (d.log[0].step = 0), /\/log\/0\/step must be >= 1/],
        ['a step without at', d => delete d.log[1].at, /\/log\/1 must have required property 'at'/],
        ['a transition without its target state', d => delete d.log[0].transition.to, /\/log\/0\/transition must have required property 'to'/],
        ['a check from an unknown source', d => (d.checks[0].source.kind = 'opinion'), /\/checks\/0\/source\/kind must be equal to one of the allowed values/],
        ['a patch of an unknown op', d => (d.patches[0].op = 'move'), /\/patches\/0\/op must be equal to one of the allowed values/],
        ['a same-value pair of one path', d => (d.sameValues[0].pairs = [['amount.amount']]), /\/sameValues\/0\/pairs\/0 must NOT have fewer than 2 items/],
        ['a stub without its digest', d => delete d.stubs[0].sha256, /\/stubs\/0 must have required property 'sha256'/],
        ['a fold level out of range', d => (d.view.levels['ctx:Orders'] = 4), /\/view\/levels\/ctx:Orders must be equal to one of the allowed values/],
        ['a position without y', d => delete d.view.positions['Order:7f3d1ee2-5b0c-4e8a-9f21-6d3c8a7b4e15'].y, /must have required property 'y'/],
        ['a negative cursor', d => (d.view.cursor = -1), /\/view\/cursor must be >= 0/],
    ];

    for (const [what, mutate, expected] of malformed) {
        it(`refuses ${what}`, () => {
            const doc = example();
            mutate(doc);
            const ds = validateGeneration(doc);
            expect(errors(ds).length).toBeGreaterThan(0);
            expect(ds.every(d => d.source === 'schema' || d.source === 'document')).toBe(true);
            expect(messages(ds).join('\n')).toMatch(expected);
        });
    }

    it('refuses what is not an object', () => {
        expect(readGeneration({ text: '[1, 2]', fileName: 'x.generation.json' }).ok).toBe(false);
        expect(readGeneration({ text: '{ not json', fileName: 'x.generation.json' }).diagnostics[0].message).toMatch(/invalid json/);
    });
});

describe('the rules of the document', () => {
    const rule = (doc: Record<string, unknown>, code: string) => validateGeneration(doc).filter(d => d.code === code);

    it('numbers the steps from 1 without gaps, and reports a gap once', () => {
        expect(rule(minimal({ log: [step(1, '2026-01-01T00:00:00Z'), step(2, '2026-01-01T00:00:00Z')] }), 'GEN-STEP')).toEqual([]);
        const gap = rule(minimal({ log: [step(1, '2026-01-01T00:00:00Z'), step(2, '2026-01-01T00:00:00Z'), step(4, '2026-01-01T00:00:00Z'), step(5, '2026-01-01T00:00:00Z')] }), 'GEN-STEP');
        expect(gap.map(d => d.message)).toEqual(['/log/2/step is 4, expected 3: log steps are numbered from 1 without gaps']);
        expect(gap[0].severity).toBe('error');
        expect(rule(minimal({ log: [step(2, '2026-01-01T00:00:00Z')] }), 'GEN-STEP')[0].message).toMatch(/^\/log\/0\/step is 2, expected 1/);
    });

    it('keeps at from decreasing, comparing instants across offsets', () => {
        expect(rule(minimal({ log: [step(1, '2026-01-01T10:00:00Z'), step(2, '2026-01-01T10:00:00Z'), step(3, '2026-01-01T12:30:00+02:00')] }), 'GEN-AT')).toEqual([]);
        // 05:00+02:00 is 03:00Z: earlier than 03:30Z, although the text sorts after it
        const back = rule(minimal({ log: [step(1, '2025-06-08T03:30:00Z'), step(2, '2025-06-08T05:00:00+02:00')] }), 'GEN-AT');
        expect(back.map(d => d.message)).toEqual(['/log/1/at 2025-06-08T05:00:00+02:00 is earlier than 2025-06-08T03:30:00Z, the at of step 1: at never decreases along the log']);
    });

    it('takes the cause of a step among the earlier steps', () => {
        const log = (cause: number) => [step(1, '2026-01-01T00:00:00Z'), step(2, '2026-01-01T00:00:00Z', { causedBy: { step: cause, event: 'OrderPlaced' } })];
        expect(rule(minimal({ log: log(1) }), 'GEN-CAUSE')).toEqual([]);
        expect(rule(minimal({ log: log(2) }), 'GEN-CAUSE').map(d => d.message)).toEqual(['/log/1/causedBy/step is 2: a step is caused by an earlier step, lower than 2']);
        expect(rule(minimal({ log: log(5) }), 'GEN-CAUSE')).toHaveLength(1);
    });

    it('finds the patch of an edit step in patches', () => {
        const patch = { op: 'set', target: { $ref: 'Order', id: 'o-1' }, path: 'status', value: 'confirmed', at: '2026-01-01T00:00:00Z' };
        const edit = (more: Record<string, unknown>) => [step(1, '2026-01-01T00:00:00Z', { kind: 'edit', ...more })];
        expect(rule(minimal({ log: edit({ patch: 0 }), patches: [patch] }), 'GEN-PATCH')).toEqual([]);
        expect(rule(minimal({ log: edit({ patch: 1 }), patches: [patch] }), 'GEN-PATCH').map(d => d.message)).toEqual(['/log/0/patch is 1, and patches holds 1 (0..0): an edit step names a patch of the document']);
        expect(rule(minimal({ log: edit({ patch: 0 }) }), 'GEN-PATCH')[0].message).toMatch(/patches holds none/);
        // an edit step without its patch can be neither undone nor replayed (rule 5): an error
        const missing = rule(minimal({ log: edit({}), patches: [patch] }), 'GEN-PATCH');
        expect(missing.map(d => d.severity)).toEqual(['error']);
        // a patch index on another kind of step is not an edit's
        expect(rule(minimal({ log: [step(1, '2026-01-01T00:00:00Z', { patch: 3 })] }), 'GEN-PATCH')).toEqual([]);
    });

    it('never holds two individuals with the same $entity, $context and $id', () => {
        const order = (id: unknown, more: Record<string, unknown> = {}) => ({ $entity: 'Order', $id: id, ...more });
        expect(rule(minimal({ individuals: [order('o-1'), order('o-2'), { $entity: 'Payment', $id: 'o-1' }] }), 'GEN-DUPLICATE')).toEqual([]);
        // two contexts may each declare an Order
        expect(rule(minimal({ individuals: [order('o-1', { $context: 'Sales' }), order('o-1', { $context: 'Billing' })] }), 'GEN-DUPLICATE')).toEqual([]);
        const twice = rule(minimal({ individuals: [order('o-1'), order('o-2'), order('o-1', { status: 'draft' })] }), 'GEN-DUPLICATE');
        expect(twice.map(d => d.message)).toEqual(['/individuals/2 Order:o-1 is also at /individuals/0: two individuals never share $entity, $context and $id']);
        expect(rule(minimal({ individuals: [order('o-1', { $context: 'Sales' }), order('o-1', { $context: 'Sales' })] }), 'GEN-DUPLICATE')[0].message).toMatch(/Order:o-1 \(context Sales\)/);
        // an identity is one value, whether written as text or as a number
        expect(rule(minimal({ individuals: [order(7), order('7')] }), 'GEN-DUPLICATE')).toHaveLength(1);
    });

    it('keeps an owned individual inside its owner only', () => {
        const line = (id: string) => ({ $entity: 'OrderNote', $id: id, text: 'leave at the door' });
        const owner = (id: string, notes: unknown[]) => ({ $entity: 'Order', $id: id, notes, address: { city: 'Sampletown' } });
        expect(rule(minimal({ individuals: [owner('o-1', [line('n-1'), line('n-2')]), owner('o-2', [line('n-3')])] }), 'GEN-OWNED')).toEqual([]);
        const alsoTop = rule(minimal({ individuals: [owner('o-1', [line('n-1')]), line('n-1')] }), 'GEN-OWNED');
        expect(alsoTop.map(d => d.message)).toEqual(['/individuals/1 OrderNote:n-1 is owned by Order:o-1 and also at /individuals/0/notes/0: an owned individual appears inside its owner only']);
        const twoOwners = rule(minimal({ individuals: [owner('o-1', [line('n-1')]), owner('o-2', [line('n-1')])] }), 'GEN-OWNED');
        expect(twoOwners.map(d => d.message)).toEqual(['/individuals/1/notes/0 OrderNote:n-1 is owned by Order:o-2 and also at /individuals/0/notes/0: an owned individual appears inside its owner only']);
        // nested deeper, under a value
        const deep = { $entity: 'Order', $id: 'o-3', delivery: { notes: [line('n-1')] } };
        expect(rule(minimal({ individuals: [line('n-1'), deep] }), 'GEN-OWNED')[0].message).toMatch(/^\/individuals\/1\/delivery\/notes\/0 OrderNote:n-1 is owned by Order:o-3/);
        // a reference to the owned individual is not a second appearance
        expect(rule(minimal({ individuals: [owner('o-1', [line('n-1')]), { $entity: 'Parcel', $id: 'p-1', note: { $ref: 'OrderNote', id: 'n-1' } }] }), 'GEN-OWNED')).toEqual([]);
    });

    it('counts in $count at least the elements the list holds', () => {
        const order = (count: number | undefined, lines: unknown[] | undefined) => ({ $entity: 'Order', $id: 'o-1', ...(count === undefined ? {} : { $count: { lines: count } }), ...(lines ? { lines } : {}) });
        const line = { productId: 'p-1', quantity: 1 };
        for (const [count, lines] of [[3, [line]], [1, [line]], [5, []], [5, undefined], [undefined, [line, line]]] as const) {
            expect(rule(minimal({ individuals: [order(count, lines as unknown[] | undefined)] }), 'GEN-COUNT'), `${count} / ${lines?.length}`).toEqual([]);
        }
        const fewer = rule(minimal({ individuals: [order(1, [line, line, line])] }), 'GEN-COUNT');
        expect(fewer.map(d => `${d.severity} ${d.message}`)).toEqual(['error /individuals/0/$count/lines is 1, and lines holds 3: $count is the size of the whole collection, at least the elements the document holds']);
        // inside an owner too
        const nested = { $entity: 'Order', $id: 'o-2', shipments: [{ $entity: 'Shipment', $id: 's-1', $count: { parcels: 0 }, parcels: [{ weight: 2 }] }] };
        expect(rule(minimal({ individuals: [nested] }), 'GEN-COUNT')[0].message).toMatch(/^\/individuals\/0\/shipments\/0\/\$count\/parcels is 0, and parcels holds 1/);
    });

    it('names the projection of a refresh step, and nowhere else', () => {
        const projection = { entity: 'ProductListing', by: 'CatalogueFeed', source: { entity: 'Product' } };
        const refresh = (more: Record<string, unknown>) => minimal({ individuals: [], log: [step(1, '2026-01-01T00:00:00Z', { kind: 'refresh', ...more })] });
        expect(rule(refresh({ projection }), 'GEN-REFRESH')).toEqual([]);
        expect(rule(refresh({}), 'GEN-REFRESH').map(d => `${d.severity} ${d.message}`)).toEqual([
            'warning /log/0 is a refresh step that names no projection: projection names the read-only entity brought up to date, and the entity it copies',
        ]);
        expect(rule(refresh({ projection, about: { $ref: 'ProductListing', id: 'p-1' }, operation: 'Refresh the listing' }), 'GEN-REFRESH').map(d => `${d.severity} ${d.message}`)).toEqual([
            'warning /log/0/about is on a refresh step: a refresh is about a whole projection, not about one instance',
            'warning /log/0/operation is on a refresh step: no operation of the model ran; the service that projects the entity is projection.by',
        ]);
        expect(rule(minimal({ individuals: [], log: [step(1, '2026-01-01T00:00:00Z', { projection })] }), 'GEN-REFRESH').map(d => `${d.severity} ${d.message}`)).toEqual([
            'error /log/0/projection is on a step of kind command: only a refresh step names a projection',
        ]);
        // the schema: an entity, and nothing it does not know
        expect(messages(validateGeneration(refresh({ projection: { by: 'CatalogueFeed' } }))).join('\n')).toMatch(/projection must have required property 'entity'/);
    });

    it('warns of a cursor past the last step, in the carried form', () => {
        const log = [step(1, '2026-01-01T00:00:00Z')];
        expect(rule(minimal({ individuals: [], log, view: { cursor: 1 } }), 'GEN-CURSOR')).toEqual([]);
        expect(rule(minimal({ individuals: [], log, view: { cursor: 2 } }), 'GEN-CURSOR').map(d => d.severity)).toEqual(['warning']);
        // the recipe form does not hold its whole log: a reader makes the edit steps when it replays the patches
        expect(rule(minimal({ log, view: { cursor: 2 } }), 'GEN-CURSOR')).toEqual([]);
    });

    it('holds on the full example, and stays quiet on what the schema already refused', () => {
        expect(validateGeneration(example()).filter(d => d.source === 'document')).toEqual([]);
        const garbage = { ...minimal(), log: 'x', individuals: [1, null, { $entity: 3 }], patches: {}, view: [] };
        const ds = validateGeneration(garbage);
        expect(ds.filter(d => d.source === 'document')).toEqual([]);
        expect(errors(ds).length).toBeGreaterThan(0);
    });
});

describe('the rules of hand edits', () => {
    const gardenText = readFileSync(resolve(root, 'test/fixtures/garden.generation.json'), 'utf8');
    const garden = () => JSON.parse(gardenText) as Record<string, any>;
    const rule = (doc: Record<string, unknown>, code: string) => validateGeneration(doc).filter(d => d.code === code);
    const at = '2026-03-01T08:00:00Z';
    const ref = (cls: string, id: string | number) => ({ $ref: cls, id });
    const member = (id: string, more: Record<string, unknown> = {}) => ({ $entity: 'Member', $id: id, ...more });
    const edit = (n: number, patch: number, about: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ step: n, at, kind: 'edit', patch, about, ...more });
    const patch = (op: string, target: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ op, target, at: '2026-11-10T09:00:00Z', ...more });
    /** A small carried-form document: these individuals, this log, these patches. */
    const carried = (individuals: unknown[], log: unknown[], patches: unknown[]) => minimal({ recipe: { tool: 'story builder', version: '0.1.0', asOf: at }, individuals, log, patches });
    /** Steps numbered again after a step was taken out. */
    const renumber = (log: Record<string, any>[]) => log.forEach((s, i) => (s.step = i + 1));

    it('accepts the garden: carried form, one patch of each op with its edit step, and one skipped patch', () => {
        const doc = garden();
        expect(messages(validateGeneration(doc))).toEqual([]);
        expect(doc.patches.map((p: { op: string; path?: string }) => `${p.op}${p.path ? ' path' : ''}`)).toEqual(['set path', 'relink path', 'set path', 'add path', 'add', 'remove', 'remove path']);
        expect(doc.patches.filter((p: { skipped?: string }) => p.skipped)).toHaveLength(1);
        const edits = doc.log.filter((s: { kind: string }) => s.kind === 'edit');
        expect(edits.map((s: { patch: number }) => s.patch)).toEqual([0, 1, 3, 4, 5, 6]);
        expect(edits[0].changes[0]).toHaveProperty('from', 12);
        // a child entity added: one change of its owner's collection, from the list before to the list after
        expect(edits[2].changes[0]).toMatchObject({ path: 'beds', from: [{ $id: 'b-1' }, { $id: 'b-2' }], to: [{ $id: 'b-1' }, { $id: 'b-2' }, { $id: 'b-3' }] });
        expect(edits[3].created).toEqual([ref('Member', 'm-3')]);
        expect(edits[4].removed[0]).toMatchObject({ $entity: 'Member', $id: 'm-1' });
    });

    describe('rule 5: edit steps and the patches they name', () => {
        it('names a patch once', () => {
            const doc = garden();
            doc.log[2].patch = 0;
            expect(rule(doc, 'GEN-PATCH-TWICE').map(d => d.message)).toEqual(['/log/2/patch is 0, which step 2 names already: a patch has one edit step']);
            expect(rule(doc, 'GEN-PATCH-ORDER')).toEqual([]);
            // and patch 1 has lost its step
            expect(rule(doc, 'GEN-PATCH-STEP').map(d => d.message)).toEqual(['/patches/1 applied (it is not skipped), and no edit step names it: in the carried form, every patch that applied has its edit step']);
        });

        it('names the patches in the order they were made', () => {
            const doc = garden();
            [doc.log[1].patch, doc.log[2].patch] = [1, 0];
            [doc.log[1].changes, doc.log[2].changes] = [doc.log[2].changes, doc.log[1].changes];
            expect(rule(doc, 'GEN-PATCH-ORDER').map(d => d.message)).toEqual(['/log/2/patch is 0, after step 2 named patch 1: edit steps name the patches in the order they were made']);
            expect(rule(doc, 'GEN-PATCH-TWICE')).toEqual([]);
            // gaps are fine: the skipped patch 2 has no step between 1 and 3
            expect(rule(garden(), 'GEN-PATCH-ORDER')).toEqual([]);
        });

        it('never names a skipped patch', () => {
            const doc = garden();
            doc.log[2].patch = 2;
            const found = rule(doc, 'GEN-PATCH-SKIPPED');
            expect(found.map(d => `${d.severity} ${d.message}`)).toEqual(['error /log/2/patch is 2, a skipped patch ("Plot declares no slot soil."): a skipped patch changed nothing and has no step']);
        });

        it('names a patch that exists, and always names one', () => {
            const doc = garden();
            doc.log[6].patch = 7;
            expect(rule(doc, 'GEN-PATCH').map(d => d.message)).toEqual(['/log/6/patch is 7, and patches holds 7 (0..6): an edit step names a patch of the document']);
            delete doc.log[6].patch;
            expect(rule(doc, 'GEN-PATCH').map(d => `${d.severity} ${d.message}`)).toEqual(['error /log/6 is an edit step that names no patch (patch: its index in patches)']);
        });
    });

    describe('rule 7: in the carried form, every applied patch has its edit step', () => {
        it('reports an applied patch without its step', () => {
            const doc = garden();
            doc.log.splice(4, 1);
            renumber(doc.log);
            expect(rule(doc, 'GEN-PATCH-STEP').map(d => d.message)).toEqual(['/patches/4 applied (it is not skipped), and no edit step names it: in the carried form, every patch that applied has its edit step']);
        });

        it('asks no step of a skipped patch, nor of any patch in the recipe form', () => {
            expect(rule(garden(), 'GEN-PATCH-STEP')).toEqual([]);
            const recipe = garden();
            delete recipe.individuals;
            delete recipe.log;
            expect(messages(validateGeneration(recipe))).toEqual([]);
        });
    });

    describe('rule 9: the recipe form has neither individuals, nor log, nor checks, nor sameValues', () => {
        const tail = 'and the document has no individuals: the recipe form has neither individuals, nor log, nor checks, nor sameValues (rule 9); a reader produces them all from the recipe';
        it('refuses a log without individuals', () => {
            const doc = garden();
            delete doc.individuals;
            expect(rule(doc, 'GEN-RECIPE-LOG').map(d => `${d.severity} ${d.message}`)).toEqual([`error /log is present (7 step(s)), ${tail}`]);
            // even an empty one: the recipe form has none
            expect(rule(minimal({ log: [] }), 'GEN-RECIPE-LOG')).toHaveLength(1);
            expect(rule(minimal(), 'GEN-RECIPE-LOG')).toEqual([]);
            // and the carried form may have one, or not
            expect(rule(minimal({ individuals: [] }), 'GEN-RECIPE-LOG')).toEqual([]);
            expect(rule(garden(), 'GEN-RECIPE-LOG')).toEqual([]);
        });

        it('refuses checks and same values without individuals', () => {
            const check = { about: ref('Plot', 'p-1'), label: 'one bed at least', holds: true };
            const same = { from: ref('Plot', 'p-1'), to: ref('Member', 'm-2'), pairs: [['gardener', '$label']] };
            const recipe = minimal({ checks: [check], sameValues: [same, same] });
            expect(rule(recipe, 'GEN-RECIPE-CHECKS').map(d => `${d.severity} ${d.message}`)).toEqual([`error /checks is present (1 check(s)), ${tail}`]);
            expect(rule(recipe, 'GEN-RECIPE-SAMEVALUES').map(d => `${d.severity} ${d.message}`)).toEqual([`error /sameValues is present (2 entry(s)), ${tail}`]);
            // the carried form keeps them
            const kept = { ...garden(), checks: [check], sameValues: [same] };
            expect(rule(kept, 'GEN-RECIPE-CHECKS')).toEqual([]);
            expect(rule(kept, 'GEN-RECIPE-SAMEVALUES')).toEqual([]);
        });

        it('counts in the recipe form\'s cursor the steps a reader ends up with', () => {
            expect(rule(minimal({ view: { cursor: 12 } }), 'GEN-CURSOR')).toEqual([]);
        });

        it('makes a fork a carried-form generation', () => {
            expect(rule(minimal({ parent: { name: 'garden', step: 3 } }), 'GEN-FORK').map(d => `${d.severity} ${d.message}`)).toEqual([
                "error /parent names the generation this one was forked from, and the document has no individuals: a fork is in the carried form, the parent's state as of that step",
            ]);
            expect(rule({ ...garden(), parent: { name: 'garden', step: 3 } }, 'GEN-FORK')).toEqual([]);
        });
    });

    describe('rule 8: an add without path creates the individual its target names', () => {
        it('compares $entity, $id and $context with the target', () => {
            for (const change of [(v: any) => (v.$id = 'm-4'), (v: any) => (v.$entity = 'Gardener'), (v: any) => (v.$context = 'Allotments')]) {
                const doc = garden();
                change(doc.patches[4].value);
                const found = rule(doc, 'GEN-ADD-TARGET');
                expect(found).toHaveLength(1);
                expect(found[0].message).toMatch(/^\/patches\/4\/value is .*, and the target is Member:m-3: the value of an add without path is the individual its target names \(\$entity, \$id and \$context\)$/);
            }
            // the same context on both sides, or the same identity written as text and as a number, is the same key
            const same = garden();
            same.patches[4].value.$context = 'Allotments';
            same.patches[4].target.$context = 'Allotments';
            expect(rule(same, 'GEN-ADD-TARGET')).toEqual([]);
            const numeric = minimal({ patches: [patch('add', ref('Member', 7), { value: member('7') })] });
            expect(rule(numeric, 'GEN-ADD-TARGET')).toEqual([]);
        });

        it('refuses a value that is not an individual', () => {
            for (const value of [{ joinedOn: '2026-02-20' }, ref('Member', 'm-3'), 'm-3', null]) {
                const doc = garden();
                doc.patches[4].value = value;
                expect(rule(doc, 'GEN-ADD-VALUE').map(d => d.message), JSON.stringify(value)).toEqual(['/patches/4/value is not an individual ($entity and $id): an add without path creates an instance of its own, and its value is that individual']);
            }
            // with a path, the value may be a value: crops is a list of texts
            const values = garden();
            values.patches[6] = patch('add', ref('Plot', 'p-1'), { path: 'crops', value: 'squash' });
            expect(rule(values, 'GEN-ADD-VALUE')).toEqual([]);
        });

        it('holds of a skipped patch too: the patch itself is malformed', () => {
            const doc = garden();
            doc.patches[2] = patch('add', ref('Member', 'm-9'), { value: member('m-8'), skipped: 'Member m-8 exists already.' });
            expect(rule(doc, 'GEN-ADD-TARGET')).toHaveLength(1);
        });
    });

    describe('the members of the format', () => {
        it('never lets an applied patch reach $id, $entity or $context', () => {
            for (const path of ['$id', '$entity', '$context', '$id.code']) {
                const doc = garden();
                doc.patches[0].path = path;
                expect(rule(doc, 'GEN-PATCH-ID').map(d => `${d.severity} ${d.message}`), path).toEqual([`error /patches/0/path is ${path}: no patch changes an instance's identity, class or context; a patch that tries does not apply, and carries skipped`]);
            }
            // a skipped one says it did not apply: nothing to report
            const skipped = garden();
            skipped.patches[2].path = '$id';
            expect(rule(skipped, 'GEN-PATCH-ID')).toEqual([]);
            expect(rule(skipped, 'GEN-PATCH-PATH')).toEqual([]);
        });

        it('lets a set reach $label and $description, and warns of any other member', () => {
            for (const path of ['$label', '$description']) {
                const doc = garden();
                doc.patches[0].path = path;
                expect(rule(doc, 'GEN-PATCH-PATH'), path).toEqual([]);
            }
            for (const [op, path] of [['set', '$text'], ['set', '$count'], ['set', '$identity'], ['relink', '$label'], ['set', '$label.short']]) {
                const doc = garden();
                doc.patches[0].op = op;
                doc.patches[0].path = path;
                expect(rule(doc, 'GEN-PATCH-PATH').map(d => d.severity), `${op} ${path}`).toEqual(['warning']);
            }
        });
    });

    describe('the target of an applied patch, in the carried form', () => {
        const m2 = member('m-2');
        it('is among the individuals', () => {
            const doc = carried([m2], [edit(1, 0, ref('Member', 'm-1'), { changes: [] })], [patch('set', ref('Member', 'm-1'), { path: 'joinedOn', value: '2026-01-01' })]);
            expect(rule(doc, 'GEN-PATCH-TARGET').map(d => `${d.severity} ${d.message}`)).toEqual([
                'warning /patches/0/target is Member:m-1, which this applied patch edits, and it is not among the individuals: in the carried form it is there, unless something later deleted it or its owner',
            ]);
            // an owned child is a target like any other
            const plot = { $entity: 'Plot', $id: 'p-1', beds: [{ $entity: 'Bed', $id: 'b-1', crop: 'leek' }] };
            expect(rule(carried([plot], [edit(1, 0, ref('Bed', 'b-1'))], [patch('set', ref('Bed', 'b-1'), { path: 'crop', value: 'leek' })]), 'GEN-PATCH-TARGET')).toEqual([]);
        });

        it('may be gone when a later patch or a later step deleted it', () => {
            const joined = { changes: [{ target: ref('Member', 'm-1'), path: 'joinedOn', from: '2024-09-03', to: '2026-01-01' }] };
            const byPatch = carried(
                [m2],
                [edit(1, 0, ref('Member', 'm-1'), joined), edit(2, 1, ref('Member', 'm-1'), { removed: [member('m-1')] })],
                [patch('set', ref('Member', 'm-1'), { path: 'joinedOn', value: '2026-01-01' }), patch('remove', ref('Member', 'm-1'))],
            );
            expect(messages(validateGeneration(byPatch))).toEqual([]);
            const byStep = carried(
                [m2],
                [edit(1, 0, ref('Member', 'm-1'), joined), { step: 2, at, kind: 'command', outcome: 'accepted', operation: 'Close a membership', about: ref('Member', 'm-1'), removed: [member('m-1')] }],
                [patch('set', ref('Member', 'm-1'), { path: 'joinedOn', value: '2026-01-01' })],
            );
            expect(messages(validateGeneration(byStep))).toEqual([]);
        });

        it('is no longer there once deleted, unless it was created again; and the step that removed it says so too', () => {
            const kept = carried([m2], [edit(1, 0, ref('Member', 'm-2'), { removed: [m2] })], [patch('remove', ref('Member', 'm-2'))]);
            expect(rule(kept, 'GEN-PATCH-TARGET').map(d => d.message)).toEqual([
                '/patches/0/target is Member:m-2, which this applied patch deletes, and it is still among the individuals (/individuals/0): a deleted instance is no longer there, unless something later created it again',
            ]);
            expect(rule(kept, 'GEN-REMOVED').map(d => d.severity)).toEqual(['error']);
            // removed, then added again by a later patch: there again, and no rule broken
            const again = carried(
                [m2, member('m-1', { joinedOn: '2026-03-01' })],
                [edit(1, 0, ref('Member', 'm-1'), { removed: [member('m-1', { joinedOn: '2024-09-03' })] }), edit(2, 1, ref('Member', 'm-1'), { created: [ref('Member', 'm-1')] })],
                [patch('remove', ref('Member', 'm-1')), patch('add', ref('Member', 'm-1'), { value: member('m-1', { joinedOn: '2026-03-01' }) })],
            );
            expect(messages(validateGeneration(again))).toEqual([]);
        });

        it('is not checked when the patch is skipped, nor in the recipe form', () => {
            const skipped = carried([m2], [], [patch('set', ref('Member', 'm-9'), { path: 'joinedOn', value: '2026-01-01', skipped: 'There is no Member m-9.' })]);
            expect(messages(validateGeneration(skipped))).toEqual([]);
            const recipe = minimal({ patches: [patch('set', ref('Member', 'm-9'), { path: 'joinedOn', value: '2026-01-01' })] });
            expect(messages(validateGeneration(recipe))).toEqual([]);
        });
    });

    describe('an edit step', () => {
        it('is about its patch\'s target', () => {
            const doc = garden();
            doc.log[1].about = ref('Member', 'm-2');
            expect(rule(doc, 'GEN-EDIT-ABOUT').map(d => `${d.severity} ${d.message}`)).toEqual(["warning /log/1/about is Member:m-2, and patch 0 is made on Plot:p-1: an edit step is about its patch's target"]);
        });

        it('stands at the generation\'s clock where it was appended: the step before it, or recipe.asOf', () => {
            const doc = garden();
            doc.log[6].at = '2026-03-02T00:00:00Z';
            expect(rule(doc, 'GEN-EDIT-AT').map(d => `${d.severity} ${d.message}`)).toEqual(['warning /log/6/at is 2026-03-02T00:00:00Z: an edit step stands at the generation\'s clock where it is appended, 2026-03-01T08:00:00Z (the at of step 6)']);
            const first = carried([member('m-2')], [{ ...edit(1, 0, ref('Member', 'm-2')), at: '2026-03-01T09:00:00+01:00' }], [patch('set', ref('Member', 'm-2'), { path: '$label', value: 'Second' })]);
            // 09:00+01:00 is 08:00Z: the same instant as recipe.asOf
            expect(rule(first, 'GEN-EDIT-AT')).toEqual([]);
            (first.log as any[])[0].at = '2026-03-01T10:00:00Z';
            expect(rule(first, 'GEN-EDIT-AT')[0].message).toMatch(/2026-03-01T08:00:00Z \(recipe\.asOf\)$/);
        });
    });

    describe('what an edit step records', () => {
        it('is exact', () => {
            const doc = garden();
            doc.log[1].exact = false;
            expect(rule(doc, 'GEN-EDIT-EXACT').map(d => `${d.severity} ${d.message}`)).toEqual(['error /log/1/exact is false: an edit step is exact, it records everything its patch changed']);
            doc.log[1].exact = true;
            expect(rule(doc, 'GEN-EDIT-EXACT')).toEqual([]);
        });

        it('holds what undoes its patch, for each op', () => {
            const cases: [string, (d: Record<string, any>) => void, string][] = [
                ['set without its change', d => (d.log[1].changes[0].path = 'name'), '/log/1 records no change of area of Plot:p-1, which undoes patch 0 (set area)'],
                ['relink with the change of another instance', d => (d.log[2].changes[0].target = ref('Plot', 'p-2')), '/log/2 records no change of gardener of Plot:p-1, which undoes patch 1 (relink gardener)'],
                ['add with path without the collection change', d => delete d.log[3].changes, '/log/3 records no change of the collection beds of Plot:p-1, from the list before to the list after, which undoes patch 3 (add beds)'],
                ['add without path without created', d => delete d.log[4].created, '/log/4 records no Member:m-3 in created, which undoes patch 4 (add)'],
                ['remove without path with neither removed nor a change', d => delete d.log[5].removed, "/log/5 records no Member:m-1 in removed (an instance of its own), nor a change of its owner's collection (an owned one), which undoes patch 5 (remove)"],
                ['remove with path without the change of the list', d => (d.log[6].changes[0].path = 'crops[2]'), '/log/6 records no change of the collection crops of Plot:p-1, from the list before to the list after, which undoes patch 6 (remove crops[2])'],
            ];
            for (const [what, change, message] of cases) {
                const doc = garden();
                change(doc);
                expect(rule(doc, 'GEN-EDIT-UNDO').map(d => `${d.severity} ${d.message}`), what).toEqual([`error ${message}: an edit step carries what it takes to undo its patch`]);
            }
            // an owned child removed by its own reference: the change of its owner's collection undoes it
            const owned = carried(
                [{ $entity: 'Plot', $id: 'p-1', beds: [] }],
                [edit(1, 0, ref('Bed', 'b-1'), { changes: [{ target: ref('Plot', 'p-1'), path: 'beds', from: [{ $entity: 'Bed', $id: 'b-1' }], to: [] }] })],
                [patch('remove', ref('Bed', 'b-1'))],
            );
            expect(messages(validateGeneration(owned))).toEqual([]);
        });

        it('names in created and removed the instance of its own only: what it owns comes and goes with it', () => {
            const tail = 'created and removed name the instance of its own only; what it owns comes and goes with it';
            const bed = (id: string) => ({ $entity: 'Bed', $id: id });
            const plot = { $entity: 'Plot', $id: 'p-2', beds: [bed('b-7')] };
            const adds = carried([plot], [edit(1, 0, ref('Plot', 'p-2'), { created: [ref('Plot', 'p-2')] })], [patch('add', ref('Plot', 'p-2'), { value: plot })]);
            expect(messages(validateGeneration(adds))).toEqual([]);
            (adds.log as any[])[0].created.push(ref('Bed', 'b-7'));
            expect(rule(adds, 'GEN-EDIT-UNDO').map(d => d.message)).toEqual([`/log/0 names Bed:b-7 in created, and patch 0 adds Plot:p-2: ${tail}`]);
            const deletes = carried([], [edit(1, 0, ref('Plot', 'p-2'), { removed: [plot] })], [patch('remove', ref('Plot', 'p-2'))]);
            expect(messages(validateGeneration(deletes))).toEqual([]);
            (deletes.log as any[])[0].removed.push(bed('b-7'));
            expect(rule(deletes, 'GEN-EDIT-UNDO').map(d => d.message)).toEqual([`/log/0 names Bed:b-7 in removed, and patch 0 deletes Plot:p-2: ${tail}`]);
            (deletes.log as any[])[0].removed.pop();
            (deletes.log as any[])[0].created = [ref('Plot', 'p-2')];
            expect(rule(deletes, 'GEN-EDIT-UNDO').map(d => d.message)).toEqual(['/log/0 names Plot:p-2 in created, and patch 0 deletes Plot:p-2: a deletion creates nothing']);
            // an add that replaced a $partial individual removes that one, under the target's key, and nothing else
            const partial = member('m-5', { $partial: true });
            const replaced = carried([member('m-5')], [edit(1, 0, ref('Member', 'm-5'), { removed: [partial, member('m-6')], created: [ref('Member', 'm-5')] })], [patch('add', ref('Member', 'm-5'), { value: member('m-5') })]);
            expect(rule(replaced, 'GEN-EDIT-UNDO').map(d => d.message)).toEqual([`/log/0 names Member:m-6 in removed, and patch 0 adds Member:m-5: ${tail}`]);
        });

        it('records no created or removed entry for an element added to or removed from a collection', () => {
            const doc = garden();
            doc.log[3].created = [ref('Bed', 'b-3')];
            expect(rule(doc, 'GEN-EDIT-UNDO').map(d => d.message)).toEqual([
                "/log/3 has created entries, and patch 3 changes the collection beds of Plot:p-1: such an edit records one change of the owner's collection slot, and no created or removed entry",
            ]);
        });

        it('falls back on createdAt for the at of a first step when the recipe has no asOf', () => {
            const first = minimal({ individuals: [member('m-2')], log: [{ ...edit(1, 0, ref('Member', 'm-2')), at: '2026-11-10T09:00:00Z', changes: [{ target: ref('Member', 'm-2'), path: '$label', to: 'Second' }] }], patches: [patch('set', ref('Member', 'm-2'), { path: '$label', value: 'Second' })] });
            expect(rule(first, 'GEN-EDIT-AT')).toEqual([]);
            (first.log as any[])[0].at = '2026-11-10T10:00:00Z';
            expect(rule(first, 'GEN-EDIT-AT')[0].message).toMatch(/2026-11-10T09:00:00Z \(createdAt, the recipe having no asOf\)$/);
        });
    });

    describe('slot paths', () => {
        it('are names joined by dots, with positions counted from 1, wherever the document points inside an instance', () => {
            const cases: [string, (d: Record<string, any>) => void, string][] = [
                ['a patch', d => (d.patches[6].path = 'crops[0]'), '/patches/6/path'],
                ['a change', d => (d.log[1].changes[0].path = 'area..value'), '/log/1/changes/0/path'],
                ['a $text key', d => (d.individuals[2].$text = { 'crops[0]': 'tomato' }), '/individuals/2/$text/crops[0]'],
                ['a check', d => (d.checks = [{ about: ref('Plot', 'p-1'), label: 'one bed at least', holds: true, path: 'beds/1' }]), '/checks/0/path'],
                ['a same-value pair', d => (d.sameValues = [{ from: ref('Plot', 'p-1'), to: ref('Member', 'm-2'), pairs: [['gardener', '[1]']] }]), '/sameValues/0/pairs/0/1'],
            ];
            for (const [what, change, where] of cases) {
                const doc = garden();
                change(doc);
                const found = rule(doc, 'GEN-PATH');
                expect(found.map(d => d.severity), what).toEqual(['error']);
                expect(found[0].message.startsWith(`${where} is "`), `${what}: ${found[0].message}`).toBe(true);
            }
            const fine = garden();
            fine.individuals[2].$text = { area: '14 m²', 'crops[1]': 'Tomato', 'beds[2].crop': 'Leek' };
            fine.checks = [{ about: ref('Plot', 'p-1'), label: 'one bed at least', holds: true, path: 'beds[1]' }];
            expect(rule(fine, 'GEN-PATH')).toEqual([]);
        });

        it('have the shape their op allows', () => {
            const cases: [string, Record<string, unknown>, RegExp][] = [
                ['a remove of a whole slot', patch('remove', ref('Plot', 'p-1'), { path: 'crops' }), /^\/patches\/0\/path is crops: a remove with path ends with a position in a list of values/],
                ['an add at a position', patch('add', ref('Plot', 'p-1'), { path: 'crops[2]', value: 'kale' }), /^\/patches\/0\/path is crops\[2\]: an add with path names the collection by its slot, without a position/],
                ['a relink of one element', patch('relink', ref('Plot', 'p-1'), { path: 'helpers[2]', value: ref('Member', 'm-2') }), /^\/patches\/0\/path is helpers\[2\]: a relink names the reference itself/],
            ];
            for (const [what, p, message] of cases) {
                const found = rule(minimal({ patches: [p] }), 'GEN-PATCH-SHAPE');
                expect(found.map(d => d.severity), what).toEqual(['error']);
                expect(found[0].message).toMatch(message);
                // a skipped patch says it did not apply
                expect(rule(minimal({ patches: [{ ...p, skipped: 'It never could.' }] }), 'GEN-PATCH-SHAPE'), what).toEqual([]);
            }
            expect(rule(garden(), 'GEN-PATCH-SHAPE')).toEqual([]);
        });
    });

    describe('the instances a step removed', () => {
        it('are not among the individuals, unless a later step created them again', () => {
            const doc = garden();
            doc.individuals.push(member('m-1'));
            expect(rule(doc, 'GEN-REMOVED').map(d => `${d.severity} ${d.message}`)).toEqual([
                'error /individuals/3 Member:m-1 is among the individuals, and step 6 removed it (/log/5/removed/0) with no later step creating it again: a removed instance is held by the step that removed it, not by the individuals',
            ]);
            // not a duplicate: the removed copy is history, checked on its own
            expect(rule(doc, 'GEN-DUPLICATE')).toEqual([]);
        });

        it('are not removed twice without being created in between', () => {
            const twice = carried([], [{ step: 1, at, kind: 'event', removed: [member('m-1')] }, { step: 2, at, kind: 'event', removed: [member('m-1')] }], []);
            expect(rule(twice, 'GEN-REMOVED').map(d => d.message)).toEqual(['/log/1/removed/0 Member:m-1 is removed at step 2, and step 1 removed it already (/log/0/removed/0) with no step creating it in between']);
            const lifecycle = carried(
                [],
                [
                    { step: 1, at, kind: 'event', removed: [member('m-1')] },
                    { step: 2, at, kind: 'event', created: [ref('Member', 'm-1')] },
                    { step: 3, at, kind: 'event', removed: [member('m-1')] },
                ],
                [],
            );
            expect(messages(validateGeneration(lifecycle))).toEqual([]);
        });

        it('come back with their owner when a later step creates it again', () => {
            const plot = (beds: unknown[]) => ({ $entity: 'Plot', $id: 'p-9', beds });
            const bed = { $entity: 'Bed', $id: 'b-9', crop: 'kale' };
            const back = carried(
                [plot([bed])],
                [
                    { step: 1, at, kind: 'event', removed: [plot([bed])] },
                    { step: 2, at, kind: 'event', created: [ref('Plot', 'p-9')] },
                ],
                [],
            );
            expect(messages(validateGeneration(back))).toEqual([]);
            // removed with its owner twice over, the owner created in between: not removed twice
            const again = carried(
                [],
                [
                    { step: 1, at, kind: 'event', removed: [plot([bed])] },
                    { step: 2, at, kind: 'event', created: [ref('Plot', 'p-9')] },
                    { step: 3, at, kind: 'event', removed: [plot([bed])] },
                ],
                [],
            );
            expect(messages(validateGeneration(again))).toEqual([]);
            // without the owner's creation it is removed twice
            const twice = carried([], [{ step: 1, at, kind: 'event', removed: [plot([bed])] }, { step: 2, at, kind: 'event', removed: [{ $entity: 'Plot', $id: 'p-8', beds: [bed] }] }], []);
            expect(rule(twice, 'GEN-REMOVED').map(d => d.message)).toEqual([expect.stringMatching(/^\/log\/1\/removed\/0\/beds\/0 Bed:b-9 is removed at step 2, and step 1 removed it already/)]);
        });

        it('take what they owned with them', () => {
            const removedPlot = { $entity: 'Plot', $id: 'p-9', beds: [{ $entity: 'Bed', $id: 'b-9' }] };
            const doc = carried([{ $entity: 'Plot', $id: 'p-1', beds: [{ $entity: 'Bed', $id: 'b-9' }] }], [{ step: 1, at, kind: 'event', removed: [removedPlot] }], []);
            expect(rule(doc, 'GEN-REMOVED').map(d => d.message)).toEqual([expect.stringMatching(/^\/individuals\/0\/beds\/0 Bed:b-9 is among the individuals, and step 1 removed it \(\/log\/0\/removed\/0\/beds\/0\)/)]);
        });

        it('are checked on their own, and an add that replaces a $partial individual removes and creates it in one step', () => {
            const counted = carried([], [{ step: 1, at, kind: 'event', removed: [{ $entity: 'Plot', $id: 'p-9', $count: { crops: 1 }, crops: ['leek', 'kale'] }] }], []);
            expect(rule(counted, 'GEN-COUNT')[0].message).toMatch(/^\/log\/0\/removed\/0\/\$count\/crops is 1, and crops holds 2/);
            const partial = member('m-5', { $partial: true, $label: 'Fifth member' });
            const replaced = carried(
                [member('m-5', { joinedOn: '2026-03-01' })],
                [edit(1, 0, ref('Member', 'm-5'), { removed: [partial], created: [ref('Member', 'm-5')] })],
                [patch('add', ref('Member', 'm-5'), { value: member('m-5', { joinedOn: '2026-03-01' }) })],
            );
            expect(messages(validateGeneration(replaced))).toEqual([]);
        });
    });
});

describe('date-time, the format of the instants', () => {
    it('accepts RFC 3339 instants with an offset', () => {
        for (const s of ['2026-11-10T09:00:00Z', '2026-11-10t09:00:00z', '2026-11-10 09:00:00Z', '2026-11-10T09:00:00.123456+02:00', '2024-02-29T00:00:00-05:30', '2016-12-31T23:59:60Z', '2017-01-01T00:59:60+01:00']) {
            expect(isDateTime(s), s).toBe(true);
        }
    });

    it('refuses dates, local times and impossible instants', () => {
        for (const s of ['2026-11-10', '2026-11-10T09:00:00', '2026-11-10T09:00Z', '2025-02-29T00:00:00Z', '2026-13-01T00:00:00Z', '2026-04-31T00:00:00Z', '2026-11-10T24:00:00Z', '2026-11-10T09:60:00Z', '2026-11-10T12:59:60Z', '2026-11-10T09:00:00+24:00', 'yesterday']) {
            expect(isDateTime(s), s).toBe(false);
        }
    });
});

describe('recognising a generation', () => {
    it('by its file name, in JSON or YAML', () => {
        expect(detectGeneration({ text: exampleText, fileName: 'orders-first-week.generation.json' })?.from).toBe('json');
        expect(detectGeneration({ text: yamlStringify(example()), fileName: 'orders-first-week.generation.yaml' })?.from).toBe('yaml');
        // a broken file named as a generation is still one, with the decoding error
        expect(detectGeneration({ text: '{', fileName: 'broken.generation.json' })?.error).toMatch(/invalid json/);
    });

    it('by its $schema or its members when the name says nothing', () => {
        expect(detectGeneration({ text: exampleText, fileName: 'story.json' })).toBeDefined();
        const { $schema: _, ...bare } = example();
        expect(detectGeneration({ text: JSON.stringify(bare), fileName: 'story.json' })).toBeDefined();
        expect(detectGeneration({ text: exampleText })).toBeDefined();
    });

    it('never in a model file', async () => {
        const domainText = readFileSync(resolve(root, '../../../examples/ecommerce/v2/orders.domain'), 'utf8');
        const model = await read({ text: domainText, fileName: 'orders.domain' });
        const json = JSON.stringify(model.model);
        expect(detectGeneration({ text: json, fileName: 'orders.domain.json' })).toBeUndefined();
        expect(detectGeneration({ text: json, fileName: 'orders.json' })).toBeUndefined();
        expect(detectGeneration({ text: domainText, fileName: 'orders.domain' })).toBeUndefined();
        // a generation named as a model is the model's business, not a generation
        expect(detectGeneration({ text: exampleText, fileName: 'orders.domain.json' })).toBeUndefined();
    });

    it('and the model reader says what it is instead of failing to tell the language', async () => {
        const r = await read({ text: exampleText, fileName: 'story.json' });
        expect(r.ok).toBe(false);
        expect(r.diagnostics[0].message).toMatch(/a generation document .*not a model/);
    });
});
