#!/usr/bin/env node
/**
 * `specy` — one CLI for every Specy model in every encoding.
 *
 *   specy convert orders.domain --to markdown            # DSL -> Markdown
 *   specy convert orders.domain.yaml --to dsl -o orders.domain
 *   specy convert draft.prd.md --to json --pretty         # Markdown -> JSON (via the parser)
 *   specy validate catalogue.synth.yaml                   # schema + grammar + references
 *   specy validate orders.generation.json                 # a generation: schema + document rules
 *   specy instances orders.domain.md --seed 42 -o orders.generation.json   # through synthy
 *   specy run orders.generation.json --until-idle                          # synthy's interpreter
 *   specy formats                                         # the matrix
 *
 * The language comes from the file name (`<name>.<domain|prd|sysreq|arch|synth>[.json|.yaml|.md]`),
 * the `$schema` of a JSON/YAML document, the `specy:` key of a Markdown front
 * matter or the DSL's root keyword; `--language` overrides. A scenario's
 * `domain-source` (or `domain`) is read from the disk next to the input.
 *
 * A generation (`<name>.generation.json`, GENERATION-METAMODEL.md) is a JSON
 * document, not a sixth language: it is validated and detected, converted
 * between JSON and YAML only, and written by `specy instances`.
 */
import { Command, Option } from 'commander';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PARSER_VERSION } from './version.js';
import { FORMATS, LANGUAGES, codecFor, convert, detect, detectAcceptance, detectGeneration, formatDiagnostics, normalizeFormat, read, readAcceptance, readGeneration, type Format, type Language } from '../formats/index.js';
import { EXIT, runInstances } from './instances.js';
import { runRun } from './run.js';
import { runReport } from './report.js';
import { runStubTypes } from './stub-types.js';
import { runTests } from './tests.js';
import { organizationSiblings } from './organization.js';
import { runRdf } from './rdf.js';
import { FINDING_CODES } from '../language/conformance.js';
import { stringify as yamlStringify } from 'yaml';

const program = new Command();

program.name('specy').description('Convert and validate Specy models (.domain, .prd, .sysreq, .arch, .synth) between DSL, JSON, YAML and Markdown; validate and write generations (instances of a domain model)').version(PARSER_VERSION);

function readInput(file: string): { text: string; filePath: string } {
    const filePath = path.resolve(file);
    if (!fs.existsSync(filePath)) {
        console.error(`File not found: ${filePath}`);
        process.exit(1);
    }
    return { text: fs.readFileSync(filePath, 'utf8'), filePath };
}

/** Companion files (a scenario's domain) resolve on the disk, relative to the input. */
function resolver(filePath: string): (rel: string) => string | undefined {
    return rel => {
        const p = path.resolve(path.dirname(filePath), rel);
        return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
    };
}

/** A path as the user would type it: relative when it sits under the working directory, absolute otherwise. */
function display(filePath: string): string {
    const rel = path.relative(process.cwd(), filePath);
    return rel === '' ? '.' : rel.startsWith('..') ? filePath : rel;
}

function report(filePath: string, diagnostics: Parameters<typeof formatDiagnostics>[1]): void {
    for (const line of formatDiagnostics(display(filePath), diagnostics)) console.error(line);
}

/** `<name>.<lang>.<ext>` next to the input, for `-o` without a value. */
function defaultOutput(filePath: string, language: Language, to: Format): string {
    const codec = codecFor(language);
    const base = path.basename(filePath).replace(/\.(json|ya?ml|md|markdown)$/i, '');
    const stem = base.toLowerCase().endsWith(codec.extension) ? base : `${base}${codec.extension}`;
    const ext = to === 'dsl' ? '' : to === 'markdown' ? '.md' : `.${to}`;
    return path.join(path.dirname(filePath), `${stem}${ext}`);
}

