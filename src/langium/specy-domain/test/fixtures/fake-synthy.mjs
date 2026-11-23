#!/usr/bin/env node
// A stand-in for `synthesis generation` and `synthesis run`, for the tests of
// `specy instances` and `specy run`.
//
//   fake-synthy.mjs generation <domain.json> [<scenario>] --out F --name N --model-id ID
//                   --model-file PATH --model-sha256 HEX [--scenario-file PATH] [--seed S]
//                   [--individuals all|none] [--created-at ISO] [--count N] [--reference-count N] [--months N]
//
// As the real command: --count, --reference-count and --months shape the derived
// starter scenario only, so with a scenario they exit 2; --scenario-file is
// written verbatim as recipe.scenario.file.
//
// It appends what it was given to $FAKE_SYNTHY_LOG (one JSON line: argv, the
// SHA-256 and the name of the domain file, SPECY_DOMAIN_CLI) and writes a minimal
// generation built from its arguments: everything in it but model.file,
// model.sha256 and createdAt depends only on the domain JSON and the flags.
//
//   fake-synthy.mjs run <domain.json> <generation.json> --out F --model-file PATH --model-sha256 HEX
//                   (--command JSON | --steps N | --until-idle) [--at ISO]
//
// For run it appends to the generation's log: one accepted step of the command,
// at --at or at the last step's instant; N steps of a temporal event for --steps;
// one for --until-idle. model.file and model.sha256 take the flags.
//
//   fake-synthy.mjs report <domain.json> [--stubs DIR] [--all] [--json]
//   fake-synthy.mjs stub-types <domain.json> --out F [--model-file NAME]: a few lines declaring StubContext
//
// For report it writes one line per context of the domain JSON on stdout, or with
// --json { command: "report", ok, counts, elements }.
//
//   FAKE_SYNTHY_EXIT=n     write a message on stderr and exit n
//   FAKE_SYNTHY_INVALID=1  write a generation the schema refuses
//   FAKE_SYNTHY_SILENT=1   exit 0 without writing anything
//   FAKE_SYNTHY_REWRITE=1  (run) change the generation's first step
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';

const [command, ...rest] = process.argv.slice(2);
const positional = [];
const flags = {};
const bare = new Set(['until-idle', 'all', 'json']);
for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = bare.has(rest[i].slice(2)) ? true : rest[++i];
    else positional.push(rest[i]);
}
const [domainFile, scenarioFile] = positional;
const domainText = domainFile ? readFileSync(domainFile, 'utf8') : '';
const sha = text => createHash('sha256').update(text).digest('hex');

if (process.env.FAKE_SYNTHY_LOG) {
    appendFileSync(
        process.env.FAKE_SYNTHY_LOG,
        JSON.stringify({ argv: process.argv.slice(2), domainName: domainFile && basename(domainFile), domainSha256: sha(domainText), specyDomainCli: process.env.SPECY_DOMAIN_CLI ?? null }) + '\n',
    );
}
// a report's stdout is the report; the other commands' is synthy's chatter, which specy keeps off the generation
if (command !== 'report') process.stdout.write('fake synthy: a line on stdout, which specy instances must not mix into the generation\n');

