/**
 * `specy instances`: a generation (GENERATION-METAMODEL.md) from a domain model
 * in any encoding, made by synthy.
 *
 *   model (DSL | JSON | YAML | Markdown)
 *     ── read (the format kit) ──► the canonical model JSON, what `specy-domain parse` emits
 *     ── synthesis generation <tmp>/<id>.domain.json [<scenario>] ──► a generation
 *     ── validate (schema + document rules) ──► --out, or stdout
 *
 * Every encoding of one model reaches synthy as the same bytes under the same
 * name, so the generations differ only by what records the user's own file:
 * `model.file`, `model.sha256` (passed as --model-file, --model-sha256) and
 * `createdAt`. A scenario is passed as the user's own file, and its path as
 * --scenario-file, since synthy writes to a temporary --out. The same bytes, not only the same model: the model is written
 * with its keys sorted, because the DSL keeps its definition groups in the
 * order of the text while JSON, YAML and Markdown come back in the printer's
 * order, and synthy's digest and generation read the JSON as it is ordered.
 *
 * synthy is a separate tool and this repository does not depend on it: it is
 * looked up at run time (--synthy, $SYNTHY_CLI, `synthesis` on the PATH, a sibling
 * checkout ../synthesis/dist/cli.js). Without it the command says where it looked
 * and stops. Exit codes are synthy's: 0 done, 1 the declarations cannot all
 * hold, 2 usage or input, 3 unexpected.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detect, detectGeneration, formatDiagnostics, readGeneration } from '../formats/index.js';
import { readOrganization } from './organization.js';
import { isDateTime } from '../formats/kit/schema.js';
import { canonicalJson } from '../formats/kit/text.js';

export const EXIT = { done: 0, infeasible: 1, usage: 2, unexpected: 3 } as const;

const MEANING: Record<number, string> = { 1: 'the declarations cannot all hold', 2: 'usage or input', 3: 'unexpected error' };

export interface InstancesOptions {
    /** The domain model, in any encoding. */
    model: string;
    /** A scenario synthy reads: .synth, .synth.json or .synth.yaml. Without one synthy derives a starter scenario. */
    scenario?: string;
    seed?: string;
    name?: string;
    /** The generation file; stdout when absent. */
    out?: string;
    individuals?: string;
    count?: string;
    referenceCount?: string;
    months?: string;
    createdAt?: string;
    /** synthy's dist/cli.js, or a synthesis executable. */
    synthy?: string;
}

export interface InstancesIo {
    stdout(chunk: string | Uint8Array): void;
    stderr(chunk: string | Uint8Array): void;
    cwd: string;
    env: NodeJS.ProcessEnv;
    /** The root of this repository, next to which ../synthesis is looked for (tests point it elsewhere). */
    repoRoot?: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));
/** src/langium/specy-domain/{src,out}/cli -> the repository root. */
export const REPO_ROOT = path.resolve(here, '../../../../..');

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// ---------------------------------------------------------------------------
// Locating synthy
// ---------------------------------------------------------------------------

export interface SynthyCommand {
    /** What is spawned: node for a .js file, the file itself otherwise. */
    command: string;
    /** Arguments before synthy's own (the script, for a .js file). */
    prefix: string[];
    /** The file found. */
    file: string;
    /** How it was found. */
    via: '--synthy' | '$SYNTHY_CLI' | 'PATH' | 'sibling';
    /** A Windows .cmd or .bat runs through the shell. */
    shell?: boolean;
}

export type SynthyLookup = { found: SynthyCommand; message?: undefined } | { found?: undefined; message: string };

export const isFile = (p: string) => {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
};

function commandFor(file: string, via: SynthyCommand['via']): SynthyCommand {
    if (/\.[cm]?js$/i.test(file)) return { command: process.execPath, prefix: [file], file, via };
    return { command: file, prefix: [], file, via, ...(/\.(cmd|bat)$/i.test(file) ? { shell: true } : {}) };
}