program
    .command('convert')
    .description('Convert a model file to another encoding (dsl, json, yaml, markdown)')
    .argument('<file>', 'Input: a .domain/.prd/.sysreq/.arch/.synth file, or its .json/.yaml/.md form')
    .requiredOption('-t, --to <format>', 'Output encoding: dsl, json, yaml or markdown (md)')
    .option('-f, --from <format>', 'Input encoding, when the file name does not say')
    .option('-l, --language <language>', 'domain, prd, sysreq, architecture or synth, when the file name does not say')
    .option('-o, --output [file]', 'Write to a file (default: stdout; a bare -o names it <input>.<lang>.<ext>)')
    .option('--pretty', 'Pretty-print JSON')
    .option('--strict', 'Exit 1 and write nothing on any error (default: best-effort output + diagnostics on stderr)')
    .action(async (file: string, options: { to: string; from?: string; language?: string; output?: string | boolean; pretty?: boolean; strict?: boolean }) => {
        const { text, filePath } = readInput(file);
        if (!options.language && detectAcceptance({ text, fileName: filePath, from: options.from })) {
            convertDocument('acceptance tests', readAcceptance, text, filePath, options);
            return;
        }
        if (!options.language && detectGeneration({ text, fileName: filePath, from: options.from })) {
            convertGeneration(text, filePath, options);
            return;
        }
        const result = await convert({
            text,
            fileName: filePath,
            from: options.from,
            language: options.language,
            to: options.to,
            pretty: options.pretty,
            strict: options.strict,
            resolve: resolver(filePath),
            siblings: organizationSiblings(filePath, text),
        });
        report(filePath, result.diagnostics);
        if (result.output === '' && !result.ok) {
            console.error(`${result.language}: no output (${result.diagnostics.filter(d => d.severity === 'error').length} error(s))`);
            process.exit(1);
        }
        if (options.output !== undefined && options.output !== false) {
            const out = typeof options.output === 'string' ? path.resolve(options.output) : defaultOutput(filePath, result.language, result.to);
            fs.writeFileSync(out, result.output);
            console.error(`${result.language} ${result.from} -> ${result.to}: ${display(out)}`);
        } else {
            process.stdout.write(result.output);
        }
        process.exit(result.ok ? 0 : options.strict ? 1 : 0);
    });

program
    .command('validate')
    .description('Validate a model file in any encoding: JSON Schema (json/yaml), Markdown mapping, grammar, semantic rules, references')
    .argument('<file>', 'Input file')
    .option('-f, --from <format>', 'Input encoding, when the file name does not say')
    .option('-l, --language <language>', 'Language, when the file name does not say')
    .option('--dsl', 'Also print the DSL the document was checked as (json/yaml/markdown inputs)')
    .action(async (file: string, options: { from?: string; language?: string; dsl?: boolean }) => {
        const { text, filePath } = readInput(file);
        if (!options.language && detectAcceptance({ text, fileName: filePath, from: options.from })) {
            const result = readAcceptance({ text, fileName: filePath, from: options.from });
            report(filePath, result.diagnostics);
            const errors = result.diagnostics.filter(d => d.severity === 'error').length;
            const warnings = result.diagnostics.filter(d => d.severity === 'warning').length;
            console.log(`${display(filePath)}: acceptance tests (${result.from}) ${errors ? `${errors} error(s)` : 'OK'}${warnings ? `, ${warnings} warning(s)` : ''}`);
            process.exit(errors ? 1 : 0);
        }
        if (!options.language && detectGeneration({ text, fileName: filePath, from: options.from })) {
            const result = readGeneration({ text, fileName: filePath, from: options.from });
            report(filePath, result.diagnostics);
            const errors = result.diagnostics.filter(d => d.severity === 'error').length;
            const warnings = result.diagnostics.filter(d => d.severity === 'warning').length;
            console.log(`${display(filePath)}: generation (${result.from}) ${errors ? `${errors} error(s)` : 'OK'}${warnings ? `, ${warnings} warning(s)` : ''}`);
            process.exit(errors ? 1 : 0);
        }
        const result = await read({ text, fileName: filePath, from: options.from, language: options.language, resolve: resolver(filePath), siblings: organizationSiblings(filePath, text) });
        report(filePath, result.diagnostics);
        if (options.dsl && result.from !== 'dsl') process.stdout.write(result.dsl);
        const errors = result.diagnostics.filter(d => d.severity === 'error').length;
        const warnings = result.diagnostics.filter(d => d.severity === 'warning').length;
        // an observed domain model's findings (DOMAIN-METAMODEL.md, Findings): reported, never an error
        const findings = result.diagnostics.filter(d => d.severity === 'info' && d.code !== undefined && FINDING_CODES.has(d.code)).length;
        console.log(`${display(filePath)}: ${result.language} (${result.from}) ${errors ? `${errors} error(s)` : 'OK'}${warnings ? `, ${warnings} warning(s)` : ''}${findings ? `, ${findings} finding(s)` : ''}`);
        process.exit(errors ? 1 : 0);
    });

