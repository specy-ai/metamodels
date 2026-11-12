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
