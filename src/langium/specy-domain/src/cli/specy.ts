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
import { FORMATS, LANGUAGES, codecFor, convert, detect, detectGeneration, formatDiagnostics, normalizeFormat, read, readGeneration, type Format, type Language } from '../formats/index.js';
import { EXIT, runInstances } from './instances.js';
import { runRdf } from './rdf.js';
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
        if (!options.language && detectGeneration({ text, fileName: filePath, from: options.from })) {
            const result = readGeneration({ text, fileName: filePath, from: options.from });
            report(filePath, result.diagnostics);
            const errors = result.diagnostics.filter(d => d.severity === 'error').length;
            const warnings = result.diagnostics.filter(d => d.severity === 'warning').length;
            console.log(`${display(filePath)}: generation (${result.from}) ${errors ? `${errors} error(s)` : 'OK'}${warnings ? `, ${warnings} warning(s)` : ''}`);
            process.exit(errors ? 1 : 0);
        }
        const result = await read({ text, fileName: filePath, from: options.from, language: options.language, resolve: resolver(filePath) });
        report(filePath, result.diagnostics);
        if (options.dsl && result.from !== 'dsl') process.stdout.write(result.dsl);
        const errors = result.diagnostics.filter(d => d.severity === 'error').length;
        const warnings = result.diagnostics.filter(d => d.severity === 'warning').length;
        console.log(`${display(filePath)}: ${result.language} (${result.from}) ${errors ? `${errors} error(s)` : 'OK'}${warnings ? `, ${warnings} warning(s)` : ''}`);
        process.exit(errors ? 1 : 0);
    });

program
    .command('detect')
    .description('Say which language and encoding a file is read as')
    .argument('<file>', 'Input file')
    .action((file: string) => {
        const { text, filePath } = readInput(file);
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
    });

program
    .command('instances')
    .description('Generate instances of a domain model (any encoding) as a generation document, through synthy')
    .argument('<model>', 'A .domain model: DSL, .domain.json, .domain.yaml or .domain.md')
    .option('-s, --scenario <file>', 'A scenario synthy reads (.synth, .synth.json, .synth.yaml); default: a starter scenario derived from the model')
    .option('--seed <seed>', 'Seed of the generation')
    .option('-n, --name <name>', 'Name of the generation (default: the stem of --out, else of the scenario, else of the model)')
    .option('-o, --out <file>', 'Write the generation to <name>.generation.json (default: stdout)')
    .addOption(new Option('--individuals <which>', 'Carry the individuals in the document, or only the recipe').choices(['all', 'none']))
    .option('--count <n>', 'Starter scenario: instances of each entity')
    .option('--reference-count <n>', 'Starter scenario: instances of reference data (entities others point at)')
    .option('--months <n>', 'Starter scenario: months of history')
    .option('--created-at <instant>', 'createdAt of the document (ISO 8601 with an offset), for a reproducible file')
    .option('--synthy <path>', "synthy's dist/cli.js or a synthy executable (default: $SYNTHY_CLI, synthy on the PATH, ../synthy/dist/cli.js)")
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
    const to = normalizeFormat(options.to);
    if (to !== 'json' && to !== 'yaml') {
        console.error(`${display(filePath)} is a generation: a JSON document (YAML read too), not one of the five languages. It has no ${to ?? options.to} form; convert it --to json or --to yaml.`);
        process.exit(1);
    }
    const result = readGeneration({ text, fileName: filePath, from: options.from });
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
        console.error(`generation ${result.from} -> ${to}: ${display(out)}`);
    } else {
        process.stdout.write(output);
    }
    process.exit(result.ok ? 0 : 1);
}

program.parse();
