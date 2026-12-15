import { isDeepStrictEqual } from 'node:util';

import { Ajv2020 } from 'ajv/dist/2020.js';
import { z } from 'zod/v4';

const schema = z.record(z.string(), z.unknown());
const envelope = z
    .looseObject({
        result: z.json(),
        resultSchema: schema,
        resultType: z.literal('complete').optional(),
        isError: z.boolean().optional(),
        _meta: schema.optional()
    })
    .refine(value => !('content' in value || 'structuredContent' in value));

type Schema = z.infer<typeof schema>;
const string = { type: 'string' };
function block(type: string, fields: Schema): Schema {
    return { type: 'object', required: ['type', ...Object.keys(fields)], properties: { type: { const: type }, ...fields } };
}
const resource = {
    type: 'object',
    required: ['uri'],
    properties: { uri: string, text: string, blob: string },
    oneOf: [{ required: ['text'] }, { required: ['blob'] }]
};
const builtins = {
    image: block('image', { data: string, mimeType: string }),
    audio: block('audio', { data: string, mimeType: string }),
    'resource-link': block('resource_link', { uri: string, name: string }),
    'embedded-resource': block('resource', { resource })
};

function registry(): Ajv2020 {
    // Never share server-controlled IDs across tools or calls.
    const ajv = new Ajv2020({ strict: false });
    for (const [name, definition] of Object.entries(builtins)) ajv.addSchema(definition, 'urn:mcp:' + name);
    ajv.addSchema(
        { anyOf: [string, block('text', { text: string }), ...Object.keys(builtins).map(name => ({ $ref: 'urn:mcp:' + name }))] },
        'urn:mcp:content-block'
    );
    return ajv;
}

export class ToolError extends Error {}

function validate(ajv: Ajv2020, definition: Schema, value: unknown): void {
    if (definition.$ref === '#' || definition.$async !== undefined || !ajv.validate(definition, value)) {
        throw new Error('Invalid tool value: ' + ajv.errorsText());
    }
}

// Both the producer and consumer use the same validation boundary.
export function readResult(outputSchema: Schema, wire: unknown): { result: z.infer<typeof envelope>['result']; resultSchema: Schema } {
    const { result, resultSchema, isError } = envelope.parse(wire);
    if (isError) {
        if (typeof result !== 'string' || resultSchema.type !== 'string' || Object.keys(resultSchema).length !== 1)
            throw new Error('Malformed tool error');
        throw new ToolError(result);
    }
    const ajv = registry();
    validate(ajv, schema.parse(outputSchema), result);
    // AJV rejects registering an ID twice, even for an inline repeat.
    if (!isDeepStrictEqual(outputSchema, resultSchema)) validate(ajv, resultSchema, result);
    return { result, resultSchema };
}

export const tools = [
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
    { name: 'typed_query', inputSchema: { type: 'object' }, outputSchema: {} }
];

export function call(name: string, args: unknown): z.infer<typeof envelope> {
    const tool = tools.find(t => t.name === name);
    if (!tool) throw new RangeError('Unknown tool');
    if (
        !registry().validate(tool.inputSchema, args) ||
        (name === 'typed_lookup' && z.object({ fail: z.literal(true) }).safeParse(args).success)
    ) {
        return { resultType: 'complete', isError: true, result: 'Lookup rejected', resultSchema: string };
    }
    const value =
        name === 'typed_notify'
            ? { result: null, resultSchema: tool.outputSchema }
            : name === 'typed_query'
              ? { result: [], resultSchema: { type: 'array', items: { type: 'integer' } } }
              : { result: 0, resultSchema: { $ref: 'urn:example:lookup#/$defs/count' } };
    return { resultType: 'complete', ...readResult(tool.outputSchema, value) };
}
