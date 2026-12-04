import { AstUtils, type AstNode } from 'langium';
import * as ast from '../generated/ast.js';

/**
 * The conformance level of a domain model (domain.ebnf, rules 21 to 27;
 * DOMAIN-METAMODEL.md, Conformance levels): `strict` for a designed model,
 * `observed` for one extracted from code. A context states it for everything
 * written in it; outside any context, a model is `strict`.
 */
export type ConformanceLevel = 'strict' | 'observed';

export function levelOf(node: AstNode): ConformanceLevel {
    const context = AstUtils.getContainerOfType(node, ast.isContextDef);
    if (context) return context.level === 'observed' ? 'observed' : 'strict';
    const offset = node.$cstNode?.offset;
    return offset === undefined ? 'strict' : levelAt(AstUtils.findRootNode(node), offset);
}

/** The contexts of a document that holds a syntax error, by the offset each opens at (document order). */
const opened = new WeakMap<AstNode, { offset: number; level: ConformanceLevel }[]>();

/**
 * The level at an offset of a document outside any context. A model is strict
 * there, unless the document holds a syntax error: the parser's recovery may
 * then close a context early and read its later members at the top level, and
 * those keep the level of the last context opened before them, whose word was
 * read before the error.
 */
export function levelAt(root: AstNode, offset: number): ConformanceLevel {
    const result = (root as { $document?: { parseResult?: { parserErrors: unknown[]; lexerErrors: unknown[] } } }).$document?.parseResult;
    if (!result || (result.parserErrors.length === 0 && result.lexerErrors.length === 0)) return 'strict';
    let contexts = opened.get(root);
    if (!contexts) {
        contexts = AstUtils.streamAllContents(root)
            .filter((n): n is ast.ContextDef => ast.isContextDef(n) && n.$cstNode !== undefined)
            .map(n => ({ offset: n.$cstNode!.offset, level: (n.level === 'observed' ? 'observed' : 'strict') as ConformanceLevel }))
            .toArray()
            .sort((a, b) => a.offset - b.offset);
        opened.set(root, contexts);
    }
    let level: ConformanceLevel = 'strict';
    for (const c of contexts) {
        if (c.offset >= offset) break;
        level = c.level;
    }
    return level;
}

/**
 * The closed list of finding codes (rule 26), each with its kind: a RECOMPUTABLE
 * finding follows from the text and the validator reports it whether or not it
 * is written; a TESTIMONY is a fact about the code only the extraction can give.
 */
export const FINDING_CODES: ReadonlyMap<string, 'recomputable' | 'testimony'> = new Map([
    ['no-identity', 'recomputable'],
    ['no-source', 'recomputable'],
    ['no-entity', 'recomputable'],
    ['no-anchor', 'recomputable'],
    ['no-value', 'recomputable'],
    ['no-repository', 'recomputable'],
    ['no-return', 'recomputable'],
    ['no-compensating-command', 'recomputable'],
    ['no-provider', 'recomputable'],
    ['opaque', 'recomputable'],
    ['candidate-concept', 'testimony'],
    ['unowned-operation', 'testimony'],
    ['misplaced-behaviour', 'testimony'],
    ['safe-disagrees', 'testimony'],
    ['implied-command', 'testimony'],
    ['implied-query', 'testimony'],
    ['implied-event', 'testimony'],
    ['unraised-event', 'testimony'],
    ['unanchored-precondition', 'testimony'],
    ['unguarded-write', 'testimony'],
    ['unevidenced-transition', 'testimony'],
    ['unknown-state', 'testimony'],
    ['unqualified-dependency', 'testimony'],
    ['mutual-dependency', 'testimony'],
]);
