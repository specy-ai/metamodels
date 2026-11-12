/**
 * JSON Schema validation of a document read as JSON or YAML, before it is
 * printed to DSL. The schema catches the structural mistakes a hand-written or
 * generated document can make (a missing name, a priority outside MoSCoW, a
 * populations entry without an entity) with a path into the document; the DSL
 * parser that follows catches the rest.
 */
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import type { Diagnostic } from './codec.js';

const compiled = new Map<string, ValidateFunction>();
let ajv: Ajv2020 | undefined;

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt\s](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

/**
 * `format: date-time` (RFC 3339, an offset required), the rule of ajv-formats'
 * full mode, without the dependency: the generation document's instants use it,
 * and strict Ajv refuses a schema whose format it does not know.
 */
export function isDateTime(s: string): boolean {
    const m = DATE_TIME.exec(s);
    if (!m) return false;
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    if (month < 1 || month > 12 || day < 1 || day > (month === 2 && !leap ? 28 : DAYS[month - 1])) return false;
    const offset = m[7] === undefined ? 0 : (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
    if (m[7] !== undefined && (Number(m[8]) > 23 || Number(m[9]) > 59)) return false;
    if (hour > 23 || minute > 59 || second > 60) return false;
    // a leap second falls at 23:59:60 UTC
    return second < 60 || (((hour * 60 + minute - offset) % 1440) + 1440) % 1440 === 1439;
}

function ajvOnce(): Ajv2020 {
    // strict schemas, but `required` is allowed inside oneOf/anyOf branches
    if (!ajv) {
        ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
        ajv.addFormat('date-time', { type: 'string', validate: isDateTime });
    }
    return ajv;
}

export function validateDocument(schema: Record<string, unknown>, doc: unknown): Diagnostic[] {
    const id = typeof schema.$id === 'string' ? schema.$id : JSON.stringify(schema).slice(0, 200);
    let validate = compiled.get(id);
    if (!validate) {
        validate = ajvOnce().compile(schema);
        compiled.set(id, validate);
    }
    if (validate(doc)) return [];
    return (validate.errors ?? []).map(e => ({
        severity: 'error' as const,
        line: 1,
        column: 1,
        message: `${e.instancePath || '/'} ${e.message ?? 'is invalid'}${e.params && 'allowedValues' in e.params ? ` (${(e.params.allowedValues as unknown[]).join(', ')})` : ''}${e.params && 'additionalProperty' in e.params ? `: ${String(e.params.additionalProperty)}` : ''}`,
        code: 'SCHEMA',
        source: 'schema' as const,
    }));
}
