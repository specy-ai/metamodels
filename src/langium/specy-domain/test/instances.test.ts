/**
 * `specy instances`: a generation from a domain model in any encoding, by
 * delegating to synthy.
 *
 * Against a fake synthy (test/fixtures/fake-synthy.mjs records its arguments
 * and writes a minimal generation): the four encodings of orders.domain reach
 * synthy as the same model JSON and give the same generation but for
 * model.file, model.sha256 and createdAt; the flags pass through; a file that is
 * not a domain model is refused; synthy is found where the command says it
 * looks, and its absence says where it looked; synthy's exit code and stderr
 * come through; what synthy writes is validated before it is handed on.
 *
 * Against the real synthy (../synthesis/dist/cli.js), when it is there and knows
 * the generation command: the same property on real generations.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { codecFor, read, validateGeneration, write, type Format } from '../src/formats/index.js';
import { canonicalJson } from '../src/formats/kit/text.js';
import { REPO_ROOT, defaultName, modelStem, runInstances, type InstancesOptions } from '../src/cli/instances.js';

const root = resolve(import.meta.dirname, '..');
const examples = resolve(root, '../../../examples');
const ordersDomain = resolve(examples, 'ecommerce/v2/orders.domain');
const ordersSynth = resolve(examples, 'ecommerce/v2/orders.synth');
const fakeSynthy = resolve(root, 'test/fixtures/fake-synthy.mjs');
const exampleGeneration = resolve(root, 'test/fixtures/orders.generation.json');
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

const TIMEOUT = 120_000;

let work: string;
/** orders.domain in its four encodings, side by side in one folder. */
const encodings: Record<Format, string> = { dsl: '', json: '', yaml: '', markdown: '' };
/** What `specy-domain parse orders.domain` emits, keys sorted. */
let canonical: string;
/** model.digest as GENERATION-METAMODEL.md defines it: SHA-256 of the canonical JSON, without the top-level $schema and parser. */
let digest: string;

beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'specy-instances-test-'));
    const models = join(work, 'models');
    mkdirSync(models);
    const text = readFileSync(ordersDomain, 'utf8');
    const parsed = await read({ text, fileName: ordersDomain });
    expect(parsed.ok).toBe(true);
    canonical = canonicalJson(parsed.model);
    const { $schema: _schema, parser: _parser, ...content } = parsed.model as Record<string, unknown>;
    digest = sha256(canonicalJson(content));
    const codec = codecFor('domain');
    encodings.dsl = join(models, 'orders.domain');
    encodings.json = join(models, 'orders.domain.json');
    encodings.yaml = join(models, 'orders.domain.yaml');
    encodings.markdown = join(models, 'orders.domain.md');
    writeFileSync(encodings.dsl, text);
    for (const f of ['json', 'yaml', 'markdown'] as const) writeFileSync(encodings[f], write(codec, parsed.model, f, true));
}, TIMEOUT);

afterAll(() => rmSync(work, { recursive: true, force: true }));

interface Run {
    code: number;
    stdout: string;
    stderr: string;
    /** What the fake synthy recorded, one entry per call. */
    calls: { argv: string[]; domainName: string; domainSha256: string; specyDomainCli: string | null }[];
}

let runs = 0;

/** runInstances in-process, with its streams captured and the fake synthy's record read back. */
async function instances(opts: Partial<InstancesOptions> & { model: string }, setup: { env?: NodeJS.ProcessEnv; cwd?: string; repoRoot?: string; fake?: boolean } = {}): Promise<Run> {
    const log = join(work, `calls-${++runs}.jsonl`);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const base: NodeJS.ProcessEnv = { ...process.env };
    delete base.SYNTHY_CLI;
    const code = await runInstances(
        { ...(setup.fake === false ? {} : { synthy: fakeSynthy }), ...opts },
        {
            stdout: c => out.push(Buffer.from(c)),
            stderr: c => err.push(Buffer.from(c)),
            cwd: setup.cwd ?? work,
            env: { ...base, FAKE_SYNTHY_LOG: log, ...setup.env },
            repoRoot: setup.repoRoot,
        },
    );
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    return { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), calls };
}

const flag = (argv: string[], name: string) => {
    const i = argv.indexOf(name);
    return i < 0 ? undefined : argv[i + 1];
};