program
    .command('detect')
    .description('Say which language and encoding a file is read as')
    .argument('<file>', 'Input file')
    .action((file: string) => {
        const { text, filePath } = readInput(file);
        const a = detectAcceptance({ text, fileName: filePath });
        if (a) {
            console.log(`${display(filePath)}: document=acceptance format=${a.from}${a.error ? ` (${a.error})` : ''}`);
            return;
        }
        const g = detectGeneration({ text, fileName: filePath });
        if (g) {
            console.log(`${display(filePath)}: document=generation format=${g.from}${g.error ? ` (${g.error})` : ''}`);
            return;
        }
        const d = detect({ text, fileName: filePath });
        console.log(`${display(filePath)}: language=${d.language ?? '?'} format=${d.from}${d.error ? ` (${d.error})` : ''}`);
    });

program
    .command('formats')
    .description('The conversion matrix: every language reads and writes every encoding')
    .action(() => {
        console.log(`languages: ${LANGUAGES.join(', ')}`);
        console.log(`encodings: ${FORMATS.join(', ')}`);
        console.log('');
        console.log('file names: <name>.<domain|prd|sysreq|arch|synth>            DSL');
        console.log('            <name>.<language>.json | .yaml | .md             the same document');
        console.log('');
        console.log('reading json/yaml: JSON Schema, then printed to DSL and parsed (grammar, rules, references)');
        console.log('reading markdown:  the conventions of MODEL-FORMATS.md transpile to DSL; the rest is reported as unmapped');
        console.log('');
        console.log('documents:  generation  <name>.generation.json (YAML read too)  instances of a domain model');
        console.log('            not a language: no DSL or Markdown form; validate checks the schema and the');
        console.log('            document rules, convert goes between json and yaml, specy instances writes one');
        console.log('            acceptance  <name>.acceptance.json (YAML read too)  a run as tests: given, when, then');
        console.log('            validate and convert (json, yaml) as a generation; specy tests writes one');
    });

