/**
 * The IRI scheme of a projected domain model (M1). See src/rdf/DESIGN.md.
 *
 *   organization   <base><org>                      https://specy.ai/m/defsquare
 *   subdomain      <base><org>/subdomain/<Name>
 *   context        <base><org>/<ctx>                https://specy.ai/m/defsquare/sched
 *   context ns     <base><org>/<ctx>/               (prefix `sched:`)
 *   definition     <ctx ns><Name>                   sched:CompleteSession
 *   module         <ctx ns>module.<Name>            sched:module.Sessions
 *   member         <parent>.<segment>               sched:Session.maxSeats
 *                  <parent>.op.<key>                sched:Session.op.CompleteSession
 *                  …                                (DESIGN.md lists every segment)
 *
 * <org> is the organization's name lowercased, <ctx> the context's shortname
 * (else its name lowercased). Neither a file path nor a module enters a
 * definition's IRI, so moving files or definitions between modules keeps it.
 *
 * Pinning: `meta { iri = "Session" }` on a definition keeps the IRI it had
 * before a rename; it replaces the element's own segment (its children follow,
 * since their IRIs derive from it). An absolute value (http:, https:, urn:)
 * replaces the whole IRI.
 */

export const DEFAULT_BASE = 'https://specy.ai/m/';

/** The segment that stands for an elided organization or context. */
export const ELIDED = '_';

/** A text (a business-language label, a quoted condition name) as one IRI segment. */
export function slug(text: string): string {
    const s = text
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^A-Za-z0-9_]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return s === '' ? '_' : s;
}

/** A name that is already an identifier stays as is; anything else is slugged. */
export function segment(name: string): string {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : slug(name);
}

export function isAbsolute(value: string): boolean {
    return /^(https?|urn):/i.test(value);
}

/** `parent` + `.` + `own`, unless `pin` replaces `own` (or, absolute, the whole IRI). */
export function child(parent: string, own: string, pin?: string): string {
    if (pin !== undefined) {
        if (isAbsolute(pin)) return pin;
        return `${parent}.${segment(pin)}`;
    }
    return `${parent}.${own}`;
}

export function lowerFirst(s: string): string {
    return s.length === 0 ? s : s[0].toLowerCase() + s.slice(1);
}

export function upperFirst(s: string): string {
    return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}