/** A generation without what records the user's own file, and when it was made. */
function comparable(doc: Record<string, any>): Record<string, any> {
    const c = JSON.parse(JSON.stringify(doc));
    delete c.createdAt;
    delete c.model.file;
    delete c.model.sha256;
    return c;
}

describe('specy instances, against a fake synthy', () => {
    it('gives the same generation from the DSL, JSON, YAML and Markdown of one model, but for model.file, model.sha256 and createdAt', async () => {
        const docs: Record<string, any>[] = [];
        for (const format of ['dsl', 'json', 'yaml', 'markdown'] as const) {
            const r = await instances({ model: encodings[format], seed: '7' });
            expect(r.stderr).not.toMatch(/\[error\]/);
            expect(r.code, r.stderr).toBe(0);
            const doc = JSON.parse(r.stdout);
            expect(validateGeneration(doc)).toEqual([]);
            // the user's file, relative to the working directory since the generation went to stdout
            expect(doc.model.file).toBe(relative(work, encodings[format]));
            expect(doc.model.sha256).toBe(sha256(readFileSync(encodings[format])));
            expect(doc.model.digest).toBe(digest);
            // synthy was given the canonical model, under the same name, whatever the encoding
            const [call] = r.calls;
            expect(call.domainName).toBe('orders.domain.json');
            expect(call.domainSha256).toBe(sha256(canonical));
            expect(flag(call.argv, '--name')).toBe('orders');
            expect(flag(call.argv, '--model-id')).toBe('orders');
            expect(flag(call.argv, '--seed')).toBe('7');
            docs.push(doc);
        }
        expect(new Set(docs.map(d => d.model.file)).size).toBe(4);
        for (const d of docs.slice(1)) expect(comparable(d)).toEqual(comparable(docs[0]));
    }, TIMEOUT);

    it('writes --out, names the generation after it, records the model relative to it, and keeps synthy\'s stdout off the generation', async () => {
        const out = join(work, 'generations/first-week.generation.json');
        const r = await instances({ model: encodings.dsl, out });
        expect(r.code, r.stderr).toBe(0);
        expect(r.stdout).toBe('');
        expect(r.stderr).toMatch(/fake synthy: a line on stdout/);
        expect(r.stderr).toMatch(/generation first-week: .*first-week\.generation\.json \(2 individual\(s\), 2 step\(s\)\)/);
        const doc = JSON.parse(readFileSync(out, 'utf8'));
        expect(doc.name).toBe('first-week');
        expect(doc.model.file).toBe('../models/orders.domain');
        expect(flag(r.calls[0].argv, '--model-file')).toBe('../models/orders.domain');
    }, TIMEOUT);

    it('passes the scenario, recorded as the user\'s file, and its flags through to synthy', async () => {
        const out = join(work, 'generations/scenario.generation.json');
        const r = await instances({ model: encodings.markdown, scenario: ordersSynth, out, seed: 'forty-two', individuals: 'none', createdAt: '2026-11-10T09:00:00Z' });
        expect(r.code, r.stderr).toBe(0);
        const argv = r.calls[0].argv;
        expect(argv.slice(0, 3)).toEqual(['generation', expect.stringMatching(/orders\.domain\.json$/), ordersSynth]);
        expect([flag(argv, '--seed'), flag(argv, '--individuals'), flag(argv, '--created-at')]).toEqual(['forty-two', 'none', '2026-11-10T09:00:00Z']);
        expect([flag(argv, '--count'), flag(argv, '--reference-count'), flag(argv, '--months')]).toEqual([undefined, undefined, undefined]);
        // synthy writes to a temporary --out: the scenario's path, like the model's, is given relative to the user's --out
        const scenarioFile = relative(join(work, 'generations'), ordersSynth);
        expect(flag(argv, '--scenario-file')).toBe(scenarioFile);
        const doc = JSON.parse(readFileSync(out, 'utf8'));
        // the recipe form: neither individuals nor log
        expect(doc.individuals).toBeUndefined();
        expect(doc.log).toBeUndefined();
        expect(doc.createdAt).toBe('2026-11-10T09:00:00Z');
        expect(doc.recipe.scenario).toEqual({ file: scenarioFile, sha256: sha256(readFileSync(ordersSynth)) });

        // relative to the working directory on stdout, and the generation is named after the scenario
        const onStdout = await instances({ model: encodings.dsl, scenario: ordersSynth });
        expect(flag(onStdout.calls[0].argv, '--scenario-file')).toBe(relative(work, ordersSynth));
        expect(flag(onStdout.calls[0].argv, '--name')).toBe('orders');
        // without a scenario there is no --scenario-file
        expect(flag((await instances({ model: encodings.dsl })).calls[0].argv, '--scenario-file')).toBeUndefined();
    }, TIMEOUT);

    it('passes the starter flags through when synthy derives the scenario, and synthy refuses them with a scenario', async () => {
        const r = await instances({ model: encodings.yaml, count: '3', referenceCount: '2', months: '4' });
        expect(r.code, r.stderr).toBe(0);
        const argv = r.calls[0].argv;
        expect(argv.slice(0, 2)).toEqual(['generation', expect.stringMatching(/orders\.domain\.json$/)]);
        expect(argv[2]).toBe('--out');
        expect([flag(argv, '--count'), flag(argv, '--reference-count'), flag(argv, '--months')]).toEqual(['3', '2', '4']);
        const refused = await instances({ model: encodings.yaml, scenario: ordersSynth, months: '4' });
        expect(refused.code).toBe(2);
        expect(refused.stderr).toMatch(/--months shapes the derived starter scenario/);
    }, TIMEOUT);

    it('passes a scenario with pins and copies to synthy as the user\'s own file, untouched', async () => {
        const model = resolve(examples, 'conformance/bakery.domain');
        const scenario = resolve(examples, 'conformance/bakery-story.synth');
        const r = await instances({ model, scenario });
        expect(r.code, r.stderr).toBe(0);
        const argv = r.calls[0].argv;
        expect(argv[2]).toBe(scenario);
        expect(flag(argv, '--scenario-file')).toBe(relative(work, scenario));
        expect(flag(argv, '--model-id')).toBe('bakery');
        expect(JSON.parse(r.stdout).recipe.scenario.sha256).toBe(sha256(readFileSync(scenario)));
    }, TIMEOUT);

    it('hands synthy the parser of this package, unless SPECY_DOMAIN_CLI says otherwise', async () => {
        const own = resolve(root, 'out/cli/index.js');
        const r = await instances({ model: encodings.dsl });
        expect(r.calls[0].specyDomainCli).toBe(existsSync(own) && existsSync(resolve(root, 'out/cli/synth.js')) ? own : null);
        const pinned = await instances({ model: encodings.dsl }, { env: { SPECY_DOMAIN_CLI: '/elsewhere/index.js' } });
        expect(pinned.calls[0].specyDomainCli).toBe('/elsewhere/index.js');
    }, TIMEOUT);

    it('refuses a file that is not a domain model, before calling synthy', async () => {
        const cases: [string, RegExp][] = [
            [ordersSynth, /is a scenario \(\.synth\), not a domain model/],
            [resolve(examples, 'url-shortener/url-shortener.prd'), /is a prd model, not a domain model/],
            [resolve(examples, 'url-shortener/url-shortener.arch'), /is an architecture model, not a domain model/],
            [exampleGeneration, /is a generation, not a domain model/],
            [join(work, 'missing.domain'), /model file not found/],
        ];
        for (const [model, expected] of cases) {
            const r = await instances({ model });
            expect(r.code, model).toBe(2);
            expect(r.stderr).toMatch(expected);
            expect(r.calls).toEqual([]);
        }
    }, TIMEOUT);

    it('refuses a model with errors, a Markdown scenario and bad flags, with exit 2', async () => {
        const broken = join(work, 'models/broken.domain');
        writeFileSync(broken, 'module Broken {\n    entity Thing {\n        identity id : uuid\n        fields { name : }\n    }\n}\n');
        const bad = await instances({ model: broken });
        expect(bad.code).toBe(2);
        expect(bad.stderr).toMatch(/broken\.domain:\d+:\d+ \[error\]/);
        expect(bad.stderr).toMatch(/error\(s\) in the model; nothing generated/);
        expect(bad.calls).toEqual([]);

        const md = join(work, 'models/orders.synth.md');
        writeFileSync(md, '---\nspecy: synth\n---\n# scenario Orders\n');
        expect((await instances({ model: encodings.dsl, scenario: md })).stderr).toMatch(/not Markdown\. Convert it first: specy convert .*orders\.synth\.md --to dsl -o/);
        expect((await instances({ model: encodings.dsl, scenario: join(work, 'nope.synth') })).code).toBe(2);
        expect((await instances({ model: encodings.dsl, individuals: 'some' })).code).toBe(2);
        expect((await instances({ model: encodings.dsl, name: '../escape' })).code).toBe(2);
        expect((await instances({ model: encodings.dsl, createdAt: '2026-11-10' })).stderr).toMatch(/--created-at "2026-11-10" is not an ISO 8601 instant/);
        expect((await instances({ model: encodings.dsl, out: encodings.dsl })).stderr).toMatch(/would overwrite an input/);
    }, TIMEOUT);

    it('says where it looked when synthy cannot be found', async () => {
        const emptyPath = mkdtempSync(join(work, 'path-'));
        const repoRoot = join(work, 'nowhere/metamodels');
        const r = await instances({ model: encodings.dsl }, { fake: false, env: { PATH: emptyPath }, repoRoot });
        expect(r.code).toBe(2);
        expect(r.stderr).toMatch(/synthy not found/);
        expect(r.stderr).toMatch(/--synthy <path> +not given/);
        expect(r.stderr).toMatch(/\$SYNTHY_CLI +not set/);
        expect(r.stderr).toMatch(/synthesis on the PATH +not found/);
        expect(r.stderr).toContain(join(work, 'nowhere/synthesis/dist/cli.js'));
        expect(r.stderr).toMatch(/Point at it with --synthy .* or set SYNTHY_CLI/);

        const flagWrong = await instances({ model: encodings.dsl, synthy: join(work, 'no-synthy.js') });
        expect(flagWrong.code).toBe(2);
        expect(flagWrong.stderr).toMatch(/synthy not found at .*no-synthy\.js \(--synthy\)/);
        const envWrong = await instances({ model: encodings.dsl }, { fake: false, env: { SYNTHY_CLI: join(work, 'no-synthy.js') } });
        expect(envWrong.code).toBe(2);
        expect(envWrong.stderr).toMatch(/\(\$SYNTHY_CLI\)/);
    }, TIMEOUT);

    it('finds synthy through $SYNTHY_CLI, on the PATH, and as a sibling checkout', async () => {
        const viaEnv = await instances({ model: encodings.dsl }, { fake: false, env: { SYNTHY_CLI: fakeSynthy } });
        expect(viaEnv.code, viaEnv.stderr).toBe(0);
        expect(viaEnv.calls).toHaveLength(1);

        const bin = mkdtempSync(join(work, 'bin-'));
        writeFileSync(join(bin, 'synthesis'), `#!/bin/sh\nexec "${process.execPath}" "${fakeSynthy}" "$@"\n`);
        chmodSync(join(bin, 'synthesis'), 0o755);
        if (process.platform !== 'win32') {
            const viaPath = await instances({ model: encodings.dsl }, { fake: false, env: { PATH: bin } });
            expect(viaPath.code, viaPath.stderr).toBe(0);
            expect(viaPath.calls).toHaveLength(1);
        }

        const workspace = mkdtempSync(join(work, 'workspace-'));
        mkdirSync(join(workspace, 'synthesis/dist'), { recursive: true });
        copyFileSync(fakeSynthy, join(workspace, 'synthesis/dist/cli.js'));
        const viaSibling = await instances({ model: encodings.dsl }, { fake: false, env: { PATH: mkdtempSync(join(work, 'path-')) }, repoRoot: join(workspace, 'metamodels') });
        expect(viaSibling.code, viaSibling.stderr).toBe(0);
        expect(viaSibling.calls).toHaveLength(1);
    }, TIMEOUT);

    it("propagates synthy's exit code and stderr, and writes nothing", async () => {
        for (const exit of [1, 2, 3]) {
            const out = join(work, `failed-${exit}.generation.json`);
            const r = await instances({ model: encodings.dsl, out }, { env: { FAKE_SYNTHY_EXIT: String(exit) } });
            expect(r.code).toBe(exit);
            expect(r.stderr).toMatch(/fake synthy: SYN-E006 the declarations cannot all hold/);
            expect(r.stderr).toMatch(new RegExp(`synthesis generation exited with ${exit}`));
            expect(r.stdout).toBe('');
            expect(existsSync(out)).toBe(false);
        }
    }, TIMEOUT);

    it('refuses what synthy wrote when it is not a valid generation, and keeps it for inspection', async () => {
        const r = await instances({ model: encodings.dsl }, { env: { FAKE_SYNTHY_INVALID: '1' } });
        expect(r.code).toBe(3);
        expect(r.stdout).toBe('');
        expect(r.stderr).toMatch(/<stdout>:1:1 \[error\] \(schema\) \/ must have required property 'recipe'/);
        expect(r.stderr).toMatch(/\(document\) \/log\/1\/step is 3, expected 2/);
        const kept = /kept at (.*\.generation\.json)/.exec(r.stderr)?.[1];
        expect(kept && existsSync(kept)).toBe(true);
        rmSync(dirname(kept!), { recursive: true, force: true });

        const silent = await instances({ model: encodings.dsl }, { env: { FAKE_SYNTHY_SILENT: '1' } });
        expect(silent.code).toBe(3);
        expect(silent.stderr).toMatch(/exited 0 but wrote no generation/);
    }, TIMEOUT);
});

