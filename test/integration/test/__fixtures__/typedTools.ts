import { McpServer, inputRequired } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';

const ref = (name: string) => ({ $ref: 'urn:mcp:' + name });
const image = z.object({
    type: z.literal('image'),
    data: z.string(),
    mimeType: z.string(),
    annotations: z.object({ priority: z.number().optional() }).optional()
});

// Public registration only. No JSON-RPC encoding, negotiation or output
// validation lives in the fixture.
export function typedTools(maxResultNodes?: number) {
    const server = new McpServer({ name: 'typed-tools', version: '1.0.0' }, { typedResultLimits: { maxResultNodes } });
    server.registerTypedTool(
        'typed_lookup',
        {
            inputSchema: { type: 'object', properties: { fail: { type: 'boolean' } } },
            outputSchema: {
                $id: 'urn:example:lookup',
                $defs: { count: { type: 'integer', minimum: 0 } },
                anyOf: [{ $ref: '#/$defs/count' }, { type: 'null' }]
            }
        },
        ({ fail }) => {
            if (fail) throw new Error('Tool arguments rejected');
            return { result: 0 };
        }
    );
    server.registerValueTool('typed_notify', { outputSchema: z.null() }, () => null);
    server.registerTypedTool('typed_query', { inputSchema: { type: 'object' }, outputSchema: {} }, () => ({
        result: [],
        resultSchema: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } }
    }));
    server.registerValueTool('typed_log', { outputSchema: z.string() }, () => 'Build failed.\nMissing file: main.ts');
    server.registerTypedTool(
        'typed_media',
        {
            inputSchema: { type: 'object', properties: { image: ref('image') }, required: ['image'] },
            outputSchema: ref('image')
        },
        args => ({ result: image.parse(args.image) })
    );
    server.registerTypedTool(
        'typed_mixed',
        {
            inputSchema: { type: 'object', properties: { items: { type: 'array', items: ref('content-block') } }, required: ['items'] },
            outputSchema: { type: 'array', items: ref('content-block') }
        },
        ({ items }) => ({
            result: items,
            resultSchema:
                Array.isArray(items) && items.length === 0
                    ? { type: 'array', maxItems: 0 }
                    : {
                          type: 'array',
                          prefixItems: [
                              { type: 'string' },
                              ref('audio'),
                              ref('image'),
                              ref('resource-link'),
                              ref('embedded-resource'),
                              ref('content-block')
                          ],
                          minItems: 6,
                          items: false
                      },
            _meta: { 'io.modelcontextprotocol/ui': { private: true } }
        })
    );
    server.registerTypedTool(
        'typed_record',
        {
            inputSchema: { type: 'object' },
            outputSchema: {
                $id: 'urn:example:record',
                type: 'object',
                properties: { enabled: { type: 'boolean' }, audience: { type: 'string' } },
                required: ['enabled', 'audience']
            }
        },
        () => ({
            result: { enabled: false, audience: 'developers' },
            resultSchema: { $ref: 'urn:example:record' }
        })
    );
    server.registerTypedTool('typed_pause', { inputSchema: { type: 'object' }, outputSchema: { type: 'integer' } }, (_args, ctx) =>
        ctx.mcpReq.requestState() === undefined ? inputRequired({ requestState: 'resume' }) : { result: 42 }
    );
    return server;
}
