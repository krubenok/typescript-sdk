import { isDeepStrictEqual } from 'node:util';

import {
    AudioContentSchema,
    CreateMessageRequestParamsSchema,
    EmbeddedResourceSchema,
    ImageContentSchema,
    ResourceLinkSchema,
    TextContentSchema,
    ToolSchema
} from '@modelcontextprotocol/core-internal';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { z } from 'zod/v4';

const schema = z.record(z.string(), z.unknown());
export const revision = '2026-07-28'; // Draft harness tag only.
export const discoveryTool = ToolSchema.extend({ outputSchema: schema });
export type Tool = z.infer<typeof discoveryTool>;
export const samplingTool = discoveryTool.extend({ outputSchema: schema.optional() });
export type SamplingTool = z.infer<typeof samplingTool>;
export const samplingRequest = CreateMessageRequestParamsSchema.extend({ tools: z.array(samplingTool).optional() });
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

function registry(context: 'input' | 'result' = 'result'): Ajv2020 {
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

export class ToolError extends Error {}

export class ResourceLimitError extends Error {
    override name = 'ResourceLimitError';
    constructor(limit: string, maximum: number) {
        super(`Local resource limit exceeded: ${limit} (${maximum})`);
    }
}

export interface ValidationLimits {
    maxDepth?: number;
    maxSchemaNodes?: number;
    maxSchemaChars?: number;
    // Optional application policy. The result is independent of the schema budget.
    maxResultNodes?: number;
    maxResultChars?: number;
}

function limit(value: number | undefined, fallback: number): number {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Expected a non-negative safe integer limit');
    return value;
}

// Count decoded bytes even when the response is compressed or has no Content-Length.
export async function readJsonResponse(response: Response, maxResponseBytes?: number): Promise<unknown> {
    const maximum = limit(maxResponseBytes, 16 * 1024 * 1024);
    if (!response.body) throw new SyntaxError('Missing JSON response body');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > maximum) {
                void reader.cancel().catch(() => {});
                throw new ResourceLimitError('response bytes', maximum);
            }
            text += decoder.decode(value, { stream: true });
        }
    } finally {
        reader.releaseLock();
    }
    return JSON.parse(text + decoder.decode());
}

// Check depth before recursive parsing. Each schema document gets its own
// budget. The response schema shares its budget with metadata and extensions.
function checkBudget(value: unknown, limits: ValidationLimits, envelopeRoot = false): void {
    const depthLimit = limit(limits.maxDepth, 64);
    function budget(label: string, nodes: number, chars: number) {
        return { label, nodes, chars, count: 0, length: 0 };
    }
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
export function readResult(
    outputSchema: Schema,
    wire: unknown,
    limits: ValidationLimits = {}
): { result: z.infer<typeof envelope>['result']; resultSchema: Schema } {
    checkBudget(wire, limits, true);
    const { result, resultSchema, isError } = envelope.parse(wire);
    if (isError) {
        if (typeof result !== 'string' || resultSchema.type !== 'string' || Object.keys(resultSchema).length !== 1)
            throw new Error('Malformed tool error');
        throw new ToolError(result);
    }
    validatorFor(outputSchema, limits)(result, resultSchema);
    return { result, resultSchema };
}

export const tools: Tool[] = [
    {
        name: 'typed_lookup',
        inputSchema: { type: 'object', properties: { fail: { type: 'boolean' } } },
        outputSchema: {
            $id: 'urn:example:lookup',
            $defs: { count: { type: 'integer', minimum: 0 } },
            anyOf: [{ $ref: '#/$defs/count' }, { type: 'null' }]
        }
    },
    { name: 'typed_notify', inputSchema: { type: 'object' }, outputSchema: { type: 'null' } },
    { name: 'typed_query', inputSchema: { type: 'object' }, outputSchema: {} },
    { name: 'typed_log', inputSchema: { type: 'object' }, outputSchema: string },
    {
        name: 'typed_media',
        inputSchema: { type: 'object', properties: { image: { $ref: 'urn:mcp:image' } }, required: ['image'] },
        outputSchema: { $ref: 'urn:mcp:image' }
    }
];

export function call(name: string, args: unknown, limits: ValidationLimits = {}): z.infer<typeof envelope> {
    const tool = tools.find(t => t.name === name);
    if (!tool) throw new RangeError('Unknown tool');
    if (
        !registry('input').validate(tool.inputSchema, args) ||
        (name === 'typed_lookup' && z.object({ fail: z.literal(true) }).safeParse(args).success)
    ) {
        return { resultType: 'complete', isError: true, result: 'Tool arguments rejected', resultSchema: string };
    }
    let value;
    switch (name) {
        case 'typed_log': {
            value = { result: 'Build failed.\nMissing file: main.ts', resultSchema: tool.outputSchema };
            break;
        }
        case 'typed_media': {
            value = { result: echoImage(args), resultSchema: tool.outputSchema };
            break;
        }
        case 'typed_notify': {
            value = { result: null, resultSchema: tool.outputSchema };
            break;
        }
        case 'typed_query': {
            value = {
                result: [],
                resultSchema: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } }
            };
            break;
        }
        case 'typed_lookup': {
            value = { result: 0, resultSchema: { $ref: 'urn:example:lookup#/$defs/count' } };
            break;
        }
        default: {
            throw new RangeError('Missing fixture handler');
        }
    }
    return { resultType: 'complete', ...readResult(tool.outputSchema, value, limits) };
}

function echoImage(args: unknown) {
    const { image } = z.object({ image: ImageContentSchema }).parse(args);
    delete image.annotations?.audience;
    return image;
}
