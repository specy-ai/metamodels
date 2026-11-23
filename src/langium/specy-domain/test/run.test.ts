/**
 * `specy run`: the model's operations run on a generation by delegating to
 * synthy's interpreter, the steps appended to its log.
 *
 * Against a fake synthy (test/fixtures/fake-synthy.mjs, its `run` command
 * appends steps): synthy is given the canonical model JSON, whatever the
 * encoding, and the generation; the model is the one the generation names
 * unless --model says otherwise; one of --command, --steps and --until-idle is
 * asked; a generation that does not validate, or holds no individuals, is not
 * run; synthy's exit code comes through and nothing is written then; what synthy
 * writes is validated and must keep the steps the generation had before it
 * replaces the file, goes to --out or to stdout.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as yamlParse, stringify as yamlStringify } from 'yaml';
import { codecFor, read, validateGeneration, write } from '../src/formats/index.js';
import { canonicalJson } from '../src/formats/kit/text.js';
import { runRun, type RunOptions } from '../src/cli/run.js';
import { runInstances } from '../src/cli/instances.js';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const ordersDomain = resolve(root, '../../../examples/ecommerce/v2/orders.domain');
const fakeSynthy = resolve(root, 'test/fixtures/fake-synthy.mjs');
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const TIMEOUT = 120_000;

let work: string;
let canonical: string;

/** A small generation in the carried form, on orders.domain one folder up. */
const generation = (more: Record<string, unknown> = {}) => ({
    $schema: 'https://specy.ai/schemas/generation/1.json',
    name: 'week',
    kind: 'story',
    synthetic: true,
    createdAt: '2026-03-01T08:00:00Z',
    model: { file: '../models/orders.domain', digest: 'f'.repeat(64) },
    recipe: { tool: 'specy-synthy', version: '0.13.0' },
    individuals: [{ $entity: 'Order', $id: 'o-1', status: 'draft' }],
    log: [{ step: 1, at: '2026-03-02T09:00:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Order', id: 'o-1' }, operation: 'Place a new order', command: { name: 'PlaceOrder' }, created: [{ $ref: 'Order', id: 'o-1' }] }],
    ...more,
});

let n = 0;
/** A generation file of its own for each test, in work/generations. */
function place(doc: Record<string, unknown> = generation(), ext = 'json'): string {
    const file = join(work, 'generations', `week-${++n}.generation.${ext}`);
    writeFileSync(file, ext === 'json' ? JSON.stringify(doc, null, 2) + '\n' : yamlStringify(doc));
    return file;
}

beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'specy-run-test-'));
    mkdirSync(join(work, 'models'));
    mkdirSync(join(work, 'generations'));
    const text = readFileSync(ordersDomain, 'utf8');
    const parsed = await read({ text, fileName: ordersDomain });
    expect(parsed.ok).toBe(true);
    canonical = canonicalJson(parsed.model);
    writeFileSync(join(work, 'models/orders.domain'), text);
    writeFileSync(join(work, 'models/orders.domain.md'), write(codecFor('domain'), parsed.model, 'markdown', true));
}, TIMEOUT);

afterAll(() => rmSync(work, { recursive: true, force: true }));

interface Ran {
    code: number;
    stdout: string;
    stderr: string;
    calls: { argv: string[]; domainName: string; domainSha256: string }[];
}

async function run(opts: Partial<RunOptions> & { generation: string }, env: NodeJS.ProcessEnv = {}): Promise<Ran> {
    const log = join(work, `calls-${++n}.jsonl`);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const base: NodeJS.ProcessEnv = { ...process.env };
    delete base.SYNTHY_CLI;
    const code = await runRun({ synthy: fakeSynthy, ...opts }, { stdout: c => out.push(Buffer.from(c)), stderr: c => err.push(Buffer.from(c)), cwd: work, env: { ...base, FAKE_SYNTHY_LOG: log, ...env } });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    return { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), calls };
}

const flag = (argv: string[], name: string) => {
    const i = argv.indexOf(name);
    return i < 0 ? undefined : argv[i + 1];
};

