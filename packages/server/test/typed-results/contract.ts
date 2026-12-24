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

// Bound JSON work before recursive parsing or compiling untrusted schemas.
function checkBudget(value: unknown, envelopeRoot = false, depth = 0, budget?: { nodes: number; chars: number }): void {
    budget ??= { nodes: 10_000, chars: 4_000_000 };
    if (depth > 64 || --budget.nodes < 0) throw new Error('Tool data too complex');
    if (typeof value === 'string') budget.chars -= value.length;
    if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
            budget.chars -= key.length;
            // A flat worksheet can have more than 10,000 scalar fields. Only the
            // envelope's result gets its own node allowance. Depth and text limits still span the message.
            if (envelopeRoot && key === 'result') {
                const data = { nodes: 32_768, chars: budget.chars };
                checkBudget(child, false, depth + 1, data);
                budget.chars = data.chars;
            } else {
                checkBudget(child, false, depth + 1, budget);
            }
        }
    }
    if (budget.chars < 0) throw new Error('Tool data too large');
}

function validate(ajv: Ajv2020, definition: Schema, value: unknown): void {
    if (definition.$ref === '#' || definition.$async !== undefined || !ajv.validate(definition, value)) {
        throw new Error('Invalid tool value: ' + ajv.errorsText());
    }
}

// Both the producer and consumer use the same validation boundary.
export function readResult(outputSchema: Schema, wire: unknown): { result: z.infer<typeof envelope>['result']; resultSchema: Schema } {
    checkBudget(wire, true);
    const { result, resultSchema, isError } = envelope.parse(wire);
    if (isError) {
        if (typeof result !== 'string' || resultSchema.type !== 'string' || Object.keys(resultSchema).length !== 1)
            throw new Error('Malformed tool error');
        throw new ToolError(result);
    }
    const ajv = registry();
    checkBudget(outputSchema);
    schema.parse(outputSchema);
    // Only absolute discovery IDs can name a separate schema document.
    const id = outputSchema.$id;
    const absolute = typeof id === 'string' && URL.canParse(id);
    if (absolute) ajv.addSchema(outputSchema);
    validate(ajv, outputSchema, result);
    // An identical inline repeat does not introduce a second binding.
    if (!isDeepStrictEqual(outputSchema, resultSchema)) {
        const runtime = absolute ? ajv : registry();
        if (typeof resultSchema.$id === 'string') {
            if (resultSchema.$id === id) throw new Error('Conflicting schema identifier');
            runtime.addSchema(resultSchema);
        }
        validate(runtime, resultSchema, result);
    }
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
    {
        name: 'typed_media',
        inputSchema: { type: 'object', properties: { image: { $ref: 'urn:mcp:image' } }, required: ['image'] },
        outputSchema: { $ref: 'urn:mcp:image' }
    }
];

export function call(name: string, args: unknown): z.infer<typeof envelope> {
    const tool = tools.find(t => t.name === name);
    if (!tool) throw new RangeError('Unknown tool');
    if (
        !registry('input').validate(tool.inputSchema, args) ||
        (name === 'typed_lookup' && z.object({ fail: z.literal(true) }).safeParse(args).success)
    ) {
        return { resultType: 'complete', isError: true, result: 'Tool arguments rejected', resultSchema: string };
    }
    const value =
        name === 'typed_media'
            ? { result: echoImage(args), resultSchema: tool.outputSchema }
            : name === 'typed_notify'
              ? { result: null, resultSchema: tool.outputSchema }
              : name === 'typed_query'
                ? {
                      result: [],
                      resultSchema: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } }
                  }
                : { result: 0, resultSchema: { $ref: 'urn:example:lookup#/$defs/count' } };
    return { resultType: 'complete', ...readResult(tool.outputSchema, value) };
}

function echoImage(args: unknown) {
    const { image } = z.object({ image: ImageContentSchema }).parse(args);
    delete image.annotations?.audience;
    return image;
}