describe('specy instances on the files of one organization', () => {
    const rideNow = resolve(examples, 'ride-now');

    it('hands synthy the organization as one model, the same whichever file is named', async () => {
        const a = await instances({ model: resolve(rideNow, 'payment.domain') });
        expect(a.code, a.stderr).toBe(0);
        expect(a.stderr).toMatch(/the model is .*payment\.domain with the other files of its organization: .*driver-management\.domain/);
        const b = await instances({ model: resolve(rideNow, 'shared.domain') });
        expect(b.code, b.stderr).toBe(0);
        expect(b.calls[0].domainSha256).toBe(a.calls[0].domainSha256);
        // the domain JSON synthy read: one organization, its six contexts, the shared kernel among them
        const doc = JSON.parse(a.stdout);
        expect(doc.model.file).toBe(relative(work, resolve(rideNow, 'payment.domain')));
        const { mergeDomains } = await import('../src/cli/domain-model.js');
        const models = [];
        for (const f of ['driver-management', 'geolocation-routing', 'payment', 'ride-management', 'rider-management', 'shared']) {
            const r = await read({ text: readFileSync(resolve(rideNow, `${f}.domain`), 'utf8'), fileName: `${f}.domain` });
            models.push(r.model);
        }
        const merged = mergeDomains(models as never) as Record<string, any>;
        expect(merged.organizations[0].contexts.map((c: Record<string, unknown>) => c.name)).toEqual(['DriverManagement', 'GeolocationRouting', 'Payment', 'RideManagement', 'RiderManagement', 'Shared']);
        expect(a.calls[0].domainSha256).toBe(sha256(canonicalJson(merged)));
    }, TIMEOUT);
});

