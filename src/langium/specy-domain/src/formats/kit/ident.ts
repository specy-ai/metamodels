/**
 * Bare or quoted, where a grammar takes an identifier rule or a STRING: the
 * printer must write a text the parser reads back as that rule. Both spellings
 * parse to the same text, so a document does not keep which one was written.
 *
 * The lexer tries the keywords before ID, so an identifier-shaped text is still
 * no identifier when it is a keyword the identifier rule does not list (the
 * domain's `then`, the scenario's `and`). The keywords are read from the
 * generated grammar, among the rules reachable from its entry (the lexer's own
 * keywords: the scenario grammar imports the domain grammar, whose keywords
 * stay ordinary identifiers in a scenario), so the test follows the grammar
 * when it changes.
 */
import { AstUtils, GrammarAST, GrammarUtils, type Grammar } from 'langium';

const cache = new Map<string, Set<string>>();

/** The keywords of `grammar`'s lexer that its identifier rule `identRule` does not accept. */
export function keywordsRefused(grammar: Grammar, identRule: string): Set<string> {
    const key = `${grammar.name}\u0000${identRule}`;
    const known = cache.get(key);
    if (known) return known;
    const rules = [...GrammarUtils.getAllReachableRules(grammar, false)];
    const keywords = new Set<string>();
    for (const rule of rules) for (const node of AstUtils.streamAllContents(rule)) if (GrammarAST.isKeyword(node)) keywords.add(node.value);
    const asIdent = new Set<string>();
    const rule = rules.find(r => r.name === identRule);
    if (rule) for (const node of AstUtils.streamAllContents(rule)) if (GrammarAST.isKeyword(node)) asIdent.add(node.value);
    const refused = new Set([...keywords].filter(k => !asIdent.has(k)));
    cache.set(key, refused);
    return refused;
}

export const ID_SHAPE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
/** What the TYPE_NAME terminal takes (it is tried before ID). */
export const TYPE_NAME_SHAPE = /^[A-Z][a-zA-Z0-9]*$/;
