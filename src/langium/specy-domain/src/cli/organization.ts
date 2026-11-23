/**
 * The files of one organization, read as one model (R1.1 of the operation
 * semantics): a `.domain` file and the other files of its organization beside it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { read, type Diagnostic } from '../formats/index.js';
import { mergeDomains, type DomainModel } from './domain-model.js';

/** The organization a .domain text opens with, or undefined for a file of contexts or modules alone. */
export function organizationOf(text: string): string | undefined {
    return /^(?:\s*(?:\/\/[^\n]*|#[^\n]*)?\n)*\s*organization\s+([A-Z][A-Za-z0-9]*)/.exec(text)?.[1];
}

/**
 * The other files of the model a .domain belongs to, beside it: the files of its
 * organization, and the files of no organization (a shared kernel) when the
 * folder holds the files of one organization only. A model in one file has none.
 */
export function organizationSiblings(filePath: string, text: string): { fileName: string; text: string }[] {
    if (!/\.domain$/i.test(filePath)) return [];
    const dir = path.dirname(filePath);
    const files = fs
        .readdirSync(dir)
        .filter(n => /\.domain$/i.test(n) && path.join(dir, n) !== filePath)
        .sort()
        .map(n => ({ fileName: n, text: fs.readFileSync(path.join(dir, n), 'utf8') }));
    const own = organizationOf(text);
    const names = new Set([own, ...files.map(f => organizationOf(f.text))].filter((n): n is string => n !== undefined));
    if (names.size === 1) return files.filter(f => organizationOf(f.text) === undefined || organizationOf(f.text) === [...names][0]);
    return own === undefined ? [] : files.filter(f => organizationOf(f.text) === own);
}

export interface OrganizationRead {
    /** The model of every file, merged: the same whichever of the files was named. */
    model: DomainModel | undefined;
    /** The file named first, then the others, each with its diagnostics. */
    files: { filePath: string; diagnostics: Diagnostic[] }[];
    ok: boolean;
}

/**
 * A domain model in any encoding, with the other files of its organization (DSL
 * files beside a DSL one): each is read with the others, and the models merge
 * in the order of the file names, so that naming any one of them gives the same
 * model.
 */
export async function readOrganization(filePath: string, text: string, resolve: (rel: string) => string | undefined): Promise<OrganizationRead> {
    const siblings = organizationSiblings(filePath, text);
    const dir = path.dirname(filePath);
    const all = [{ filePath, text }, ...siblings.map(s => ({ filePath: path.join(dir, s.fileName), text: s.text }))];
    const results = [];
    for (const f of all) {
        const others = all.filter(o => o !== f).map(o => ({ fileName: path.basename(o.filePath), text: o.text }));
        const r = await read({ text: f.text, fileName: f.filePath, resolve, siblings: others });
        results.push({ filePath: f.filePath, r });
    }
    const ok = results.every(x => x.r.ok && x.r.model !== undefined);
    const ordered = [...results].sort((a, b) => path.basename(a.filePath).localeCompare(path.basename(b.filePath)));
    return {
        model: ok ? mergeDomains(ordered.map(x => x.r.model as DomainModel)) : undefined,
        files: results.map(x => ({ filePath: x.filePath, diagnostics: x.r.diagnostics })),
        ok,
    };
}
