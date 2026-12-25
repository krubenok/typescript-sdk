import { CreateMessageRequestParamsSchema, ImageContentSchema, ToolSchema } from '@modelcontextprotocol/core-internal';
import { z } from 'zod/v4';

import type { CallToolResult } from '../../../client/src/client/typedResults';
import { limit, readResult, registry } from '../../../client/src/client/typedResults';
import type { ValidationLimits } from '../../../client/src/client/typedResultTypes';
import { ResourceLimitError } from '../../../client/src/client/typedResultTypes';

export type { CallToolResult } from '../../../client/src/client/typedResults';
export { envelope, prepareResult, readResult } from '../../../client/src/client/typedResults';
export type { ValidationLimits } from '../../../client/src/client/typedResultTypes';
export { ResourceLimitError, ToolError } from '../../../client/src/client/typedResultTypes';

const string = { type: 'string' };
const schema = z.record(z.string(), z.unknown());
export const revision = '2026-07-28'; // Draft harness tag only.
export const discoveryTool = ToolSchema.extend({ outputSchema: schema });
export type Tool = z.infer<typeof discoveryTool>;
export const samplingTool = discoveryTool.extend({ outputSchema: schema.optional() });
export type SamplingTool = z.infer<typeof samplingTool>;
export const samplingRequest = CreateMessageRequestParamsSchema.extend({ tools: z.array(samplingTool).optional() });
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

export function call(name: string, args: unknown, limits: ValidationLimits = {}): CallToolResult {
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
