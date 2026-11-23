/**
 * `specy stub-types`: the TypeScript types a stub of a domain model is written
 * against (`<model>.stub-types.ts`, erasable TypeScript, never edited), made by
 * synthy from the model.
 *
 *   model (DSL | JSON | YAML | Markdown), with the other files of its organization
 *     ── read (the format kit), merged ──► the canonical model JSON
 *     ── synthesis stub-types <tmp>/<id>.domain.json --model-file <model> --out <tmp>/<id>.stub-types.ts
 *     ── checked ──► --out, or <stem>.stub-types.ts next to the model
 *
 * As `specy report` does, it hands synthy the model as key-sorted canonical
 * JSON, the organization's files merged; `--model-file` gives synthy the name
 * the generated file says it comes from. What synthy writes is checked to be the
 * types of a stub (it declares the stub context) before it is written.
 *
 * synthy is looked up at run time, as for `specy instances`. Exit codes are
 * synthy's: 0 done, 2 usage or input, 3 unexpected.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { detect, detectGeneration, formatDiagnostics } from '../formats/index.js';
import { canonicalJson } from '../formats/kit/text.js';
import { EXIT, REPO_ROOT, isFile, locateSynthy, modelStem, ownParser, type InstancesIo } from './instances.js';
import { readOrganization } from './organization.js';

const MEANING: Record<number, string> = { 2: 'usage or input', 3: 'unexpected error' };

export interface StubTypesOptions {
    /** The domain model, in any encoding. */
    model: string;
    /** Where the types go; default `<stem>.stub-types.ts` next to the model. */
    out?: string;
    /** synthy's dist/cli.js, or a synthesis executable. */
    synthy?: string;
}

export async function runStubTypes(opts: StubTypesOptions, io: InstancesIo): Promise<number> {
    const say = (line: string) => io.stderr(line.endsWith('\n') ? line : `${line}\n`);
    const display = (p: string) => {
        const rel = path.relative(io.cwd, p);
        return rel === '' ? '.' : rel.startsWith('..') ? p : rel;
    };
    const usage = (message: string) => {
        say(`specy stub-types: ${message}`);
        return EXIT.usage;
    };

    const modelPath = path.resolve(io.cwd, opts.model);
    if (!isFile(modelPath)) return usage(`model file not found: ${modelPath}`);
    const text = fs.readFileSync(modelPath, 'utf8');
    if (detectGeneration({ text, fileName: modelPath }) || detect({ text, fileName: modelPath }).language !== 'domain') {
        return usage(`${display(modelPath)} is not a domain model. specy stub-types reads a .domain in any encoding (orders.domain, orders.domain.json, orders.domain.yaml, orders.domain.md).`);
    }
    const id = modelStem(modelPath);
    const outPath = path.resolve(io.cwd, opts.out ?? path.join(path.dirname(modelPath), `${id}.stub-types.ts`));
    if (outPath === modelPath) return usage(`--out ${display(outPath)} would overwrite the model`);
    if (fs.existsSync(outPath) && fs.statSync(outPath).isDirectory()) return usage(`--out ${display(outPath)} is a folder: name the file, <name>.stub-types.ts`);

    const lookup = locateSynthy(opts.synthy, io.env, io.repoRoot ?? REPO_ROOT, io.cwd, 'specy stub-types delegates the stub types to synthy');
    if (!lookup.found) {
        say(lookup.message);
        return EXIT.usage;
    }
    const synthy = lookup.found;

    // the file and the other files of its organization: one model (R1.1)
    const model = await readOrganization(modelPath, text, rel => {
        const p = path.resolve(path.dirname(modelPath), rel);
        return isFile(p) ? fs.readFileSync(p, 'utf8') : undefined;
    });
    for (const f of model.files) for (const line of formatDiagnostics(display(f.filePath), f.diagnostics)) say(line);
    if (!model.ok || model.model === undefined) {
        const errors = model.files.reduce((n, f) => n + f.diagnostics.filter(d => d.severity === 'error').length, 0);
        return usage(`${model.files.map(f => display(f.filePath)).join(', ')}: ${errors} error(s) in the model; no stub types`);
    }
    if (model.files.length > 1) say(`specy stub-types: the model is ${display(modelPath)} with the other files of its organization: ${model.files.slice(1).map(f => display(f.filePath)).join(', ')}`);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'specy-stub-types-'));
    let keep = false;
    try {
        const domainJson = path.join(tmp, `${id}.domain.json`);
        fs.writeFileSync(domainJson, canonicalJson(model.model));
        const written = path.join(tmp, `${id}.stub-types.ts`);
        // the name the generated file says it comes from: the user's model, as a .domain
        const named = path.basename(modelPath).replace(/\.(json|ya?ml|md|markdown)$/i, '');
        const args = ['stub-types', domainJson, '--out', written, '--model-file', /\.domain$/i.test(named) ? named : `${id}.domain`];

        const env = { ...io.env };
        const parser = ownParser();
        if (parser && !env.SPECY_DOMAIN_CLI) env.SPECY_DOMAIN_CLI = parser;

        const run = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(resolve => {
            const child = spawn(synthy.command, [...synthy.prefix, ...args], { cwd: io.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: synthy.shell });
            child.stdout.on('data', chunk => io.stderr(chunk));
            child.stderr.on('data', chunk => io.stderr(chunk));
            child.on('error', error => resolve({ code: null, signal: null, error }));
            child.on('close', (code, signal) => resolve({ code, signal }));
        });
        if (run.error) return usage(`cannot run synthy (${synthy.file}, found through ${synthy.via}): ${run.error.message}`);
        if (run.code === null) {
            say(`specy stub-types: synthy was stopped by ${run.signal ?? 'a signal'}`);
            return EXIT.unexpected;
        }
        if (run.code !== 0) {
            say(`specy stub-types: synthesis stub-types exited with ${run.code}${MEANING[run.code] ? ` (${MEANING[run.code]})` : ''}; nothing written`);
            return run.code;
        }
        if (!isFile(written)) {
            say(`specy stub-types: synthy exited 0 but wrote no file (expected ${written}). Is ${synthy.file} a synthy that knows the stub-types command?`);
            return EXIT.unexpected;
        }
        const types = fs.readFileSync(written, 'utf8');
        if (!/export\s+interface\s+StubContext\b/.test(types)) {
            keep = true;
            say(`specy stub-types: what synthy wrote declares no StubContext, so it is not the types of a stub; nothing written. synthy's file is kept at ${written}`);
            return EXIT.unexpected;
        }
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, types);
        say(`stub-types: ${display(outPath)} (${types.split('\n').length} lines)`);
        return EXIT.done;
    } finally {
        if (!keep) fs.rmSync(tmp, { recursive: true, force: true });
    }
}
