/**
 * Bare or quoted, where the domain grammar takes `Ident | STRING`: a
 * transition's trigger (`OperationRef`) and a condition's name
 * (`ConditionName`). Both spellings parse to the same text, so the document
 * does not keep which one was written; the printer must choose one the parser
 * reads back.
 *
 * `Ident` is `ID | KeywordAsIdent`, and the lexer tries the keywords and
 * TYPE_NAME before ID. So a text shaped like an identifier is still no `Ident`
 * when it is capitalised without an underscore (`Archive` is a TYPE_NAME) or
 * when it is a keyword `KeywordAsIdent` does not list (`then`, `contains`,
 * `d`). Testing the shape alone printed `on Archive`, which the parser refuses.
 *
 * The keywords are read from the generated grammar (kit/ident.ts), so this
 * follows the grammar when it changes.
 */
import { SpecyDomainGrammar } from '../../generated/grammar.js';
import { ID_SHAPE, TYPE_NAME_SHAPE, keywordsRefused } from '../kit/ident.js';

/** The keywords of the domain grammar that `Ident` does not accept. */
export function keywordsIdentRefuses(): Set<string> {
    return keywordsRefused(SpecyDomainGrammar(), 'KeywordAsIdent');
}

/** Would the lexer hand this text back as an `Ident`? */
export function isIdent(s: string): boolean {
    return ID_SHAPE.test(s) && !TYPE_NAME_SHAPE.test(s) && !keywordsIdentRefuses().has(s);
}

/**
 * Names, bare or quoted (domain.ebnf, rule 24): a name the identifier rules
 * cannot hold is written `@"…"`, which parses back to the same name. A
 * printer writes every declared or referenced name through one of these, so a
 * model whose names are all bare prints as it always did.
 */

/** Every keyword of the domain lexer: a type name is none of them. */
function allKeywords(): Set<string> {
    return keywordsRefused(SpecyDomainGrammar(), '');
}

/** `@"…"`. A quoted name has no escape: a `"` becomes `'` and a line break a space, as in a string. */
export function quoteName(s: string): string {
    return `@"${s.replace(/"/g, "'").replace(/\r?\n\s*/g, ' ')}"`;
}

/** Where the grammar takes `TypeName`: a definition, module, context or machine name, or a reference to one. */
export function typeNameToken(s: string): string {
    return TYPE_NAME_SHAPE.test(s) && !allKeywords().has(s) ? s : quoteName(s);
}

/** Where the grammar takes `Ident` (camelCase or quoted): a named argument, a metadata key. */
export function identToken(s: string): string {
    return isIdent(s) ? s : quoteName(s);
}

/**
 * Where the grammar takes `Name` (either case, or quoted): a field, an enum value,
 * a state, a shortname, an operation, a parameter, an identity, a reference, a
 * scoped invariant, a condition, an escalation step, an assignment's field.
 */
export function memberToken(s: string): string {
    return isIdent(s) || typeNameToken(s) === s ? s : quoteName(s);
}