describe('specy run, against a fake synthy', () => {
    it('runs a command on the generation, with the model it names, and appends the step to the file', async () => {
        const file = place();
        const command = JSON.stringify({ command: 'ConfirmOrder', arguments: { orderId: 'o-1' } });
        const r = await run({ generation: file, command, at: '2026-03-02T10:00:00Z' });
        expect(r.code, r.stderr).toBe(0);
        expect(r.stdout).toBe('');
        expect(r.stderr).toMatch(/run: generations\/week-\d+\.generation\.json \(1 step\(s\) appended, 2 in all\)/);
        const doc = JSON.parse(readFileSync(file, 'utf8'));
        expect(validateGeneration(doc)).toEqual([]);
        expect(doc.log[1]).toEqual({ step: 2, at: '2026-03-02T10:00:00Z', kind: 'command', outcome: 'accepted', command: { name: 'ConfirmOrder', arguments: { orderId: 'o-1' } } });
        // synthy is given the canonical model, the generation, what was asked, and the user's model file
        const [call] = r.calls;
        expect(call.argv.slice(0, 3)).toEqual(['run', expect.stringMatching(/orders\.domain\.json$/), file]);
        expect(call.domainSha256).toBe(sha256(canonical));
        expect(flag(call.argv, '--command')).toBe(command);
        expect(flag(call.argv, '--at')).toBe('2026-03-02T10:00:00Z');
        expect(flag(call.argv, '--model-file')).toBe('../models/orders.domain');
        expect(flag(call.argv, '--model-sha256')).toBe(sha256(readFileSync(join(work, 'models/orders.domain'))));
        // no written stubs, beside the generation or the model: synthy is told of none
        expect(call.argv).not.toContain('--stubs');
        expect(call.argv).not.toContain('--steps');
    }, TIMEOUT);

    it('hands synthy --stubs as given, and without it the folder synthy would look in among the user\'s files', async () => {
        mkdirSync(join(work, 'stubs/orders.stubs'), { recursive: true });
        // as given: the folder that holds orders.stubs/, or that folder itself (synthy takes both, and says when it finds none)
        for (const given of ['stubs', 'stubs/orders.stubs']) {
            const r = await run({ generation: place(), steps: '1', stubs: given });
            expect(r.code, r.stderr).toBe(0);
            expect(flag(r.calls[0].argv, '--stubs')).toBe(join(work, given));
        }
        expect((await run({ generation: place(), steps: '1', stubs: 'nowhere' })).stderr).toMatch(/--stubs nowhere: no such folder/);
        // without it: beside the generation (where the files it lists are), else beside the model, else nothing
        const beside = (folder: string, doc: Record<string, unknown> = generation()) => {
            mkdirSync(join(work, folder), { recursive: true });
            const file = join(work, folder, 'week.generation.json');
            writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
            return file;
        };
        const handed = async (file: string) => flag((await run({ generation: file, steps: '1' })).calls[0].argv, '--stubs');
        mkdirSync(join(work, 'with-stubs/orders.stubs'), { recursive: true });
        expect(await handed(beside('with-stubs'))).toBe(join(work, 'with-stubs'));
        const listing = generation({ stubs: [{ operation: 'NotificationService.notifyCustomer', author: 'agent', file: 'mine/notify.ts', sha256: 'a'.repeat(64) }] });
        expect(await handed(beside('listing', listing))).toBe(join(work, 'listing'));
        expect(await handed(beside('plain'))).toBeUndefined();
        mkdirSync(join(work, 'models/orders.stubs'));
        try {
            expect(await handed(beside('plain'))).toBe(join(work, 'models'));
            expect(await handed(beside('with-stubs'))).toBe(join(work, 'with-stubs'));
        } finally {
            rmSync(join(work, 'models/orders.stubs'), { recursive: true });
        }
    }, TIMEOUT);

    it('keeps the stub files a generation lists relative to its folder, through synthy\'s copies and an --out elsewhere', async () => {
        const listing = generation({ stubs: [{ operation: 'NotificationService.notifyCustomer', author: 'agent', file: 'mine/notify.ts', sha256: 'a'.repeat(64) }] });
        // a YAML generation is handed over as a JSON copy in another folder, and comes back in its own frame
        const yaml = place(listing, 'yaml');
        const r = await run({ generation: yaml, steps: '1' });
        expect(r.code, r.stderr).toBe(0);
        expect(yamlParse(readFileSync(yaml, 'utf8')).stubs[0].file).toBe('mine/notify.ts');
        // written elsewhere, the path is the written file's
        const other = join(work, 'other/week.generation.json');
        const moved = await run({ generation: place(listing), steps: '1', out: other });
        expect(moved.code, moved.stderr).toBe(0);
        expect(JSON.parse(readFileSync(other, 'utf8')).stubs[0].file).toBe('../generations/mine/notify.ts');
    }, TIMEOUT);

    it('reads --command from a file, and name as command', async () => {
        const commandFile = join(work, 'confirm.json');
        writeFileSync(commandFile, JSON.stringify({ name: 'ConfirmOrder', arguments: { orderId: 'o-1' }, from: { $ref: 'Order', id: 'o-1' } }));
        const r = await run({ generation: place(), command: '@confirm.json' });
        expect(r.code, r.stderr).toBe(0);
        expect(JSON.parse(flag(r.calls[0].argv, '--command')!)).toEqual({ command: 'ConfirmOrder', arguments: { orderId: 'o-1' }, from: { $ref: 'Order', id: 'o-1' } });
    }, TIMEOUT);

    it('takes --model in any encoding: synthy gets the same model JSON', async () => {
        const r = await run({ generation: place(), model: join(work, 'models/orders.domain.md'), steps: '3' });
        expect(r.code, r.stderr).toBe(0);
        expect(r.calls[0].domainSha256).toBe(sha256(canonical));
        expect(flag(r.calls[0].argv, '--steps')).toBe('3');
        expect(flag(r.calls[0].argv, '--model-file')).toBe('../models/orders.domain.md');
        expect(r.stderr).toMatch(/3 step\(s\) appended, 4 in all/);
        const idle = await run({ generation: place(), untilIdle: true });
        expect(idle.code, idle.stderr).toBe(0);
        expect(idle.calls[0].argv).toContain('--until-idle');
    }, TIMEOUT);

    it('writes --out instead, leaving the generation as it was, or stdout with -', async () => {
        const file = place();
        const before = readFileSync(file, 'utf8');
        const out = join(work, 'generations/after.generation.json');
        const r = await run({ generation: file, steps: '1', out });
        expect(r.code, r.stderr).toBe(0);
        expect(readFileSync(file, 'utf8')).toBe(before);
        expect(JSON.parse(readFileSync(out, 'utf8')).log).toHaveLength(2);
        const piped = await run({ generation: file, steps: '2', out: '-' });
        expect(piped.code, piped.stderr).toBe(0);
        expect(JSON.parse(piped.stdout).log).toHaveLength(3);
        expect(readFileSync(file, 'utf8')).toBe(before);
    }, TIMEOUT);

    it('keeps a YAML generation in YAML', async () => {
        const file = place(generation(), 'yaml');
        const r = await run({ generation: file, steps: '1' });
        expect(r.code, r.stderr).toBe(0);
        const doc = yamlParse(readFileSync(file, 'utf8'));
        expect(doc.log).toHaveLength(2);
        expect(validateGeneration(doc)).toEqual([]);
    }, TIMEOUT);

    it('asks for one of --command, --steps and --until-idle, and checks them', async () => {
        const file = place();
        for (const opts of [{}, { steps: '2', untilIdle: true }, { command: '{"command":"ConfirmOrder"}', steps: '1' }]) {
            const r = await run({ generation: file, ...opts });
            expect(r.code).toBe(2);
            expect(r.stderr).toMatch(/one of --command <json>, --steps <n>, --until-idle/);
            expect(r.calls).toEqual([]);
        }
        expect((await run({ generation: file, steps: '0' })).stderr).toMatch(/--steps "0" is not a whole number of steps, 1 or more/);
        expect((await run({ generation: file, command: 'ConfirmOrder' })).stderr).toMatch(/--command is not JSON/);
        expect((await run({ generation: file, command: '{"arguments":{}}' })).stderr).toMatch(/--command names the command/);
        expect((await run({ generation: file, command: '{"command":"ConfirmOrder","arguments":[1]}' })).stderr).toMatch(/arguments are an object/);
        expect((await run({ generation: file, command: '{"command":"ConfirmOrder","from":"o-1"}' })).stderr).toMatch(/from is the instance it is invoked from/);
        expect((await run({ generation: file, command: '@nowhere.json' })).stderr).toMatch(/--command @nowhere.json: file not found/);
        expect((await run({ generation: file, steps: '1', at: '2026-03-02 10:00' })).stderr).toMatch(/--at "2026-03-02 10:00" is not an ISO 8601 instant/);
    }, TIMEOUT);

    it('runs only on a generation that validates, holds its individuals and finds its model', async () => {
        const invalid = await run({ generation: place(generation({ log: [{ step: 2, at: '2026-03-02T09:00:00Z', kind: 'command' }] })), steps: '1' });
        expect(invalid.code).toBe(2);
        expect(invalid.stderr).toMatch(/\/log\/0\/step is 2, expected 1[\s\S]*does not validate; nothing run/);
        const recipe = generation();
        delete (recipe as Record<string, unknown>).individuals;
        delete (recipe as Record<string, unknown>).log;
        expect((await run({ generation: place(recipe), steps: '1' })).stderr).toMatch(/is in the recipe form \(no individuals\)/);
        const lost = await run({ generation: place(generation({ model: { file: '../models/gone.domain', digest: 'f'.repeat(64) } })), steps: '1' });
        expect(lost.code).toBe(2);
        expect(lost.stderr).toMatch(/model file not found: .*gone\.domain \(model\.file of .*; or give --model\)/);
        const nameless = await run({ generation: place(generation({ model: { digest: 'f'.repeat(64) } })), steps: '1' });
        expect(nameless.stderr).toMatch(/names no model file \(model\.file\): say which with --model <file>/);
        expect((await run({ generation: join(work, 'models/orders.domain'), steps: '1' })).stderr).toMatch(/is not a generation/);
    }, TIMEOUT);

    it('passes synthy\'s exit code and report through, and writes nothing then', async () => {
        const file = place();
        const before = readFileSync(file, 'utf8');
        const r = await run({ generation: file, steps: '1' }, { FAKE_SYNTHY_EXIT: '1' });
        expect(r.code).toBe(1);
        expect(r.stderr).toMatch(/the generation is stale/);
        expect(r.stderr).toMatch(/synthesis run exited with 1 \(the run could not be made: a stale generation, or a command no operation handles, or several do\); nothing written/);
        expect(readFileSync(file, 'utf8')).toBe(before);
    }, TIMEOUT);

    it('refuses what synthy wrote when it does not validate, or rewrites a step the generation had', async () => {
        const file = place();
        const before = readFileSync(file, 'utf8');
        const invalid = await run({ generation: file, steps: '1' }, { FAKE_SYNTHY_INVALID: '1' });
        expect(invalid.code).toBe(3);
        expect(invalid.stderr).toMatch(/does not validate; nothing written. synthy's document is kept at /);
        const rewritten = await run({ generation: file, steps: '1' }, { FAKE_SYNTHY_REWRITE: '1' });
        expect(rewritten.code).toBe(3);
        expect(rewritten.stderr).toMatch(/synthy's log changes step 1: a run only appends steps; nothing written/);
        const silent = await run({ generation: file, steps: '1' }, { FAKE_SYNTHY_SILENT: '1' });
        expect(silent.code).toBe(3);
        expect(silent.stderr).toMatch(/wrote no generation/);
        expect(readFileSync(file, 'utf8')).toBe(before);
    }, TIMEOUT);

    it('hands synthy the files of the model\'s organization as one model', async () => {
        const rideNow = resolve(root, '../../../examples/ride-now');
        const file = place(generation({ model: { file: `${rideNow}/payment.domain`, digest: 'f'.repeat(64) } }));
        const r = await run({ generation: file, untilIdle: true });
        expect(r.code, r.stderr).toBe(0);
        expect(r.stderr).toMatch(/the model is .*payment\.domain with the other files of its organization/);
        const shared = await run({ generation: file, untilIdle: true, model: `${rideNow}/shared.domain` });
        expect(shared.calls[0].domainSha256).toBe(r.calls[0].domainSha256);
    }, TIMEOUT);

    it('says where it looked when synthy cannot be found', async () => {
        const r = await runRun({ generation: place(), steps: '1' }, { stdout: () => {}, stderr: () => {}, cwd: work, env: { PATH: '' }, repoRoot: join(work, 'nowhere') });
        expect(r).toBe(2);
    }, TIMEOUT);
});

// ---------------------------------------------------------------------------
// The real synthesis, when a sibling checkout is built and knows `run`
// ---------------------------------------------------------------------------

const realSynthy = resolve(root, '../../../../synthesis/dist/cli.js');
const realKnowsRun = (() => {
    if (!existsSync(realSynthy)) return false;
    // listed in its help, or asking for its arguments when given none
    const help = spawnSync(process.execPath, [realSynthy, '--help'], { encoding: 'utf8' });
    const bare = spawnSync(process.execPath, [realSynthy, 'run'], { encoding: 'utf8' });
    return /^\s*synthesis run\b/m.test(`${help.stdout}\n${help.stderr}`) || /\brun needs\b/.test(`${bare.stdout}\n${bare.stderr}`);
})();

describe.skipIf(!realKnowsRun)('specy run, against the real synthesis (../synthesis/dist/cli.js)', () => {
    // a written stub that fails the step, so that what answered is plainly the written one, not the default
    const stubSource = '// written by an agent (specy:domain-stubs)\nconst notifyCustomer = (args: { customerId: string }, ctx: { fail(reason: string): never }) => {\n    ctx.fail(`the channel is down for ${args.customerId}`);\n};\nexport default notifyCustomer;\n';
    async function withStub(dir: string, stubsDir: string, generationDir = dir) {
        mkdirSync(join(stubsDir, 'orders.stubs'), { recursive: true });
        mkdirSync(generationDir, { recursive: true });
        writeFileSync(join(dir, 'orders.domain'), readFileSync(ordersDomain, 'utf8'));
        writeFileSync(join(stubsDir, 'orders.stubs/NotificationService.notifyCustomer.ts'), stubSource);
        const file = join(generationDir, 'orders.generation.json');
        const made = await runInstances({ model: join(dir, 'orders.domain'), out: file, seed: '7', count: '3', months: '1', synthy: realSynthy }, { stdout: () => {}, stderr: () => {}, cwd: dir, env: process.env });
        expect(made).toBe(0);
        const payment = JSON.parse(readFileSync(file, 'utf8')).individuals.find((i: Record<string, unknown>) => i.$entity === 'Payment');
        return { file, command: JSON.stringify({ command: 'NotifyPaymentRefund', arguments: { paymentId: payment.$id } }) };
    }
    const answeredByTheWrittenStub = (doc: { log: Record<string, unknown>[]; stubs?: Record<string, unknown>[] }) => {
        expect(validateGeneration(doc).filter(d => d.severity === 'error')).toEqual([]);
        expect(doc.log.at(-1)).toMatchObject({ operation: 'Notify customer of refund', outcome: 'rejected', rejection: { kind: 'service-failure', reason: expect.stringMatching(/the channel is down/) }, calls: [{ target: 'NotificationService.notifyCustomer', stub: 'NotificationService.notifyCustomer', stubSha256: sha256(stubSource) }] });
        // the written stub acted: it is listed, with its file, its digest and its author, whatever else the history's steps used
        expect(doc.stubs).toContainEqual({ operation: 'NotificationService.notifyCustomer', file: expect.stringMatching(/(^|\/)orders\.stubs\/NotificationService\.notifyCustomer\.ts$/), sha256: sha256(stubSource), author: 'agent' });
    };

    it('a written stub beside the generation answers its calls, recorded with its file, its sha256 and the author its first line declares', async () => {
        const dir = join(work, 'real-stub');
        const { file, command } = await withStub(dir, dir);
        const r = await run({ generation: file, command, synthy: realSynthy });
        expect(r.code, r.stderr).toBe(0);
        answeredByTheWrittenStub(JSON.parse(readFileSync(file, 'utf8')));
    }, 600_000);

    it('a written stub in the folder --stubs names answers its calls the same, as does one beside the model', async () => {
        const dir = join(work, 'real-stub-elsewhere');
        const { file, command } = await withStub(dir, join(dir, 'elsewhere'));
        const r = await run({ generation: file, command, stubs: join(dir, 'elsewhere'), synthy: realSynthy });
        expect(r.code, r.stderr).toBe(0);
        answeredByTheWrittenStub(JSON.parse(readFileSync(file, 'utf8')));
        // the stubs folder itself, named
        const again = await withStub(join(work, 'real-stub-itself'), join(work, 'real-stub-itself/elsewhere'));
        const itself = await run({ generation: again.file, command: again.command, stubs: join(work, 'real-stub-itself/elsewhere/orders.stubs'), synthy: realSynthy });
        expect(itself.code, itself.stderr).toBe(0);
        answeredByTheWrittenStub(JSON.parse(readFileSync(again.file, 'utf8')));
        // beside the model, the generation in another folder, no --stubs
        const model = join(work, 'real-stub-model');
        const apart = await withStub(model, model, join(model, 'generations'));
        const byModel = await run({ generation: apart.file, command: apart.command, synthy: realSynthy });
        expect(byModel.code, byModel.stderr).toBe(0);
        answeredByTheWrittenStub(JSON.parse(readFileSync(apart.file, 'utf8')));
    }, 600_000);

    // a stub read through --stubs DIR is recorded relative to the generation's folder (the contract's frame:
    // GENERATION-METAMODEL.md, Stub), so that the next run without --stubs reads the same stub (R11.7)
    it('a stub read through --stubs is recorded with a file the next run finds from the generation\'s folder', async () => {
        const dir = join(work, 'real-stub-recorded');
        const { file, command } = await withStub(dir, join(dir, 'elsewhere'), join(dir, 'generations'));
        expect((await run({ generation: file, command, stubs: join(dir, 'elsewhere'), synthy: realSynthy })).code).toBe(0);
        const first = JSON.parse(readFileSync(file, 'utf8'));
        answeredByTheWrittenStub(first);
        // the written version's entry: the default that answered the generator's history is listed too, without a file
        const writtenOf = (doc: { stubs: { author: string; file?: string }[] }) => doc.stubs.find(s => s.author !== 'default')!;
        expect(resolve(dir, 'generations', writtenOf(first).file!)).toBe(join(dir, 'elsewhere/orders.stubs/NotificationService.notifyCustomer.ts'));
        // the next run, without --stubs, reads the stub the generation lists
        const next = await run({ generation: file, command, synthy: realSynthy });
        expect(next.code, next.stderr).toBe(0);
        expect(next.stderr).not.toMatch(/the default stub answers/);
        answeredByTheWrittenStub(JSON.parse(readFileSync(file, 'utf8')));
        // written elsewhere, and in YAML: the path is that of the file written, and the stub is found from it
        const other = join(dir, 'other/deeper/orders.generation.yaml');
        const moved = await run({ generation: file, command, out: other, synthy: realSynthy });
        expect(moved.code, moved.stderr).toBe(0);
        const yaml = yamlParse(readFileSync(other, 'utf8'));
        expect(resolve(dir, 'other/deeper', writtenOf(yaml).file!)).toBe(join(dir, 'elsewhere/orders.stubs/NotificationService.notifyCustomer.ts'));
        const fromYaml = await run({ generation: other, command, synthy: realSynthy });
        expect(fromYaml.code, fromYaml.stderr).toBe(0);
        expect(fromYaml.stderr).not.toMatch(/the default stub answers/);
        answeredByTheWrittenStub(yamlParse(readFileSync(other, 'utf8')));
    }, 600_000);

    it('appends a refused command as a step, refuses a command nothing handles, and keeps the clock from going back', async () => {
        const dir = join(work, 'real');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'orders.domain'), readFileSync(ordersDomain, 'utf8'));
        const file = join(dir, 'orders.generation.json');
        const made = await runInstances({ model: join(dir, 'orders.domain'), out: file, seed: '7', count: '3', months: '1', synthy: realSynthy }, { stdout: () => {}, stderr: () => {}, cwd: dir, env: process.env });
        expect(made).toBe(0);
        const before = JSON.parse(readFileSync(file, 'utf8'));
        const payment = before.individuals.find((i: Record<string, unknown>) => i.$entity === 'Payment');
        expect(payment).toBeDefined();

        // a refund of a payment whose order is not cancelled: refused, and still a step
        const refund = await run({ generation: file, command: JSON.stringify({ command: 'RefundPayment', arguments: { paymentId: payment.$id } }), synthy: realSynthy });
        expect(refund.code, refund.stderr).toBe(0);
        const after = JSON.parse(readFileSync(file, 'utf8'));
        expect(validateGeneration(after).filter(d => d.severity === 'error')).toEqual([]);
        expect(after.log).toHaveLength(before.log.length + 1);
        expect(after.log.at(-1)).toMatchObject({ kind: 'command', origin: 'invocation', outcome: 'rejected', operation: 'Refund a captured payment', rejection: { kind: 'precondition', precondition: 'orderCancelledForRefund' } });
        // the generator's steps carry no origin: they are the recipe's, and come first (GEN rule 14)
        expect(before.log.every((s: Record<string, unknown>) => s.origin === undefined)).toBe(true);
        expect(validateGeneration(after).filter(d => d.code === 'GEN-ORIGIN')).toEqual([]);

        const unknown = await run({ generation: file, command: '{"command":"NoSuchCommand"}', synthy: realSynthy });
        expect(unknown.code).toBe(1);
        expect(unknown.stderr).toMatch(/OPS-N01/);
        const back = await run({ generation: file, steps: '1', at: '2020-01-01T00:00:00Z', synthy: realSynthy });
        expect(back.code).toBe(2);
        expect(JSON.parse(readFileSync(file, 'utf8')).log).toHaveLength(before.log.length + 1);

        const idle = await run({ generation: file, untilIdle: true, synthy: realSynthy });
        expect(idle.code, idle.stderr).toBe(0);
    }, 600_000);
});
