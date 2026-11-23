/**
 * `specy run`: run the model's operations on a generation (GENERATION-METAMODEL.md,
 * Exact steps), through synthy's interpreter, and append what happened to its log.
 *
 *   generation (JSON | YAML) + its model (DSL | JSON | YAML | Markdown)
 *     ── validate the generation; read the model (the format kit) ──► the canonical model JSON
 *     ── synthesis run <tmp>/<id>.domain.json <generation> (--command | --steps | --until-idle) ──► the generation, steps appended
 *     ── validate (schema + document rules), the log only appended to ──► the generation file, --out, or stdout
 *
 * As `specy instances` does, it hands synthy the model as key-sorted canonical
 * JSON, so the four encodings of a model give it the same bytes, and records the
 * user's own file (--model-file, --model-sha256). The model is the one the
 * generation names (`model.file`, relative to the generation's folder) unless
 * --model says otherwise. synthy decides whether the generation is stale (its
 * `model.digest` against the model's) and appends nothing to a stale one.
 *
 * What synthy wrote is checked before anything is written: it validates, and its
 * log begins with the steps the generation already had, unchanged. The result
 * replaces the generation file unless --out names another (`-` for stdout).
 *
 * synthy is looked up at run time, as for `specy instances`. Exit codes are
 * synthy's: 0 done, 1 the run could not be made (a stale generation, a command
 * the model does not declare), 2 usage or input, 3 unexpected.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { detect, detectGeneration, formatDiagnostics, readGeneration } from '../formats/index.js';
import { readOrganization } from './organization.js';
import { isDateTime } from '../formats/kit/schema.js';
import { canonicalJson } from '../formats/kit/text.js';
import { stringify as yamlStringify } from 'yaml';
import { EXIT, REPO_ROOT, isFile, locateSynthy, holdsStubs, modelStem, ownParser, toPosix, type InstancesIo } from './instances.js';

const MEANING: Record<number, string> = { 1: 'the run could not be made: a stale generation, or a command no operation handles, or several do', 2: 'usage or input', 3: 'unexpected error' };

export interface RunOptions {
    /** The generation to run on: .generation.json, or YAML. */
    generation: string;
    /** The domain model, in any encoding. Default: the generation's model.file. */
    model?: string;
    /**
     * One command to run, as JSON or `@file`: { "command": "ConfirmOrder", "arguments": { … },
     * "operation"?: label, "from"?: the instance it is invoked from } (`name` is read as `command`).
     */
    command?: string;
    /** Run what is due, at most this many steps. */
    steps?: string;
    /** Run what is due until nothing is. */
    untilIdle?: boolean;
    /** The instant the command runs at, or the clock is moved to before the run. */
    at?: string;
    /** Where the generation goes: default the generation file itself, `-` for stdout. */
    out?: string;
    /** The folder holding the written stubs (its `<name>.stubs/` folders); default the generation's folder. */
    stubs?: string;
    /** synthy's dist/cli.js, or a synthesis executable. */
    synthy?: string;
}

/**
 * The command of --command, as synthy's `run` reads it: { command, arguments?,
 * operation?, from? }, `name` read as `command`. A text, or `@file` relative to the
 * working directory. The JSON to hand on, or why it is refused.
 */
function commandOf(text: string, cwd: string): { json: string } | { error: string } {
    let source = text;
    if (text.startsWith('@')) {
        const file = path.resolve(cwd, text.slice(1));
        if (!isFile(file)) return { error: `--command ${text}: file not found: ${file}` };
        source = fs.readFileSync(file, 'utf8');
    }
    let value: unknown;
    try {
        value = JSON.parse(source);
    } catch (e) {
        return { error: `--command is not JSON: ${(e as Error).message}` };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: '--command is a JSON object: { "command": "ConfirmOrder", "arguments": { … } }' };
    const { name, ...rest } = value as Record<string, unknown>;
    const c: Record<string, unknown> = rest.command === undefined && name !== undefined ? { command: name, ...rest } : { ...rest };
    if (typeof c.command !== 'string' || c.command === '') return { error: '--command names the command: { "command": "ConfirmOrder", … }' };
    if (c.arguments !== undefined && (!c.arguments || typeof c.arguments !== 'object' || Array.isArray(c.arguments))) return { error: '--command\'s arguments are an object of the command\'s fields, by name' };
    if (c.operation !== undefined && typeof c.operation !== 'string') return { error: '--command\'s operation is the label of the operation to run, a text' };
    if (c.from !== undefined && (!c.from || typeof c.from !== 'object' || typeof (c.from as Record<string, unknown>).$ref !== 'string')) return { error: '--command\'s from is the instance it is invoked from: { "$ref": "Order", "id": "…" }' };
    return { json: JSON.stringify(c) };
}