function onPath(env: NodeJS.ProcessEnv): string | undefined {
    const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
    const exts = process.platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map(e => e.toLowerCase())] : [''];
    for (const dir of dirs) {
        for (const ext of exts) {
            const p = path.join(dir, `synthesis${ext}`);
            if (!isFile(p)) continue;
            try {
                fs.accessSync(p, fs.constants.X_OK);
                return p;
            } catch {
                // not executable: keep looking
            }
        }
    }
    return undefined;
}

/**
 * synthy, in this order: --synthy, $SYNTHY_CLI, `synthesis` on the PATH, the
 * sibling checkout. A path given explicitly (flag or variable) that names no
 * file is an error, not a reason to look elsewhere.
 */
export function locateSynthy(explicit: string | undefined, env: NodeJS.ProcessEnv, repoRoot: string, cwd: string, purpose = 'specy instances delegates the generation to synthy'): SynthyLookup {
    const hint = 'Point at it with --synthy <path to synthesis/dist/cli.js or a synthesis executable>, or set SYNTHY_CLI.';
    if (explicit) {
        const p = path.resolve(cwd, explicit);
        return isFile(p) ? { found: commandFor(p, '--synthy') } : { message: `synthy not found at ${p} (--synthy). ${hint}` };
    }
    if (env.SYNTHY_CLI) {
        const p = path.resolve(cwd, env.SYNTHY_CLI);
        return isFile(p) ? { found: commandFor(p, '$SYNTHY_CLI') } : { message: `synthy not found at ${p} ($SYNTHY_CLI). ${hint}` };
    }
    const exe = onPath(env);
    if (exe) return { found: commandFor(exe, 'PATH') };
    const sibling = path.resolve(repoRoot, '../synthesis/dist/cli.js');
    if (isFile(sibling)) return { found: commandFor(sibling, 'sibling') };
    return {
        message: [
            `synthy not found. ${purpose}, a separate tool, and looked for it:`,
            '  --synthy <path>         not given',
            '  $SYNTHY_CLI             not set',
            '  synthesis on the PATH   not found',
            `  sibling checkout        ${sibling} does not exist (clone synthesis next to this repository and run npm run build there)`,
            hint,
        ].join('\n'),
    };
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

export const toPosix = (p: string) => p.split(path.sep).join('/');

function safeName(s: string): string | undefined {
    const n = s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '');
    return n === '' ? undefined : n;
}

/** The stem a model is known by: `orders` for orders.domain, orders.domain.json, orders.domain.yaml, orders.domain.md. */
export function modelStem(file: string): string {
    const base = path.basename(file);
    const stem = base.replace(/\.domain(?:\.(?:json|ya?ml|md|markdown))?$/i, '');
    return safeName(stem === base ? base.replace(/(?:\.(?:json|ya?ml|md|markdown))+$/i, '') : stem) ?? 'model';
}

/** The generation's name when --name is not given: the stem of --out, else of the scenario, else of the model. */
export function defaultName(opts: { out?: string; scenario?: string }, id: string): string {
    if (opts.out) {
        const n = safeName(path.basename(opts.out).replace(/(?:\.generation)?\.json$/i, ''));
        if (n) return n;
    }
    if (opts.scenario) {
        const n = safeName(path.basename(opts.scenario).replace(/\.synth(?:\.(?:json|ya?ml))?$/i, ''));
        if (n) return n;
    }
    return id;
}

/**
 * The parser this package builds (out/cli/index.js, synth.js beside it), so
 * synthy reads a .synth scenario with the parser of the same version.
 */
export function ownParser(): string | undefined {
    return [path.join(here, 'index.js'), path.resolve(here, '../../out/cli/index.js')].find(p => isFile(p) && isFile(path.join(path.dirname(p), 'synth.js')));
}

