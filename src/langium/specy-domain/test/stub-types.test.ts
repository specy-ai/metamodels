/**
 * `specy stub-types`: the types a stub of a domain model is written against, by
 * delegating to synthy's `stub-types`, as `specy report` delegates to `report`;
 * and `specy run --stubs`, the folder of the written stubs handed to synthy.
 *
 * Against a fake synthy (test/fixtures/fake-synthy.mjs), then against the real
 * synthesis (../synthesis/dist/cli.js) when it is there and knows `stub-types`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runStubTypes, type StubTypesOptions } from '../src/cli/stub-types.js';

const root = resolve(import.meta.dirname, '..');
const ordersDomain = resolve(root, '../../../examples/ecommerce/v2/orders.domain');
const fakeSynthy = resolve(root, 'test/fixtures/fake-synthy.mjs');
const TIMEOUT = 120_000;

let work: string;
beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'specy-stub-types-test-'));
    mkdirSync(join(work, 'model'));
    writeFileSync(join(work, 'model/orders.domain'), readFileSync(ordersDomain, 'utf8'));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

let n = 0;
async function stubTypes(opts: Partial<StubTypesOptions> & { model: string }, env: NodeJS.ProcessEnv = {}, synthy = fakeSynthy) {
    const log = join(work, `calls-${++n}.jsonl`);
    const err: Buffer[] = [];
    const base: NodeJS.ProcessEnv = { ...process.env };
    delete base.SYNTHY_CLI;
    const code = await runStubTypes({ synthy, ...opts }, { stdout: () => {}, stderr: c => err.push(Buffer.from(c)), cwd: work, env: { ...base, FAKE_SYNTHY_LOG: log, ...env } });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    return { code, stderr: Buffer.concat(err).toString('utf8'), calls };
}

describe('specy stub-types, against a fake synthy', () => {
    it('writes <stem>.stub-types.ts next to the model, named after it', async () => {
        const r = await stubTypes({ model: 'model/orders.domain' });
        expect(r.code, r.stderr).toBe(0);
        const types = readFileSync(join(work, 'model/orders.stub-types.ts'), 'utf8');
        expect(types).toMatch(/generated from orders\.domain/);
        const [call] = r.calls;
        expect(call.argv[0]).toBe('stub-types');
        expect(call.domainName).toBe('orders.domain.json');
        expect(call.argv[call.argv.indexOf('--model-file') + 1]).toBe('orders.domain');
        expect(r.stderr).toMatch(/stub-types: model\/orders\.stub-types\.ts/);
    }, TIMEOUT);

    it('writes --out instead, and refuses what declares no stub context', async () => {
        expect((await stubTypes({ model: 'model/orders.domain', out: 'types/orders.ts' })).code).toBe(0);
        expect(existsSync(join(work, 'types/orders.ts'))).toBe(true);
        const bad = await stubTypes({ model: 'model/orders.domain', out: 'bad.ts' }, { FAKE_SYNTHY_INVALID: '1' });
        expect(bad.code).toBe(3);
        expect(bad.stderr).toMatch(/declares no StubContext/);
        expect(existsSync(join(work, 'bad.ts'))).toBe(false);
        expect((await stubTypes({ model: 'model/orders.domain', out: 'model/orders.domain' })).stderr).toMatch(/would overwrite the model/);
    }, TIMEOUT);
});

const realSynthy = resolve(root, '../../../../synthesis/dist/cli.js');
const realKnowsStubTypes = (() => {
    if (!existsSync(realSynthy)) return false;
    const bare = spawnSync(process.execPath, [realSynthy, 'stub-types'], { encoding: 'utf8' });
    return /\bstub-types needs\b/.test(`${bare.stdout}\n${bare.stderr}`);
})();

describe.skipIf(!realKnowsStubTypes)('specy stub-types, against the real synthesis (../synthesis/dist/cli.js)', () => {
    it('writes the orders example\'s types, the notification service\'s stub type among them', async () => {
        const out = 'real/orders.stub-types.ts';
        const r = await stubTypes({ model: 'model/orders.domain', out }, {}, realSynthy);
        expect(r.code, r.stderr).toBe(0);
        const types = readFileSync(join(work, out), 'utf8');
        expect(types).toMatch(/generated from orders\.domain; do not edit/);
        expect(types).toMatch(/export type NotificationService_notifyCustomer = \(args: NotificationService_notifyCustomer_Args, ctx: StubContext\) => void;/);
    }, TIMEOUT);
});