if (command !== 'generation' && command !== 'run' && command !== 'report' && command !== 'stub-types') {
    process.stderr.write(`fake synthy: unknown command ${command}\n`);
    process.exit(2);
}
if (process.env.FAKE_SYNTHY_EXIT) {
    process.stderr.write(command === 'run' ? 'fake synthy: the generation is stale: its model.digest is not the model\'s\n' : 'fake synthy: SYN-E006 the declarations cannot all hold\n');
    process.exit(Number(process.env.FAKE_SYNTHY_EXIT));
}
if (process.env.FAKE_SYNTHY_SILENT) process.exit(0);
if (command === 'stub-types') {
    const from = flags['model-file'] ?? basename(domainFile).replace(/\.json$/, '');
    const text = process.env.FAKE_SYNTHY_INVALID ? '// not types\n' : `// ${from.replace(/\.domain$/, '')}.stub-types.ts — generated from ${from}; do not edit.\nexport type Uuid = string;\nexport interface StubContext { readonly now: string }\n`;
    writeFileSync(flags.out, text);
    process.stderr.write(`stub-types: ${flags.out}\n`);
    process.exit(0);
}
if (command === 'report') {
    const domain = JSON.parse(domainText);
    const contexts = (domain.organizations ?? []).flatMap(o => o.contexts ?? []).map(c => c.name);
    const elements = contexts.map(c => ({ element: `context ${c}`, class: 'executable', codes: [], messages: [] }));
    if (process.env.FAKE_SYNTHY_INVALID) process.stdout.write('not json\n');
    else if (flags.json) process.stdout.write(JSON.stringify({ command: 'report', ok: true, counts: { executable: elements.length, 'with a stub': 0, 'not executable': 0 }, elements }) + '\n');
    else process.stdout.write(elements.map(e => `${e.element} — executable`).join('\n') + '\n');
    process.stderr.write(`report: ${elements.length} executable${flags.stubs ? `, stubs from ${flags.stubs}` : ''}${flags.all ? ', all' : ''}\n`);
    process.exit(0);
}
if (command === 'run') {
    const generation = JSON.parse(readFileSync(scenarioFile, 'utf8'));
    const log = generation.log ?? [];
    const last = log[log.length - 1];
    const at = flags.at ?? last?.at ?? generation.createdAt;
    const added = [];
    if (flags.command !== undefined) {
        const c = JSON.parse(flags.command);
        added.push({ kind: 'command', outcome: 'accepted', command: { name: c.command, ...(c.arguments ? { arguments: c.arguments } : {}) }, ...(c.from ? { about: c.from } : {}) });
    } else {
        const n = flags.steps !== undefined ? Number(flags.steps) : 1;
        for (let i = 0; i < n; i++) added.push({ kind: 'event', events: [{ name: 'DailyReview' }] });
    }
    generation.log = [...log, ...added.map((s, i) => ({ step: log.length + i + 1, at, ...s }))];
    generation.model = { ...generation.model, ...(flags['model-file'] ? { file: flags['model-file'] } : {}), ...(flags['model-sha256'] ? { sha256: flags['model-sha256'] } : {}) };
    if (process.env.FAKE_SYNTHY_REWRITE && generation.log.length) generation.log[0] = { ...generation.log[0], at: generation.log[0].at, operation: 'Something else' };
    if (process.env.FAKE_SYNTHY_INVALID) delete generation.recipe;
    const text = JSON.stringify(generation, null, 2) + '\n';
    if (flags.out) writeFileSync(flags.out, text);
    else process.stdout.write(text);
    process.stderr.write(`fake synthy: ${added.length} step(s) appended\n`);
    process.exit(0);
}

const starterOnly = ['count', 'reference-count', 'months'].filter(f => flags[f] !== undefined);
if (scenarioFile && starterOnly.length) {
    process.stderr.write(`fake synthy: --${starterOnly[0]} shapes the derived starter scenario; a scenario was given\n`);
    process.exit(2);
}

const domain = JSON.parse(domainText);
// model.digest as GENERATION-METAMODEL.md defines it: SHA-256 of the canonical JSON of the parsed model,
// without its top-level $schema and parser, keys sorted, arrays in order, no whitespace
const sortKeys = v => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v);
const { $schema: _schema, parser: _parser, ...content } = domain;
const digest = sha(JSON.stringify(sortKeys(content)));
const doc = {
    $schema: 'https://specy.ai/schemas/generation/1.json',
    name: flags.name ?? 'fake',
    kind: 'dataset',
    synthetic: true,
    createdAt: flags['created-at'] ?? new Date().toISOString(),
    createdBy: 'fake-synthy',
    model: {
        ...(flags['model-id'] ? { id: flags['model-id'] } : {}),
        ...(flags['model-file'] ? { file: flags['model-file'] } : {}),
        ...(flags['model-sha256'] ? { sha256: flags['model-sha256'] } : {}),
        digest,
        parser: domain.parser,
    },
    recipe: {
        tool: 'fake-synthy',
        version: '0.0.0',
        seed: flags.seed ?? '1',
        ...(scenarioFile ? { scenario: { file: flags['scenario-file'] ?? basename(scenarioFile), sha256: sha(readFileSync(scenarioFile)) } } : {}),
    },
    ...(flags.individuals === 'none'
        ? {}
        : { individuals: [{ $entity: 'Order', $id: 'order-1', status: 'confirmed', customer: { $ref: 'Customer', id: 'customer-1' } }, { $entity: 'Customer', $id: 'customer-1', name: 'Sample customer' }] }),
    // the recipe form has neither individuals nor log (rule 9)
    ...(flags.individuals === 'none' ? {} : { log: [
        { step: 1, at: '2026-01-05T09:00:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Order', id: 'order-1' }, operation: 'Place a new order', command: { name: 'PlaceOrder' }, events: [{ name: 'OrderPlaced' }] },
        { step: 2, at: '2026-01-05T09:10:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Order', id: 'order-1' }, operation: 'Confirm an order after payment', command: { name: 'ConfirmOrder' }, exact: false, causedBy: { step: 1, event: 'OrderPlaced' } },
    ] }),
};
if (process.env.FAKE_SYNTHY_INVALID) {
    delete doc.recipe;
    if (doc.log) doc.log[1].step = 3;
}
const text = JSON.stringify(doc, null, 2) + '\n';
if (flags.out) writeFileSync(flags.out, text);
else process.stdout.write(text);
process.stderr.write(`fake synthy: generation ${doc.name}, ${doc.individuals?.length ?? 0} individual(s)\n`);
