/**
 * "No silent loss": which parts of the AST the projector did not read.
 *
 * The projector reads the AST through `track()`, a Proxy that records every
 * property it reads on every node. Subtrees kept only as text (an expression,
 * the assignments of an `emits`) are declared with `asText()`. `uncovered()`
 * then walks the real AST and lists each property that holds something but was
 * never read, outside a text subtree. An empty list means every piece of the
 * model reached the graph, as a structured triple or inside a text literal; a
 * new grammar property the projector ignores makes it non-empty.
 */
import type { AstNode } from 'langium';

const isNode = (v: unknown): v is AstNode =>
    typeof v === 'object' && v !== null && typeof (v as { $type?: unknown }).$type === 'string';

export interface Uncovered {
    type: string;
    property: string;
    line?: number;
}

export class Coverage {
    private readonly reads = new WeakMap<object, Set<string>>();
    private readonly texts = new WeakSet<object>();
    private readonly proxies = new WeakMap<object, unknown>();
    private readonly raw = new WeakMap<object, object>();
    /** Node types whose subtree is kept as text, with the reason; for the report. */
    readonly textKinds = new Map<string, string>();

    track<T>(value: T): T {
        if (typeof value !== 'object' || value === null) return value;
        const cached = this.proxies.get(value as object);
        if (cached) return cached as T;
        const reads = this.reads;
        const self = this;
        const proxy = new Proxy(value as object, {
            get(target, prop, receiver) {
                const result = Reflect.get(target, prop, receiver);
                if (typeof prop !== 'string' || prop.startsWith('$')) return result;
                if (!Array.isArray(target)) {
                    let set = reads.get(target);
                    if (!set) reads.set(target, (set = new Set()));
                    set.add(prop);
                }
                return self.track(result);
            },
        });
        this.proxies.set(value as object, proxy);
        this.raw.set(proxy, value as object);
        return proxy as T;
    }

    /** The node's subtree reached the graph as source text. */
    asText(node: AstNode | undefined, reason: string): void {
        if (!node) return;
        const target = this.raw.get(node) ?? node;
        this.texts.add(target);
        if (!this.textKinds.has(node.$type)) this.textKinds.set(node.$type, reason);
    }

    uncovered(root: AstNode): Uncovered[] {
        const out: Uncovered[] = [];
        const raw = (this.raw.get(root) ?? root) as AstNode;
        const visit = (node: AstNode): void => {
            if (this.texts.has(node)) return;
            const read = this.reads.get(node) ?? new Set<string>();
            for (const [key, value] of Object.entries(node)) {
                if (key.startsWith('$')) continue;
                if (value === undefined || value === false || (Array.isArray(value) && value.length === 0)) continue;
                if (!read.has(key)) {
                    out.push({ type: node.$type, property: key, line: node.$cstNode ? node.$cstNode.range.start.line + 1 : undefined });
                }
                const children = Array.isArray(value) ? value : [value];
                for (const c of children) if (isNode(c)) visit(c);
            }
        };
        visit(raw);
        return out;
    }
}

/** A no-op coverage for normal runs: nodes are read directly. */
export class NoCoverage extends Coverage {
    override track<T>(value: T): T {
        return value;
    }
    override asText(): void {
        /* nothing to record */
    }
}
