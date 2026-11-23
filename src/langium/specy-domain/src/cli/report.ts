/**
 * `specy report`: the executability report of a domain model, from the model
 * alone (each operation, reaction, event, projection, invariant and machine:
 * executable, executable with a stub, or not, and why), made by synthy.
 *
 *   model (DSL | JSON | YAML | Markdown), with the other files of its organization
 *     ── read (the format kit), merged ──► the canonical model JSON
 *     ── synthesis report <tmp>/<id>.domain.json [--stubs DIR] [--all] [--json] ──► the report, on stdout
 *
 * As `specy instances` and `specy run` do, it hands synthy the model as
 * key-sorted canonical JSON, the organization's files merged, so the four
 * encodings and any file of the organization give the same report. `--stubs`
 * names the folder of the written stubs (its `<name>.stubs/` folders), resolved
 * against the working directory. The report is synthy's, passed through:
 * synthy's stdout is the command's, its summary on stderr. With `--json` the
 * output is checked to be one JSON document before it is handed on.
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
import { EXIT, REPO_ROOT, holdsStubs, isFile, locateSynthy, modelStem, ownParser, type InstancesIo } from './instances.js';
import { readOrganization } from './organization.js';

const MEANING: Record<number, string> = { 2: 'usage or input', 3: 'unexpected error' };

export interface ReportOptions {
    /** The domain model, in any encoding. */
    model: string;
    /** The folder of the written stubs (`<name>.stubs/` folders in it). */
    stubs?: string;
    /** List the elements that carry no code too. */
    all?: boolean;
    /** The report as one JSON document. */
    json?: boolean;
    /** synthy's dist/cli.js, or a synthesis executable. */
    synthy?: string;
}

export async function runReport(opts: ReportOptions, io: InstancesIo): Promise<number> {
    const say = (line: string) => io.stderr(line.endsWith('\n') ? line : `${line}\n`);
    const display = (p: string) => {
        const rel = path.relative(io.cwd, p);
        return rel === '' ? '.' : rel.startsWith('..') ? p : rel;
    };
    const usage = (message: string) => {
        say(`specy report: ${message}`);
        return EXIT.usage;
    };

    const modelPath = path.resolve(io.cwd, opts.model);
    if (!isFile(modelPath)) return usage(`model file not found: ${modelPath}`);
    let stubs: string | undefined;
    if (opts.stubs !== undefined) {
        stubs = path.resolve(io.cwd, opts.stubs);
        if (!fs.existsSync(stubs) || !fs.statSync(stubs).isDirectory()) return usage(`--stubs ${opts.stubs}: no such folder (${stubs})`);
    }
    const bytes = fs.readFileSync(modelPath);
    const text = bytes.toString('utf8');
    if (detectGeneration({ text, fileName: modelPath })) {
        return usage(`${display(modelPath)} is a generation, not a domain model. specy report reads a .domain in any encoding (orders.domain, orders.domain.json, orders.domain.yaml, orders.domain.md).`);
    }
    if (detect({ text, fileName: modelPath }).language !== 'domain') {
        return usage(`${display(modelPath)} is not a domain model. specy report reads a .domain in any encoding (orders.domain, orders.domain.json, orders.domain.yaml, orders.domain.md).`);
    }

    const lookup = locateSynthy(opts.synthy, io.env, io.repoRoot ?? REPO_ROOT, io.cwd, 'specy report delegates the executability report to synthy');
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
        return usage(`${model.files.map(f => display(f.filePath)).join(', ')}: ${errors} error(s) in the model; no report`);
    }
    if (model.files.length > 1) say(`specy report: the model is ${display(modelPath)} with the other files of its organization: ${model.files.slice(1).map(f => display(f.filePath)).join(', ')}`);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'specy-report-'));
    try {
        const domainJson = path.join(tmp, `${modelStem(modelPath)}.domain.json`);
        fs.writeFileSync(domainJson, canonicalJson(model.model));
        const args = ['report', domainJson];
        // without --stubs, the model's own folder when it holds <stem>.stubs/ (synthy is given a copy elsewhere)
        if (stubs === undefined && holdsStubs(path.dirname(modelPath), modelStem(modelPath))) stubs = path.dirname(modelPath);
        if (stubs !== undefined) args.push('--stubs', stubs);
        if (opts.all) args.push('--all');
        if (opts.json) args.push('--json');

        const env = { ...io.env };
        const parser = ownParser();
        if (parser && !env.SPECY_DOMAIN_CLI) env.SPECY_DOMAIN_CLI = parser;

        const out: Buffer[] = [];
        const run = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(resolve => {
            const child = spawn(synthy.command, [...synthy.prefix, ...args], { cwd: io.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: synthy.shell });
            child.stdout.on('data', chunk => out.push(Buffer.from(chunk)));
            child.stderr.on('data', chunk => io.stderr(chunk));
            child.on('error', error => resolve({ code: null, signal: null, error }));
            child.on('close', (code, signal) => resolve({ code, signal }));
        });
        if (run.error) return usage(`cannot run synthy (${synthy.file}, found through ${synthy.via}): ${run.error.message}`);
        if (run.code === null) {
            say(`specy report: synthy was stopped by ${run.signal ?? 'a signal'}`);
            return EXIT.unexpected;
        }
        const report = Buffer.concat(out).toString('utf8');
        if (run.code !== 0) {
            if (report) io.stderr(report);
            say(`specy report: synthesis report exited with ${run.code}${MEANING[run.code] ? ` (${MEANING[run.code]})` : ''}`);
            return run.code;
        }
        if (opts.json) {
            try {
                const doc = JSON.parse(report) as Record<string, unknown>;
                if (doc.command !== 'report' || !Array.isArray(doc.elements)) throw new Error('not a report: { command: "report", counts, elements }');
            } catch (e) {
                say(`specy report: synthy's --json output is not a report (${(e as Error).message}). Is ${synthy.file} a synthy that knows the report command?`);
                return EXIT.unexpected;
            }
        }
        io.stdout(report);
        return EXIT.done;
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}