program
    .command('instances')
    .description('Generate instances of a domain model (any encoding) as a generation document, through synthy')
    .argument('<model>', 'A .domain model: DSL, .domain.json, .domain.yaml or .domain.md. A DSL file is read with the other files of its organization beside it (same folder, same organization, and files of contexts alone), as one model')
    .option('-s, --scenario <file>', 'A scenario synthy reads (.synth, .synth.json, .synth.yaml); default: a starter scenario derived from the model')
    .option('--seed <seed>', 'Seed of the generation')
    .option('-n, --name <name>', 'Name of the generation (default: the stem of --out, else of the scenario, else of the model)')
    .option('-o, --out <file>', 'Write the generation to <name>.generation.json (default: stdout)')
    .addOption(new Option('--individuals <which>', 'Carry the individuals in the document, or only the recipe').choices(['all', 'none']))
    .option('--count <n>', 'Starter scenario: instances of each entity')
    .option('--reference-count <n>', 'Starter scenario: instances of reference data (entities others point at)')
    .option('--months <n>', 'Starter scenario: months of history')
    .option('--created-at <instant>', 'createdAt of the document (ISO 8601 with an offset), for a reproducible file')
    .option('--synthy <path>', "synthy's dist/cli.js or a synthesis executable (default: $SYNTHY_CLI, synthesis on the PATH, ../synthesis/dist/cli.js)")
    .addHelpText(
        'after',
        '\nExit codes (synthy\'s): 0 done, 1 the declarations cannot all hold, 2 usage or input (synthy not found included), 3 unexpected.\n' +
            'The same model in DSL, JSON, YAML or Markdown gives the same generation, but for model.file, model.sha256 and createdAt.',
    )
    .exitOverride(err => process.exit(err.exitCode === 0 ? 0 : EXIT.usage))
    .action(async (model: string, options: { scenario?: string; seed?: string; name?: string; out?: string; individuals?: string; count?: string; referenceCount?: string; months?: string; createdAt?: string; synthy?: string }) => {
        try {
            process.exitCode = await runInstances(
                { model, ...options },
                {
                    stdout: chunk => process.stdout.write(chunk),
                    stderr: chunk => process.stderr.write(chunk),
                    cwd: process.cwd(),
                    env: process.env,
                },
            );
        } catch (e) {
            console.error(`specy instances: ${(e as Error).stack ?? String(e)}`);
            process.exitCode = EXIT.unexpected;
        }
    });

program
    .command('run')
    .description("Run the model's operations on a generation through synthy's interpreter, and append the steps to its log")
    .argument('<generation>', 'A generation: <name>.generation.json (YAML read too), in the carried form')
    .option('-m, --model <file>', "The domain model in any encoding (default: the generation's model.file); a DSL file is read with the other files of its organization beside it, as one model")
    .option('-c, --command <json>', 'Run one command, as JSON or @file: { "command": "ConfirmOrder", "arguments": { "orderId": "…" }, "operation"?: "<label>", "from"?: { "$ref": "Order", "id": "…" } }')
    .option('--steps <n>', 'Run what is due, at most n steps')
    .option('--until-idle', 'Run what is due until nothing is')
    .option('--at <instant>', 'Move the clock to this instant first, running what falls due up to it (ISO 8601 with an offset; never before the clock)')
    .option('-o, --out <file>', 'Write the generation there instead of back to its file; - for stdout')
    .option('--stubs <dir>', "The folder that holds the model's <stem>.stubs/ folder, or that folder itself; default: the generation's folder")
    .option('--synthy <path>', "synthy's dist/cli.js or a synthesis executable (default: $SYNTHY_CLI, synthesis on the PATH, ../synthesis/dist/cli.js)")
    .addHelpText(
        'after',
        '\nExit codes (synthy\'s): 0 done (a refused command is a step too), 1 the run could not be made (a stale generation, a command no operation handles or several do), 2 usage or input (synthy not found included), 3 unexpected.\n' +
            'What synthy writes is validated, and must keep the steps the generation had, before anything is written.',
    )
    .exitOverride(err => process.exit(err.exitCode === 0 ? 0 : EXIT.usage))
    .action(async (generation: string, options: { model?: string; command?: string; steps?: string; untilIdle?: boolean; at?: string; out?: string; stubs?: string; synthy?: string }) => {
        try {
            process.exitCode = await runRun(
                { generation, ...options },
                {
                    stdout: chunk => process.stdout.write(chunk),
                    stderr: chunk => process.stderr.write(chunk),
                    cwd: process.cwd(),
                    env: process.env,
                },
            );
        } catch (e) {
            console.error(`specy run: ${(e as Error).stack ?? String(e)}`);
            process.exitCode = EXIT.unexpected;
        }
    });