export async function runRun(opts: RunOptions, io: InstancesIo): Promise<number> {
    const say = (line: string) => io.stderr(line.endsWith('\n') ? line : `${line}\n`);
    const display = (p: string) => {
        const rel = path.relative(io.cwd, p);
        return rel === '' ? '.' : rel.startsWith('..') ? p : rel;
    };
    const usage = (message: string) => {
        say(`specy run: ${message}`);
        return EXIT.usage;
    };

    // --- what was asked ----------------------------------------------------
    const modes = [opts.command !== undefined, opts.steps !== undefined, opts.untilIdle === true].filter(Boolean).length;
    if (modes !== 1) return usage('say what to run: one of --command <json>, --steps <n>, --until-idle');
    let command: string | undefined;
    if (opts.command !== undefined) {
        const c = commandOf(opts.command, io.cwd);
        if ('error' in c) return usage(c.error);
        command = c.json;
    }
    if (opts.steps !== undefined && !/^[1-9]\d*$/.test(opts.steps)) return usage(`--steps "${opts.steps}" is not a whole number of steps, 1 or more`);
    if (opts.at !== undefined && !isDateTime(opts.at)) return usage(`--at "${opts.at}" is not an ISO 8601 instant with its offset (2026-03-02T09:00:00Z)`);

    const generationPath = path.resolve(io.cwd, opts.generation);
    if (!isFile(generationPath)) return usage(`generation file not found: ${generationPath}`);
    const generationText = fs.readFileSync(generationPath, 'utf8');
    if (!detectGeneration({ text: generationText, fileName: generationPath })) {
        return usage(`${display(generationPath)} is not a generation. specy run reads a <name>.generation.json (YAML read too); specy instances writes one from a model.`);
    }
    const before = readGeneration({ text: generationText, fileName: generationPath });
    for (const line of formatDiagnostics(display(generationPath), before.diagnostics)) say(line);
    if (!before.ok || !before.document) return usage(`${display(generationPath)} does not validate; nothing run`);
    const doc = before.document;
    if (!Array.isArray(doc.individuals)) {
        return usage(`${display(generationPath)} is in the recipe form (no individuals): produce its instances first, then run on them`);
    }

    // the written stubs: --stubs, as given (synthy takes the folder that holds <stem>.stubs/ or that folder itself)
    const named = opts.stubs === undefined ? undefined : path.resolve(io.cwd, opts.stubs);
    if (named !== undefined && (!fs.existsSync(named) || !fs.statSync(named).isDirectory())) return usage(`--stubs ${opts.stubs}: no such folder (${named})`);
    const toStdout = opts.out === '-';
    const outPath = toStdout ? undefined : path.resolve(io.cwd, opts.out ?? opts.generation);
    if (outPath && fs.existsSync(outPath) && fs.statSync(outPath).isDirectory()) return usage(`--out ${display(outPath)} is a folder: name the file, <name>.generation.json`);

    // --- the model: --model, else the one the generation names ---------------
    const modelOf = doc.model && typeof doc.model === 'object' ? (doc.model as Record<string, unknown>) : {};
    let modelPath: string;
    if (opts.model !== undefined) modelPath = path.resolve(io.cwd, opts.model);
    else if (typeof modelOf.file === 'string') modelPath = path.resolve(path.dirname(generationPath), modelOf.file);
    else return usage(`${display(generationPath)} names no model file (model.file): say which with --model <file>`);
    if (!isFile(modelPath)) return usage(`model file not found: ${modelPath}${opts.model === undefined ? ` (model.file of ${display(generationPath)}; or give --model)` : ''}`);
    if (outPath === modelPath) return usage(`--out ${display(outPath)} would overwrite the model`);
    const bytes = fs.readFileSync(modelPath);
    const text = bytes.toString('utf8');
    const detected = detect({ text, fileName: modelPath });
    if (detected.language !== 'domain') return usage(`${display(modelPath)} is not a domain model. specy run reads a .domain in any encoding (orders.domain, orders.domain.json, orders.domain.yaml, orders.domain.md).`);

    // --- synthy, before the parse: nothing to do without it ------------------
    const lookup = locateSynthy(opts.synthy, io.env, io.repoRoot ?? REPO_ROOT, io.cwd, "specy run delegates the run to synthy's interpreter");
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
        return usage(`${model.files.map(f => display(f.filePath)).join(', ')}: ${errors} error(s) in the model; nothing run`);
    }
    if (model.files.length > 1) say(`specy run: the model is ${display(modelPath)} with the other files of its organization: ${model.files.slice(1).map(f => display(f.filePath)).join(', ')}`);

    // --- what synthy is given ------------------------------------------------
    const id = modelStem(modelPath);
    // without --stubs, where synthy would look were it given the user's files: beside the generation (where the
    // files it lists are, relative to it), else beside the model; neither holding any, synthy is told nothing
    let stubsDir = named;
    if (stubsDir === undefined) {
        const own = typeof modelOf.file === 'string' ? modelStem(modelOf.file) : typeof modelOf.id === 'string' ? modelStem(modelOf.id) : id;
        const listed = Array.isArray(doc.stubs) && doc.stubs.some(s => s && typeof s === 'object' && typeof (s as Record<string, unknown>).file === 'string' && (s as Record<string, unknown>).author !== 'default');
        stubsDir = listed || holdsStubs(path.dirname(generationPath), own) ? path.dirname(generationPath) : holdsStubs(path.dirname(modelPath), own) ? path.dirname(modelPath) : undefined;
    }
    const base = outPath ? path.dirname(outPath) : io.cwd;
    const modelFile = toPosix(path.relative(base, modelPath));
    const sha256 = createHash('sha256').update(bytes).digest('hex');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'specy-run-'));
    let keep = false;
    try {
        const domainJson = path.join(tmp, `${id}.domain.json`);
        fs.writeFileSync(domainJson, canonicalJson(model.model));
        const written = path.join(tmp, path.basename(generationPath).replace(/\.(ya?ml)$/i, '.json'));
        // synthy reads the generation as JSON: a YAML one is handed over as its JSON, beside the model
        let given = generationPath;
        if (/\.ya?ml$/i.test(generationPath)) {
            given = path.join(tmp, 'given', path.basename(written));
            fs.mkdirSync(path.dirname(given));
            // the files its stubs list are relative to its folder: to the copy's, for synthy
            const copy = structuredClone(doc);
            rebaseStubs(copy.stubs, path.dirname(generationPath), path.dirname(given));
            fs.writeFileSync(given, JSON.stringify(copy, null, 2) + '\n');
        }
        const args = ['run', domainJson, given, '--out', written, '--model-file', modelFile, '--model-sha256', sha256];
        if (stubsDir !== undefined) args.push('--stubs', stubsDir);
        if (command !== undefined) args.push('--command', command);
        if (opts.steps !== undefined) args.push('--steps', opts.steps);
        if (opts.untilIdle) args.push('--until-idle');
        if (opts.at !== undefined) args.push('--at', opts.at);

        const env = { ...io.env };
        const parser = ownParser();
        if (parser && !env.SPECY_DOMAIN_CLI) env.SPECY_DOMAIN_CLI = parser;

        const run = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(resolve => {
            const child = spawn(synthy.command, [...synthy.prefix, ...args], { cwd: io.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: synthy.shell });
            // synthy's own report goes to stderr: stdout carries the generation only
            child.stdout.on('data', chunk => io.stderr(chunk));
            child.stderr.on('data', chunk => io.stderr(chunk));
            child.on('error', error => resolve({ code: null, signal: null, error }));
            child.on('close', (code, signal) => resolve({ code, signal }));
        });
        if (run.error) return usage(`cannot run synthy (${synthy.file}, found through ${synthy.via}): ${run.error.message}`);
        if (run.code === null) {
            say(`specy run: synthy was stopped by ${run.signal ?? 'a signal'}`);
            return EXIT.unexpected;
        }
        if (run.code !== 0) {
            say(`specy run: synthesis run exited with ${run.code}${MEANING[run.code] ? ` (${MEANING[run.code]})` : ''}; nothing written`);
            return run.code;
        }

        // --- what synthy wrote ---------------------------------------------------
        if (!isFile(written)) {
            say(`specy run: synthy exited 0 but wrote no generation (expected ${written}). Is ${synthy.file} a synthy that knows the run command?`);
            return EXIT.unexpected;
        }
        const generation = fs.readFileSync(written, 'utf8');
        const checked = readGeneration({ text: generation, fileName: written });
        const label = outPath ? display(outPath) : '<stdout>';
        for (const line of formatDiagnostics(label, checked.diagnostics)) say(line);
        if (!checked.ok || !checked.document) {
            keep = true;
            say(`specy run: synthy wrote a generation that does not validate; nothing written. synthy's document is kept at ${written}`);
            return EXIT.unexpected;
        }
        // a run appends: the steps the generation had are still there, unchanged, in order
        const had = Array.isArray(doc.log) ? (doc.log as unknown[]) : [];
        const now = Array.isArray(checked.document.log) ? (checked.document.log as unknown[]) : [];
        const changed = had.findIndex((s, i) => i >= now.length || canonicalJson(s) !== canonicalJson(now[i]));
        if (changed >= 0) {
            keep = true;
            say(`specy run: synthy's log ${changed >= now.length ? `has ${now.length} step(s), fewer than the ${had.length} the generation had` : `changes step ${changed + 1}`}: a run only appends steps; nothing written. synthy's document is kept at ${written}`);
            return EXIT.unexpected;
        }
        // synthy records the stub files relative to the folder of the generation it read: to the written one's
        const rebased = rebaseStubs(checked.document.stubs, path.dirname(given), base);
        const text = rebased ? JSON.stringify(checked.document, null, 2) + '\n' : generation;
        if (outPath) {
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            const partial = `${outPath}.specy-run-${process.pid}`;
            // a YAML generation stays YAML
            fs.writeFileSync(partial, /\.ya?ml$/i.test(outPath) ? yamlStringify(checked.document) : text);
            fs.renameSync(partial, outPath);
            say(`run: ${display(outPath)} (${now.length - had.length} step(s) appended, ${now.length} in all)`);
        } else {
            io.stdout(text);
        }
        return EXIT.done;
    } finally {
        if (!keep) fs.rmSync(tmp, { recursive: true, force: true });
    }
}

/**
 * Moves the files a generation's `stubs` lists from one frame to another: they are relative to the folder of the
 * generation file (GENERATION-METAMODEL.md, Stub), and synthy reads and writes copies in a folder of its own.
 * Says whether a path changed.
 */
function rebaseStubs(stubs: unknown, from: string, to: string): boolean {
    if (path.resolve(from) === path.resolve(to) || !Array.isArray(stubs)) return false;
    let moved = false;
    for (const s of stubs) {
        if (!s || typeof s !== 'object' || typeof (s as Record<string, unknown>).file !== 'string') continue;
        const entry = s as Record<string, unknown>;
        const next = toPosix(path.relative(to, path.resolve(from, entry.file as string)));
        if (next !== entry.file) {
            entry.file = next;
            moved = true;
        }
    }
    return moved;
}
