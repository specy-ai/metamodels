/**
 * Bare or quoted, where the scenario grammar takes `SynthIdent | STRING` (a row
 * key, a condition's or an among's value, a locale, a pin key, an operation in
 * a pin's history). `SynthIdent` is `ID | TYPE_NAME | SynthKeywordAsIdent`, so
 * a capitalised word is fine here, but a keyword the rule does not list is not
 * (`and`, `or`, `not`, `true`, `false`, `null`, `satisfies`, and whatever the
 * grammar adds). The keywords are read from the generated grammar (kit/ident.ts).
 */
import { SpecySynthGrammar } from '../../generated/grammar.js';
import { ID_SHAPE, keywordsRefused } from '../kit/ident.js';

/** The keywords of the scenario grammar that `SynthIdent` does not accept. */
export function keywordsSynthIdentRefuses(): Set<string> {
    return keywordsRefused(SpecySynthGrammar(), 'SynthKeywordAsIdent');
}

/** Would the lexer hand this text back as a `SynthIdent`? */
export function isSynthIdent(s: string): boolean {
    return ID_SHAPE.test(s) && !keywordsSynthIdentRefuses().has(s);
}

/** A `SynthIdent | STRING` slot: bare when the parser reads it back, quoted otherwise. */
export function synthIdentOrString(s: string, quote: (s: string) => string): string {
    return isSynthIdent(s) ? s : quote(s);
}