program
    .command('tests')
    .description('A run exported as acceptance tests (given, when, then): <name>.acceptance.json, read from the exact steps of a generation')
    .argument('<generation>', 'A generation: <name>.generation.json (YAML read too), with the steps of a run')
    .option('--from <k>', 'The first step exported (default: the step after a fork\'s point, else the first step a reader added, else 1)')
    .option('--to <n>', 'The last step exported (default: the last step)')
    .option('--sequence', 'One test whose steps follow on, instead of one test per step')
    .option('--whole-state', 'The given holds the whole state before the step, not only the neighbourhood of what the steps touch')
    .option('-m, --model <file>', "The domain model in any encoding (default: the generation's model.file), for the command identities it draws")
    .option('-o, --out <file>', 'Write the tests there (default: <stem>.acceptance.json next to the generation; .yaml writes YAML); - for stdout')
    .addHelpText(
        'after',
        '\nExit codes: 0 written (a step that cannot be run again is named and passed over), 1 no step left to export (nothing written), 2 usage or input, 3 unexpected.\n' +
            'No interpreter runs: the exact steps say what the model decided. What is written is validated first (specy validate reads it too).',
    )
    .exitOverride(err => process.exit(err.exitCode === 0 ? 0 : EXIT.usage))
    .action(async (generation: string, options: { from?: string; to?: string; sequence?: boolean; wholeState?: boolean; model?: string; out?: string }) => {
        try {
            process.exitCode = await runTests(
                { generation, ...options },
                {
                    stdout: chunk => process.stdout.write(chunk),
                    stderr: chunk => process.stderr.write(chunk),
                    cwd: process.cwd(),
                    env: process.env,
                },
            );
        } catch (e) {
            console.error(`specy tests: ${(e as Error).stack ?? String(e)}`);
            process.exitCode = EXIT.unexpected;
        }
    });

program
    .command('stub-types')
    .description('The TypeScript types a stub of a domain model is written against (<model>.stub-types.ts, never edited), through synthy')
    .argument('<model>', 'A .domain model: DSL, .domain.json, .domain.yaml or .domain.md. A DSL file is read with the other files of its organization beside it, as one model')
    .option('-o, --out <file>', 'Where the types go (default: <stem>.stub-types.ts next to the model)')
    .option('--synthy <path>', "synthy's dist/cli.js or a synthesis executable (default: $SYNTHY_CLI, synthesis on the PATH, ../synthesis/dist/cli.js)")
    .addHelpText('after', "\nExit codes (synthy's): 0 done, 2 usage or input (synthy not found included), 3 unexpected.")
    .exitOverride(err => process.exit(err.exitCode === 0 ? 0 : EXIT.usage))
    .action(async (model: string, options: { out?: string; synthy?: string }) => {
        try {
            process.exitCode = await runStubTypes(
                { model, ...options },
                {
                    stdout: chunk => process.stdout.write(chunk),
                    stderr: chunk => process.stderr.write(chunk),
                    cwd: process.cwd(),
                    env: process.env,
                },
            );
        } catch (e) {
            console.error(`specy stub-types: ${(e as Error).stack ?? String(e)}`);
            process.exitCode = EXIT.unexpected;
        }
    });

program
    .command('report')
    .description("The executability report of a domain model, through synthy: each operation, reaction, event, projection, invariant and machine, executable, with a stub, or not, and why")
    .argument('<model>', 'A .domain model: DSL, .domain.json, .domain.yaml or .domain.md. A DSL file is read with the other files of its organization beside it, as one model')
    .option('--stubs <dir>', "The folder that holds the model's <stem>.stubs/ folder, or that folder itself; default: the model's folder")
    .option('--all', 'List the elements that carry no code too')
    .option('--json', 'The report as one JSON document: { command, ok, counts, elements }')
    .option('--synthy <path>', "synthy's dist/cli.js or a synthesis executable (default: $SYNTHY_CLI, synthesis on the PATH, ../synthesis/dist/cli.js)")
    .addHelpText('after', "\nExit codes (synthy's): 0 done, 2 usage or input (synthy not found included), 3 unexpected.")
    .exitOverride(err => process.exit(err.exitCode === 0 ? 0 : EXIT.usage))
    .action(async (model: string, options: { stubs?: string; all?: boolean; json?: boolean; synthy?: string }) => {
        try {
            process.exitCode = await runReport(
                { model, ...options },
                {
                    stdout: chunk => process.stdout.write(chunk),
                    stderr: chunk => process.stderr.write(chunk),
                    cwd: process.cwd(),
                    env: process.env,
                },
            );
        } catch (e) {
            console.error(`specy report: ${(e as Error).stack ?? String(e)}`);
            process.exitCode = EXIT.unexpected;
        }
    });