/** Whether `dir` holds the model's stubs folder, `<stem>.stubs/`. */
export function holdsStubs(dir: string, stem: string): boolean {
    const folder = path.join(dir, `${stem}.stubs`);
    return fs.existsSync(folder) && fs.statSync(folder).isDirectory();
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

export async function runInstances(opts: InstancesOptions, io: InstancesIo): Promise<number> {
    const say = (line: string) => io.stderr(line.endsWith('\n') ? line : `${line}\n`);
    const display = (p: string) => {
        const rel = path.relative(io.cwd, p);
        return rel === '' ? '.' : rel.startsWith('..') ? p : rel;
    };
    const usage = (message: string) => {
        say(`specy instances: ${message}`);
        return EXIT.usage;
    };

    // --- what was asked ----------------------------------------------------
    const modelPath = path.resolve(io.cwd, opts.model);
    if (!isFile(modelPath)) return usage(`model file not found: ${modelPath}`);
    if (opts.individuals !== undefined && opts.individuals !== 'all' && opts.individuals !== 'none') return usage(`--individuals must be all or none, got "${opts.individuals}"`);
    if (opts.name !== undefined && !NAME.test(opts.name)) return usage(`--name "${opts.name}" must start with a letter or a digit and hold only letters, digits, '.', '_' and '-'`);
    if (opts.createdAt !== undefined && !isDateTime(opts.createdAt)) return usage(`--created-at "${opts.createdAt}" is not an ISO 8601 instant with its offset (2026-11-10T09:00:00Z)`);
    let scenarioPath: string | undefined;
    if (opts.scenario !== undefined) {
        scenarioPath = path.resolve(io.cwd, opts.scenario);
        if (!isFile(scenarioPath)) return usage(`scenario file not found: ${scenarioPath}`);
        if (/\.(md|markdown)$/i.test(scenarioPath)) {
            return usage(`synthy reads a scenario as .synth, .synth.json or .synth.yaml, not Markdown. Convert it first: specy convert ${display(scenarioPath)} --to dsl -o`);
        }
    }
    const outPath = opts.out !== undefined ? path.resolve(io.cwd, opts.out) : undefined;
    if (outPath === modelPath || (outPath && outPath === scenarioPath)) return usage(`--out ${display(outPath)} would overwrite an input`);
    if (outPath && fs.existsSync(outPath) && fs.statSync(outPath).isDirectory()) return usage(`--out ${display(outPath)} is a folder: name the file, <name>.generation.json`);

    // --- a domain model, in any encoding -------------------------------------
    const bytes = fs.readFileSync(modelPath);
    const text = bytes.toString('utf8');
    if (detectGeneration({ text, fileName: modelPath })) {
        return usage(`${display(modelPath)} is a generation, not a domain model. specy instances reads a .domain in any encoding (orders.domain, orders.domain.json, orders.domain.yaml, orders.domain.md).`);
    }
    const detected = detect({ text, fileName: modelPath });
    if (detected.language !== 'domain') {
        const lang = detected.language;
        const what = lang === 'synth' ? 'a scenario (.synth)' : lang ? `${/^[aeiou]/.test(lang) ? 'an' : 'a'} ${lang} model` : 'not a model specy can tell';
        return usage(`${display(modelPath)} is ${what}, not a domain model. specy instances reads a .domain in any encoding (orders.domain, orders.domain.json, orders.domain.yaml, orders.domain.md).`);
    }

    // --- synthy, before the parse: nothing to do without it ------------------
    const lookup = locateSynthy(opts.synthy, io.env, io.repoRoot ?? REPO_ROOT, io.cwd);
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
        return usage(`${model.files.map(f => display(f.filePath)).join(', ')}: ${errors} error(s) in the model; nothing generated`);
    }
    if (model.files.length > 1) say(`specy instances: the model is ${display(modelPath)} with the other files of its organization: ${model.files.slice(1).map(f => display(f.filePath)).join(', ')}`);

    // --- what synthy is given ------------------------------------------------
    const id = modelStem(modelPath);
    const name = opts.name ?? defaultName({ out: opts.out, scenario: opts.scenario }, id);
    // the user's files, relative to the generation file (the schema's rule), or to the working directory for
    // stdout: synthy only sees a temporary --out, so it records these verbatim
    const base = outPath ? path.dirname(outPath) : io.cwd;
    const modelFile = toPosix(path.relative(base, modelPath));
    const scenarioFile = scenarioPath ? toPosix(path.relative(base, scenarioPath)) : undefined;
    const sha256 = createHash('sha256').update(bytes).digest('hex');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'specy-instances-'));
    let keep = false;
    try {
        const domainJson = path.join(tmp, `${id}.domain.json`);
        fs.writeFileSync(domainJson, canonicalJson(model.model));
        const written = path.join(tmp, `${name}.generation.json`);
        const args = ['generation', domainJson, ...(scenarioPath ? [scenarioPath] : []), '--out', written, '--name', name, '--model-id', id, '--model-file', modelFile, '--model-sha256', sha256];
        if (scenarioFile) args.push('--scenario-file', scenarioFile);
        const pass: [keyof InstancesOptions, string][] = [
            ['seed', '--seed'],
            ['individuals', '--individuals'],
            ['createdAt', '--created-at'],
            ['count', '--count'],
            ['referenceCount', '--reference-count'],
            ['months', '--months'],
        ];
        for (const [key, flag] of pass) if (opts[key] !== undefined) args.push(flag, String(opts[key]));

        const env = { ...io.env };
        const parser = ownParser();
        if (parser && !env.SPECY_DOMAIN_CLI) env.SPECY_DOMAIN_CLI = parser;

        const run = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(resolve => {
            const child = spawn(synthy.command, [...synthy.prefix, ...args], { cwd: io.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: synthy.shell });
            // synthy's own report, whatever stream it uses, goes to stderr: stdout carries the generation only
            child.stdout.on('data', chunk => io.stderr(chunk));
            child.stderr.on('data', chunk => io.stderr(chunk));
            child.on('error', error => resolve({ code: null, signal: null, error }));
            child.on('close', (code, signal) => resolve({ code, signal }));
        });
        if (run.error) return usage(`cannot run synthy (${synthy.file}, found through ${synthy.via}): ${run.error.message}`);
        if (run.code === null) {
            say(`specy instances: synthy was stopped by ${run.signal ?? 'a signal'}`);
            return EXIT.unexpected;
        }
        if (run.code !== 0) {
            say(`specy instances: synthesis generation exited with ${run.code}${MEANING[run.code] ? ` (${MEANING[run.code]})` : ''}; nothing written`);
            return run.code;
        }

        // --- what synthy wrote ---------------------------------------------------
        if (!isFile(written)) {
            say(`specy instances: synthy exited 0 but wrote no generation (expected ${written}). Is ${synthy.file} a synthy that knows the generation command?`);
            return EXIT.unexpected;
        }
        const generation = fs.readFileSync(written, 'utf8');
        const checked = readGeneration({ text: generation, fileName: written });
        const label = outPath ? display(outPath) : '<stdout>';
        for (const line of formatDiagnostics(label, checked.diagnostics)) say(line);
        if (!checked.ok) {
            keep = true;
            say(`specy instances: synthy wrote a generation that does not validate; nothing written. synthy's document is kept at ${written}`);
            return EXIT.unexpected;
        }
        if (outPath) {
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, generation);
            const doc = checked.document!;
            const count = (k: string) => (Array.isArray(doc[k]) ? (doc[k] as unknown[]).length : 0);
            say(`generation ${name}: ${display(outPath)} (${count('individuals')} individual(s), ${count('log')} step(s))`);
        } else {
            io.stdout(generation);
        }
        return EXIT.done;
    } finally {
        if (!keep) fs.rmSync(tmp, { recursive: true, force: true });
    }
}
