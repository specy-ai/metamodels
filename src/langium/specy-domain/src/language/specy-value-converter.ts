import { DefaultValueConverter, type CstNode, type GrammarAST, type ValueType } from 'langium';

/**
 * A quoted name `@"…"` is the name it quotes: `@"Order"` is `Order`, so a
 * definition, a reference and the parsed form never see the quotes (domain.ebnf,
 * rule 24). The text between the quotes is kept as written: a quoted name has no
 * escape. Every language that reaches the domain grammar's `TypeName` (the
 * domain, the scenario that resolves into it, the requirements) reads it so.
 */
export class SpecyValueConverter extends DefaultValueConverter {
    protected override runConverter(rule: GrammarAST.AbstractRule, input: string, cstNode: CstNode): ValueType {
        if (rule.name === 'QUOTED_NAME') return input.slice(2, -1);
        return super.runConverter(rule, input, cstNode);
    }
}

/** The module part that installs it. */
export const SpecyValueConverterModule = {
    parser: {
        ValueConverter: () => new SpecyValueConverter(),
    },
};
