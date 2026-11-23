#!/usr/bin/env node

import { Command } from 'commander';
import { NodeFileSystem } from 'langium/node';
import { createSpecyDomainServices } from '../language/specy-domain-module.js';
import { astToJson } from './json-serializer.js';
import { mergeDomains, normalizeDomain } from './domain-model.js';
import { modelToMarkdown } from './markdown-serializer.js';
import { PARSER_VERSION } from './version.js';
import { URI } from 'langium';
import { stringify as yamlStringify } from 'yaml';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DomainFile } from '../generated/ast.js';

const program = new Command();

program
    .name('specy-domain')
    .description('Specy Domain DSL parser and validator')
    .version(PARSER_VERSION);

program
    .command('parse')
    .description('Parse a .domain file, or the files of one organization as one model, and output JSON, YAML, or Markdown (best-effort on parse errors; use --strict to fail instead)')
    .argument('<files...>', 'Path to a .domain file; several: the files of one organization, parsed together into one model')
    .option('-f, --format <format>', 'Output format: json, yaml, or markdown', 'json')
    .option('--pretty', 'Pretty-print JSON output')
    .option('--raw', 'Emit the faithful Langium AST instead of the clean domain model (json/yaml only)')
    .option('--strict', 'Exit with an error on parse errors instead of emitting best-effort output from the recovered AST')
    .action(async (files: string[], options: { format: string; pretty?: boolean; raw?: boolean; strict?: boolean }) => {
        const filePaths = files.map(f => path.resolve(f));
        for (const filePath of filePaths) {
            if (!fs.existsSync(filePath)) {
                console.error(`File not found: ${filePath}`);
                process.exit(1);
            }
        }
        if (options.raw && filePaths.length > 1) {
            console.error('--raw emits the AST of one file: give one file');
            process.exit(1);
        }

        // the files of one organization are built together: each one's names resolve in the others
        const services = createSpecyDomainServices(NodeFileSystem);
        const documents = await Promise.all(filePaths.map(f => services.shared.workspace.LangiumDocuments.getOrCreateDocument(URI.file(f))));
        await services.shared.workspace.DocumentBuilder.build(documents, {
            validation: true,
        });

        let failed = false;
        documents.forEach((document, i) => {
            const diagnostics = (document.diagnostics ?? []) as Array<{
                severity?: number;
                range: { start: { line: number; character: number } };
                message: string;
            }>;
            const errors = diagnostics.filter(d => d.severity === 1);
            if (errors.length === 0) return;
            failed = true;
            const label = options.strict ? 'Parse errors' : 'Warning: parse errors';
            console.error(`${label} in ${files[i]} (${errors.length}):`);
            for (const diag of errors) {
                const line = diag.range.start.line + 1;
                const col = diag.range.start.character + 1;
                console.error(`  ${line}:${col} - ${diag.message}`);
            }
        });
        if (failed) {
            if (options.strict) {
                process.exit(1);
            }
            console.error(
                'Emitting best-effort output from the recovered partial AST; unparsed regions are omitted.'
            );
        }

        const asts = documents.map(d => d.parseResult.value as DomainFile);
        const ast = asts[0];
        const model = () => mergeDomains(asts.map(normalizeDomain));
        const format = options.format.toLowerCase();

        let output: string;
        try {
            if (format === 'markdown' || format === 'md') {
                if (options.raw) {
                    console.error('--raw is only supported for json and yaml formats');
                    process.exit(1);
                }
                output = modelToMarkdown(model());
            } else if (format === 'json' || format === 'yaml' || format === 'yml') {
                const data = options.raw ? astToJson(ast) : model();
                output =
                    format === 'json'
                        ? JSON.stringify(data, null, options.pretty ? 2 : undefined)
                        : yamlStringify(data);
            } else {
                console.error(`Unknown format: ${options.format}`);
                process.exit(1);
                return;
            }
        } catch (err) {
            console.error(`Failed to serialize ${files.join(', ')}: ${(err as Error)?.message ?? String(err)}`);
            process.exit(1);
            return;
        }

        console.log(output);
    });

program
    .command('validate')
    .description('Validate a .domain file and report diagnostics')
    .argument('<file>', 'Path to .domain file')
    .action(async (file: string) => {
        const filePath = path.resolve(file);
        if (!fs.existsSync(filePath)) {
            console.error(`File not found: ${filePath}`);
            process.exit(1);
        }

        const services = createSpecyDomainServices(NodeFileSystem);
        const document = await services.shared.workspace.LangiumDocuments.getOrCreateDocument(
            URI.file(filePath)
        );

        await services.shared.workspace.DocumentBuilder.build([document], {
            validation: true,
        });

        const diagnostics = (document.diagnostics ?? []) as Array<{
            severity?: number;
            range: { start: { line: number; character: number } };
            message: string;
        }>;

        if (diagnostics.length === 0) {
            console.log(`${file}: OK (no issues)`);
            process.exit(0);
        }

        const severityLabels = ['', 'error', 'warning', 'info', 'hint'];
        let hasErrors = false;

        for (const diag of diagnostics) {
            const severity = severityLabels[diag.severity ?? 4];
            const line = diag.range.start.line + 1;
            const col = diag.range.start.character + 1;
            console.log(`${file}:${line}:${col} [${severity}] ${diag.message}`);
            if (diag.severity === 1) hasErrors = true;
        }

        process.exit(hasErrors ? 1 : 0);
    });

program.parse();