describe('names', () => {
    it('knows a model by its stem, whatever the encoding', () => {
        for (const f of ['orders.domain', 'orders.domain.json', 'orders.domain.yaml', 'orders.domain.yml', 'orders.domain.md', 'x/y/orders.domain.markdown']) expect(modelStem(f)).toBe('orders');
        expect(modelStem('notes.md')).toBe('notes');
        expect(modelStem('my model.json')).toBe('my-model');
    });

    it('names a generation after --out, else the scenario, else the model', () => {
        expect(defaultName({ out: 'gen/first-week.generation.json', scenario: 'orders.synth' }, 'orders')).toBe('first-week');
        expect(defaultName({ out: 'plain.json' }, 'orders')).toBe('plain');
        expect(defaultName({ scenario: 'bad-quarter.synth.yaml' }, 'orders')).toBe('bad-quarter');
        expect(defaultName({}, 'orders')).toBe('orders');
    });
});

describe('the specy CLI', () => {
    const cli = resolve(root, 'out/cli/specy.js');
    const built = existsSync(resolve(root, 'out/cli/instances.js'));
    const specy = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: work });

    it.skipIf(!built)('validates and detects a generation', () => {
        const ok = specy('validate', exampleGeneration);
        expect(ok.status, ok.stderr).toBe(0);
        expect(ok.stdout).toMatch(/: generation \(json\) OK/);
        const broken = join(work, 'broken.generation.json');
        const doc = JSON.parse(readFileSync(exampleGeneration, 'utf8'));
        doc.log[3].causedBy.step = 9;
        writeFileSync(broken, JSON.stringify(doc));
        const ko = specy('validate', broken);
        expect(ko.status).toBe(1);
        expect(ko.stderr).toMatch(/\[error\] \(document\) \/log\/3\/causedBy\/step is 9/);
        expect(specy('detect', exampleGeneration).stdout).toMatch(/document=generation format=json/);
        expect(specy('convert', exampleGeneration, '--to', 'markdown').stderr).toMatch(/has no markdown form/);
        expect(specy('formats').stdout).toMatch(/generation .*no DSL or Markdown form/s);
    }, TIMEOUT);

    it.skipIf(!built)('validates, converts and detects a scenario with pins and copies', () => {
        const story = resolve(examples, 'conformance/bakery-story.synth');
        const ok = specy('validate', story);
        expect(ok.status, ok.stderr).toBe(0);
        expect(ok.stdout).toMatch(/: synth \(dsl\) OK/);
        const md = specy('convert', story, '--to', 'markdown');
        expect(md.stdout).toMatch(/## Pins\n\n```specy\nregular = Customer/);
        expect(md.stdout).toMatch(/## Copies\n\n```specy\nPaidOrder from Order where status = paid or status = collected refreshed daily at 02:00/);
        const json = JSON.parse(specy('convert', story, '--to', 'json').stdout);
        expect(json.pins).toHaveLength(8);
        expect(json.copies).toHaveLength(2);
        expect(specy('detect', story).stdout).toMatch(/language=synth format=dsl/);
    }, TIMEOUT);

    it.skipIf(!built)('runs instances with synthy\'s exit codes', () => {
        const ok = specy('instances', ordersDomain, '--synthy', fakeSynthy, '--seed', '7');
        expect(ok.status, ok.stderr).toBe(0);
        expect(JSON.parse(ok.stdout).recipe.seed).toBe('7');
        expect(specy('instances', ordersDomain, '--synthy', fakeSynthy, '--individuals', 'some').status).toBe(2);
        expect(specy('instances').status).toBe(2);
        const failing = spawnSync(process.execPath, [cli, 'instances', ordersDomain, '--synthy', fakeSynthy], { encoding: 'utf8', env: { ...process.env, FAKE_SYNTHY_EXIT: '1' } });
        expect(failing.status).toBe(1);
    }, TIMEOUT);
});

