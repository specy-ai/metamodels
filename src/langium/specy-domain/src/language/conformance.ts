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
    return AstUtils.getContainerOfType(node, ast.isContextDef)?.level === 'observed' ? 'observed' : 'strict';
}

/**
 * The closed list of finding codes (rule 26), each with its kind: a RECOMPUTABLE
 * finding follows from the text and the validator reports it whether or not it
 * is written; a TESTIMONY is a fact about the code only the extraction can give.
 */
export const FINDING_CODES: ReadonlyMap<string, 'recomputable' | 'testimony'> = new Map([
    ['no-identity', 'recomputable'],
    ['no-source', 'recomputable'],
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
