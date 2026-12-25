import {
    AudioContentSchema,
    EmbeddedResourceSchema,
    ImageContentSchema,
    ResourceLinkSchema,
    TextContentSchema
} from '@modelcontextprotocol/core-internal';
// eslint-disable-next-line import/no-extraneous-dependencies -- tsdown bundles Ajv in the lazy draft validator chunk.
import { Ajv2020 } from 'ajv/dist/2020.js';
import { z } from 'zod/v4';

import type { ValidationLimits } from './typedResultTypes';
import { ResourceLimitError, ToolError } from './typedResultTypes';

// Compare JSON schemas without depending on Node builtins or property order.
export function isDeepStrictEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return (
        keys.length === Object.keys(b).length &&
        keys.every(key => Object.hasOwn(b, key) && isDeepStrictEqual(Reflect.get(a, key), Reflect.get(b, key)))
    );
}

const schema = z.record(z.string(), z.unknown());
export const envelope = z
    .looseObject({
        annotations: z.looseObject({ audience: z.never().optional() }).optional(),
        result: z.json(),
        resultSchema: schema,
        resultType: z.literal('complete').optional(),
        isError: z.boolean().optional(),
        _meta: schema.optional()
    })
    .refine(value => !('content' in value || 'structuredContent' in value));

type Schema = z.infer<typeof schema>;
const string = { type: 'string' };
export type CallToolResult = z.infer<typeof envelope>;

// Generate offline definitions from the SDK content types. No remote loader.
const builtins = {
    image: ImageContentSchema,
    audio: AudioContentSchema,
    'resource-link': ResourceLinkSchema,
    'embedded-resource': EmbeddedResourceSchema
};

export function registry(context: 'input' | 'result' = 'result'): Ajv2020 {
    const content = (type: z.ZodType) => {
        const base = z.toJSONSchema(type, { unrepresentable: 'any', io: 'input' });
        return context === 'input' ? base : { allOf: [base, { properties: { annotations: { properties: { audience: false } } } }] };
    };
    const ajv = new Ajv2020({ strict: false, addUsedSchema: false, ownProperties: true, validateFormats: false });
    for (const [key, type] of Object.entries(builtins)) ajv.addSchema(content(type), 'urn:mcp:' + key);
    ajv.addSchema(
        { anyOf: [string, content(TextContentSchema), ...Object.keys(builtins).map(key => ({ $ref: 'urn:mcp:' + key }))] },
        'urn:mcp:content-block'
    );
    return ajv;
}

export function limit(value: number | undefined, fallback: number): number {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Expected a non-negative safe integer limit');
    return value;
}

function budget(label: string, nodes: number, chars: number) {
    return { label, nodes, chars, count: 0, length: 0 };
}

// Check depth before recursive parsing. Each schema document gets its own
// budget. The response schema shares its budget with metadata and extensions.
function checkBudget(value: unknown, limits: ValidationLimits, envelopeRoot = false): void {
    const depthLimit = limit(limits.maxDepth, 64);
    const schemaBudget = budget('schema or envelope', limit(limits.maxSchemaNodes, 10_000), limit(limits.maxSchemaChars, 4_000_000));
    const resultBudget = budget('result', limit(limits.maxResultNodes, Infinity), limit(limits.maxResultChars, Infinity));
    function visit(item: unknown, depth: number, current: typeof schemaBudget, keyLength = 0): void {
        if (depth > depthLimit) throw new ResourceLimitError('JSON depth', depthLimit);
        if (++current.count > current.nodes) throw new ResourceLimitError(current.label + ' nodes', current.nodes);
        current.length += keyLength + (typeof item === 'string' ? item.length : 0);
        if (current.length > current.chars) throw new ResourceLimitError(current.label + ' characters', current.chars);
        if (!item || typeof item !== 'object') return;
        if (Array.isArray(item)) {
            for (const child of item) visit(child, depth + 1, current);
            return;
        }
        for (const key in item) {
            if (!Object.hasOwn(item, key)) continue;
            const child = (item as Record<string, unknown>)[key];
            if (envelopeRoot && depth === 0 && key === 'result') visit(child, depth + 1, resultBudget);
            else visit(child, depth + 1, current, key.length);
        }
    }
    visit(value, 0, schemaBudget);
}

// One entry per live discovery object, with one replaceable runtime schema.
// Never register a response identifier in the discovery registry.
function compile(definition: Schema, advertised?: Schema) {
    if (definition.$ref === '#' || definition.$async !== undefined) throw new Error('Invalid tool value: unsupported schema');
    const ajv = registry();
    if (advertised && typeof advertised.$id === 'string' && URL.canParse(advertised.$id)) ajv.addSchema(advertised);
    if (typeof definition.$id === 'string') {
        if (definition.$id === advertised?.$id) throw new Error('Conflicting schema identifier');
        if (advertised || URL.canParse(definition.$id)) ajv.addSchema(definition);
    }
    const validate = ajv.compile(definition);
    return (value: unknown) => {
        if (!validate(value)) throw new Error('Invalid tool value: ' + ajv.errorsText(validate.errors));
    };
}

function prepare(output: Schema) {
    const definition = structuredClone(output);
    const validate = compile(definition);
    let last: { schema: Schema; check: ReturnType<typeof compile> } | undefined;
    return {
        definition,
        check(value: unknown, runtime: Schema) {
            validate(value);
            if (isDeepStrictEqual(definition, runtime)) return;
            if (!last || !isDeepStrictEqual(last.schema, runtime)) {
                const snapshot = structuredClone(runtime);
                last = { schema: snapshot, check: compile(snapshot, definition) };
            }
            last.check(value);
        }
    };
}

const validators = new WeakMap<Schema, ReturnType<typeof prepare>>();

function validatorFor(output: Schema, limits: ValidationLimits) {
    checkBudget(output, limits);
    const existing = validators.get(output);
    if (existing && isDeepStrictEqual(existing.definition, output)) return existing.check;
    schema.parse(output);
    const entry = prepare(output);
    validators.set(output, entry);
    return entry.check;
}

export function prepareResult(output: Schema, limits: ValidationLimits = {}): void {
    validatorFor(output, limits);
}

// Both the producer and consumer use the same validation boundary.
export function parseToolResult(outputSchema: Schema, wire: unknown, limits: ValidationLimits = {}): CallToolResult {
    checkBudget(wire, limits, true);
    const parsed = envelope.parse(wire);
    const { result, resultSchema, isError } = parsed;
    if (isError) {
        if (typeof result !== 'string' || resultSchema.type !== 'string' || Object.keys(resultSchema).length !== 1)
            throw new Error('Malformed tool error');
        return parsed;
    }
    validatorFor(outputSchema, limits)(result, resultSchema);
    return parsed;
}

export function readResult(outputSchema: Schema, wire: unknown, limits?: ValidationLimits) {
    const { result, resultSchema, isError } = parseToolResult(outputSchema, wire, limits);
    if (isError) throw new ToolError(String(result));
    return { result, resultSchema };
}