// ---------------------------------------------------------------------------
// The real synthy, when a sibling checkout is built and knows `generation`
// ---------------------------------------------------------------------------

const realSynthy = resolve(REPO_ROOT, '../synthesis/dist/cli.js');
const realKnowsGeneration = (() => {
    if (!existsSync(realSynthy)) return false;
    const help = spawnSync(process.execPath, [realSynthy, '--help'], { encoding: 'utf8' });
    return /^\s*synthesis generation\b/m.test(`${help.stdout}\n${help.stderr}`);
})();

describe.skipIf(!realKnowsGeneration)('specy instances, against the real synthy (../synthesis/dist/cli.js)', () => {
    it('gives the same generation from the four encodings of orders.domain, but for model.file, model.sha256 and createdAt', async () => {
        const docs: Record<string, any>[] = [];
        for (const format of ['dsl', 'json', 'yaml', 'markdown'] as const) {
            const out = join(work, `real/${format}/orders.generation.json`);
            const r = await instances({ model: encodings[format], out, seed: '7', count: '5', months: '2' }, { fake: false, env: { SYNTHY_CLI: realSynthy } });
            expect(r.code, r.stderr).toBe(0);
            const doc = JSON.parse(readFileSync(out, 'utf8'));
            expect(validateGeneration(doc).filter(d => d.severity === 'error')).toEqual([]);
            expect(doc.synthetic).toBe(true);
            expect(doc.name).toBe('orders');
            expect(doc.model.file).toBe(`../../models/${encodings[format].split('/').pop()}`);
            expect(doc.model.sha256).toBe(sha256(readFileSync(encodings[format])));
            // the digest synthy computes is the one the page defines, so any other tool can compute it again
            expect(doc.model.digest).toBe(digest);
            docs.push(doc);
        }
        for (const d of docs.slice(1)) expect(comparable(d)).toEqual(comparable(docs[0]));
    }, 600_000);
});
