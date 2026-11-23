/**
 * `specy tests <generation> [--from k] [--to n] [--sequence] [--whole-state] [--model F] [--out F|-]`:
 * a run exported as acceptance tests (ACCEPTANCE-METAMODEL.md), given, when, then,
 * read from the generation's exact steps by `acceptanceTests` (formats/acceptance),
 * validated before it is written. No interpreter runs: the steps say what the model
 * decided. The model (the generation's `model.file`, or `--model`, with the other files
 * of its organization) only says which command identities the model draws, so that a
 * test leaves them out.
 *
 *   exit 0   written
 *   exit 1   no step in the range can be run again (those passed over are named): nothing written
 *   exit 2   usage or input
 *   exit 3   unexpected: the document written would not validate
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { stringify as yamlStringify } from 'yaml';
import { detect, detectGeneration, formatDiagnostics, readGeneration } from '../formats/index.js';
import { acceptanceTests, acceptanceFileName } from '../formats/acceptance/export.js';
import { validateAcceptance } from '../formats/acceptance/document.js';
import { readOrganization } from './organization.js';
import { EXIT, isFile, toPosix, type InstancesIo } from './instances.js';

export interface TestsOptions {
    /** The generation: .generation.json, or YAML. */
    generation: string;
    from?: string;
    to?: string;
    sequence?: boolean;
    wholeState?: boolean;
    /** The domain model, in any encoding. Default: the generation's model.file. */
    model?: string;
    /** Where the tests go: default `<stem>.acceptance.json` next to the generation, `-` for stdout. */
    out?: string;
}

export async function runTests(opts: TestsOptions, io: InstancesIo): Promise<number> {
    const say = (line: string) => io.stderr(line.endsWith('\n') ? line : `${line}\n`);
    const display = (p: string) => {
        const rel = path.relative(io.cwd, p);
        return rel === '' ? '.' : rel.startsWith('..') ? p : rel;
    };
    const usage = (message: string) => {
        say(`specy tests: ${message}`);
        return EXIT.usage;
    };
    const step = (flag: string, v: string | undefined) => (v === undefined ? undefined : /^[1-9]\d*$/.test(v) ? Number(v) : NaN);
    const from = step('--from', opts.from);
    const to = step('--to', opts.to);
    if (Number.isNaN(from)) return usage(`--from "${opts.from}" is not a step number, 1 or more`);
    if (Number.isNaN(to)) return usage(`--to "${opts.to}" is not a step number, 1 or more`);

    // --- the generation ------------------------------------------------------
    const generationPath = path.resolve(io.cwd, opts.generation);
    if (!isFile(generationPath)) return usage(`generation file not found: ${generationPath}`);
    const bytes = fs.readFileSync(generationPath);
    const text = bytes.toString('utf8');
    if (!detectGeneration({ text, fileName: generationPath })) {
        return usage(`${display(generationPath)} is not a generation. specy tests reads a <name>.generation.json (YAML read too), with the steps of a run`);
    }
    const read = readGeneration({ text, fileName: generationPath });
    for (const line of formatDiagnostics(display(generationPath), read.diagnostics)) say(line);
    if (!read.ok || !read.document) return usage(`${display(generationPath)} does not validate; no tests written`);
    const generation = read.document;
    if (!Array.isArray(generation.individuals)) return usage(`${display(generationPath)} is in the recipe form (no individuals, no log): there is no run to export`);

    // --- the model, for the identities it draws ------------------------------
    const pinned = generation.model && typeof generation.model === 'object' ? (generation.model as Record<string, unknown>).file : undefined;
    const modelPath = opts.model !== undefined ? path.resolve(io.cwd, opts.model) : typeof pinned === 'string' ? path.resolve(path.dirname(generationPath), pinned) : undefined;
    let model: Record<string, unknown> | undefined;
    if (modelPath === undefined) say(`specy tests: ${display(generationPath)} names no model file (model.file), and no --model is given`);
    else if (!isFile(modelPath)) {
        if (opts.model !== undefined) return usage(`model file not found: ${modelPath}`);
        say(`specy tests: the model ${display(modelPath)} (model.file) is not there`);
    } else {
        const modelText = fs.readFileSync(modelPath, 'utf8');
        if (detect({ text: modelText, fileName: modelPath }).language !== 'domain') return usage(`${display(modelPath)} is not a domain model`);
        const org = await readOrganization(modelPath, modelText, rel => {
            const p = path.resolve(path.dirname(modelPath), rel);
            return isFile(p) ? fs.readFileSync(p, 'utf8') : undefined;
        });
        for (const f of org.files) for (const line of formatDiagnostics(display(f.filePath), f.diagnostics.filter(d => d.severity === 'error'))) say(line);
        if (!org.ok || org.model === undefined) return usage(`${display(modelPath)}: the model does not parse; no tests written`);
        model = org.model as Record<string, unknown>;
    }

    // --- the export ----------------------------------------------------------
    const toStdout = opts.out === '-';
    const outPath = toStdout ? undefined : path.resolve(io.cwd, opts.out ?? path.join(path.dirname(generationPath), acceptanceFileName(path.basename(generationPath))));
    if (outPath && outPath === generationPath) return usage(`--out ${display(outPath)} would overwrite the generation`);
    const base = outPath ? path.dirname(outPath) : io.cwd;
    const relative = (abs: string) => toPosix(path.relative(base, abs)) || '.';
    const result = acceptanceTests(generation, {
        from,
        to,
        sequence: opts.sequence === true,
        wholeState: opts.wholeState === true,
        model,
        relocate: file => relative(path.resolve(path.dirname(generationPath), file)),
        generationFile: relative(generationPath),
        generationSha256: createHash('sha256').update(bytes).digest('hex'),
    });
    for (const p of result.problems) say(`specy tests: ${p.severity === 'error' ? 'error' : 'warning'}: ${p.message}`);
    if (!result.document) {
        say(`specy tests: no tests written`);
        return EXIT.infeasible;
    }
    const diagnostics = validateAcceptance(result.document);
    if (diagnostics.some(d => d.severity === 'error')) {
        for (const line of formatDiagnostics(outPath ? display(outPath) : '<stdout>', diagnostics)) say(line);
        say('specy tests: the tests do not validate; nothing written');
        return EXIT.unexpected;
    }
    const out = outPath && /\.ya?ml$/i.test(outPath) ? yamlStringify(result.document, { version: '1.2' }) : JSON.stringify(result.document, null, 2) + '\n';
    const tests = result.document.tests as { given: { complete: boolean } }[];
    const source = result.document.source as { from: number; to: number };
    const summary = `${tests.length} test(s), steps ${source.from} to ${source.to}, ${tests.every(t => t.given.complete) ? 'given complete' : 'given: the neighbourhood of what the steps touch'}`;
    if (outPath) {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, out);
        say(`tests: ${display(outPath)} (${summary})`);
    } else {
        io.stdout(out);
        say(`tests: ${summary}`);
    }
    return EXIT.done;
}