program
    .command('rdf')
    .description('Project .domain files onto the Specy RDF vocabulary (src/rdf/specy.ttl): Turtle, TriG or JSON-LD, to validate with src/rdf/specy.shacl.ttl')
    .argument('<files...>', 'One or more .domain files (DSL), projected as one model: names resolve across them')
    .addOption(new Option('--format <format>', 'Output format (default: from the -o extension, else turtle)').choices(['turtle', 'trig', 'jsonld']))
    .option('-o, --out <file>', 'Write to a file (.ttl, .trig, .jsonld) instead of stdout')
    .option('--base <iri>', 'Base of the model IRIs (default https://specy.ai/m/)')
    .option('--org <slug>', 'Organization segment for files that start below the organization')
    .option('--context <key>', 'Context segment for files that start below a context')
    .option('--inline-context', 'JSON-LD: embed the context instead of referencing https://specy.ai/ns/domain/context.jsonld')
    .option('--coverage', 'List what of the AST reached no triple (exit 1 if anything), and what is kept as text only')
    .option('--strict', 'Exit 1 on any projection warning (an unresolved name, an undeclared state)')
    .addHelpText('after', '\nExit codes: 0 done, 1 a syntax error (nothing projected), an IRI collision, or --coverage / --strict findings, 2 usage.')
    .action(async (files: string[], options: { format?: string; out?: string; base?: string; org?: string; context?: string; inlineContext?: boolean; coverage?: boolean; strict?: boolean }) => {
        process.exitCode = await runRdf(files, options);
    });

/** A generation between JSON and YAML; it has no DSL or Markdown form. */
function convertGeneration(text: string, filePath: string, options: { to: string; from?: string; output?: string | boolean; pretty?: boolean }): void {
    convertDocument('generation', readGeneration, text, filePath, options);
}

/** A JSON document that is not a language (a generation, acceptance tests) between JSON and YAML. */
function convertDocument(
    kind: string,
    readDocument: (req: { text: string; fileName?: string; from?: string }) => { from: string; document?: Record<string, unknown>; diagnostics: Parameters<typeof report>[1]; ok: boolean },
    text: string,
    filePath: string,
    options: { to: string; from?: string; output?: string | boolean; pretty?: boolean },
): void {
    const to = normalizeFormat(options.to);
    if (to !== 'json' && to !== 'yaml') {
        console.error(`${display(filePath)} is ${kind === 'generation' ? 'a generation' : kind}: a JSON document (YAML read too), not one of the five languages. It has no ${to ?? options.to} form; convert it --to json or --to yaml.`);
        process.exit(1);
    }
    const result = readDocument({ text, fileName: filePath, from: options.from });
    report(filePath, result.diagnostics);
    if (!result.document) process.exit(1);
    const output = to === 'json' ? JSON.stringify(result.document, null, options.pretty ? 2 : undefined) + (options.pretty ? '\n' : '') : yamlStringify(result.document, { version: '1.2' });
    if (options.output !== undefined && options.output !== false) {
        const out = typeof options.output === 'string' ? path.resolve(options.output) : filePath.replace(/\.(json|ya?ml)$/i, '') + (to === 'json' ? '.json' : '.yaml');
        if (out === filePath) {
            console.error(`${display(out)} is the input; name the output file`);
            process.exit(1);
        }
        fs.writeFileSync(out, output);
        console.error(`${kind} ${result.from} -> ${to}: ${display(out)}`);
    } else {
        process.stdout.write(output);
    }
    process.exit(result.ok ? 0 : 1);
}

program.parse();
