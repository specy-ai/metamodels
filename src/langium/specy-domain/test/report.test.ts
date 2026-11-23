/**
 * `specy report`: the executability report of a domain model, by delegating to
 * synthy's `report`, as `specy run` delegates to `run`.
 *
 * Against a fake synthy (test/fixtures/fake-synthy.mjs): synthy is given the
 * canonical model JSON, the organization's files merged, and the flags; the
 * report is synthy's stdout, passed through; its exit code comes through; a
 * `--json` output that is no report is refused. Against the real synthesis
 * (../synthesis/dist/cli.js), when it is there and knows `report`: the orders
 * example's report, and the same report from any file of ride-now.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runReport, type ReportOptions } from '../src/cli/report.js';

const root = resolve(import.meta.dirname, '..');
const examples = resolve(root, '../../../examples');
const ordersDomain = resolve(examples, 'ecommerce/v2/orders.domain');
const rideNow = resolve(examples, 'ride-now');
const fakeSynthy = resolve(root, 'test/fixtures/fake-synthy.mjs');
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const TIMEOUT = 120_000;

let work: string;
beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'specy-report-test-'));
    mkdirSync(join(work, 'stubs/orders.stubs'), { recursive: true });
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

let n = 0;
async function report(opts: Partial<ReportOptions> & { model: string }, env: NodeJS.ProcessEnv = {}, synthy = fakeSynthy) {
    const log = join(work, `calls-${++n}.jsonl`);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const base: NodeJS.ProcessEnv = { ...process.env };
    delete base.SYNTHY_CLI;
    const code = await runReport({ synthy, ...opts }, { stdout: c => out.push(Buffer.from(c)), stderr: c => err.push(Buffer.from(c)), cwd: work, env: { ...base, FAKE_SYNTHY_LOG: log, ...env } });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    return { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), calls };
}

describe('specy report, against a fake synthy', () => {
    it('passes the report through, and the flags on', async () => {
        const r = await report({ model: ordersDomain, stubs: 'stubs', all: true });
        expect(r.code, r.stderr).toBe(0);
        const [call] = r.calls;
        expect(call.argv[0]).toBe('report');
        expect(call.domainName).toBe('orders.domain.json');
        expect(call.argv).toContain('--all');
        expect(call.argv[call.argv.indexOf('--stubs') + 1]).toBe(join(work, 'stubs'));
        expect(call.argv).not.toContain('--json');
        expect(r.stderr).toMatch(/stubs from .*stubs, all/);
    }, TIMEOUT);

    it('hands synthy --stubs as given, and without it the model\'s folder when it holds the model\'s stubs folder', async () => {
        const argOf = (r: { calls: { argv: string[] }[] }) => r.calls[0].argv.includes('--stubs') ? r.calls[0].argv[r.calls[0].argv.indexOf('--stubs') + 1] : undefined;
        // the stubs folder itself, or a folder without one: synthy takes both, and says when it finds none
        const inner = await report({ model: ordersDomain, stubs: 'stubs/orders.stubs' });
        expect(inner.code, inner.stderr).toBe(0);
        expect(argOf(inner)).toBe(join(work, 'stubs/orders.stubs'));
        mkdirSync(join(work, 'empty'), { recursive: true });
        expect(argOf(await report({ model: ordersDomain, stubs: 'empty' }))).toBe(join(work, 'empty'));
        // without --stubs: the model's folder, which synthy does not see (it is given a copy elsewhere), when it holds orders.stubs/
        expect(argOf(await report({ model: ordersDomain }))).toBeUndefined();
        mkdirSync(join(work, 'model/orders.stubs'), { recursive: true });
        writeFileSync(join(work, 'model/orders.domain'), readFileSync(ordersDomain, 'utf8'));
        expect(argOf(await report({ model: join(work, 'model/orders.domain') }))).toBe(join(work, 'model'));
    }, TIMEOUT);

    it('hands synthy the organization\'s files as one model, the same whichever is named', async () => {
        const a = await report({ model: resolve(rideNow, 'payment.domain'), json: true });
        const b = await report({ model: resolve(rideNow, 'shared.domain'), json: true });
        expect(a.code, a.stderr).toBe(0);
        expect(b.calls[0].domainSha256).toBe(a.calls[0].domainSha256);
        expect(JSON.parse(a.stdout).elements.map((e: { element: string }) => e.element)).toEqual([
            'context DriverManagement', 'context GeolocationRouting', 'context Payment', 'context RideManagement', 'context RiderManagement', 'context Shared',
        ]);
    }, TIMEOUT);

    it('refuses what is no domain model, a stubs folder that is not there, and a --json output that is no report', async () => {
        expect((await report({ model: resolve(root, 'test/fixtures/orders.generation.json') })).stderr).toMatch(/is a generation, not a domain model/);
        expect((await report({ model: ordersDomain, stubs: 'nowhere' })).stderr).toMatch(/--stubs nowhere: no such folder/);
        const bad = await report({ model: ordersDomain, json: true }, { FAKE_SYNTHY_INVALID: '1' });
        expect(bad.code).toBe(3);
        expect(bad.stderr).toMatch(/--json output is not a report/);
        const failed = await report({ model: ordersDomain }, { FAKE_SYNTHY_EXIT: '2' });
        expect(failed.code).toBe(2);
        expect(failed.stderr).toMatch(/synthesis report exited with 2 \(usage or input\)/);
    }, TIMEOUT);
});

const realSynthy = resolve(root, '../../../../synthesis/dist/cli.js');
const realKnowsReport = (() => {
    if (!existsSync(realSynthy)) return false;
    const bare = spawnSync(process.execPath, [realSynthy, 'report'], { encoding: 'utf8' });
    return /\breport needs\b/.test(`${bare.stdout}\n${bare.stderr}`);
})();

describe.skipIf(!realKnowsReport)('specy report, against the real synthesis (../synthesis/dist/cli.js)', () => {
    it('reports the orders example, and ride-now the same from any of its files', async () => {
        const orders = await report({ model: ordersDomain, json: true }, {}, realSynthy);
        expect(orders.code, orders.stderr).toBe(0);
        const doc = JSON.parse(orders.stdout);
        expect(doc).toMatchObject({ command: 'report', ok: true });
        expect(doc.counts['not executable']).toBe(0);
        const capture = doc.elements.find((e: { element: string }) => /Capture a payment/.test(e.element));
        expect(capture).toMatchObject({ class: 'executable' });
        const text = await report({ model: ordersDomain }, {}, realSynthy);
        expect(text.code).toBe(0);
        expect(text.stdout).toMatch(/OPS-S01/);
        const a = await report({ model: resolve(rideNow, 'payment.domain'), json: true }, {}, realSynthy);
        const b = await report({ model: resolve(rideNow, 'shared.domain'), json: true }, {}, realSynthy);
        expect(a.code, a.stderr).toBe(0);
        expect(sha256(b.stdout)).toBe(sha256(a.stdout));
    }, 600_000);

    it('reads the written stubs beside the model, or in the folder --stubs names, the stubs folder itself included', async () => {
        const dir = join(work, 'real-stubs');
        mkdirSync(join(dir, 'orders.stubs'), { recursive: true });
        writeFileSync(join(dir, 'orders.domain'), readFileSync(ordersDomain, 'utf8'));
        writeFileSync(join(dir, 'orders.stubs/NotificationService.notifyCustomer.ts'), '// written by an agent (specy:domain-stubs)\nconst notifyCustomer = () => {};\nexport default notifyCustomer;\n');
        const written = (stdout: string) => JSON.parse(stdout).elements.filter((e: { codes?: string[] }) => e.codes?.includes('OPS-S05')).length;
        for (const stubs of [undefined, dir, join(dir, 'orders.stubs')]) {
            const r = await report({ model: join(dir, 'orders.domain'), json: true, ...(stubs ? { stubs } : {}) }, {}, realSynthy);
            expect(r.code, r.stderr).toBe(0);
            expect(written(r.stdout), String(stubs)).toBe(6);
        }
        // a folder without orders.stubs/: synthy says so, and nothing is read
        const none = await report({ model: join(dir, 'orders.domain'), json: true, stubs: work }, {}, realSynthy);
        expect(none.code).toBe(0);
        expect(written(none.stdout)).toBe(0);
        expect(none.stderr).toMatch(/no orders\.stubs\/ in /);
    }, 600_000);
});
