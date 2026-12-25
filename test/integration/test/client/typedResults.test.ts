import { Client, InMemoryResponseCacheStore, StreamableHTTPClientTransport, ToolError } from '@modelcontextprotocol/client';
import { isJsonContentType } from '@modelcontextprotocol/core-internal';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod/v4';

async function connect(
    enabled: boolean,
    legacy = false,
    rewrite?: (method: string, result: Record<string, unknown>) => void,
    responseCacheStore?: InMemoryResponseCacheStore,
    cachePartition?: string
) {
    const calls = vi.fn();
    const endpoint = createMcpHandler(
        () => {
            const server = new McpServer({ name: 'example', version: '1' });
            server.registerValueTool('rows', { outputSchema: z.array(z.number()) }, () => {
                calls();
                return [1, 2];
            });
            server.registerTool('info', { outputSchema: z.boolean() }, () => ({
                content: [{ type: 'text', text: 'no' }],
                structuredContent: false,
                _meta: { private: 'secret' }
            }));
            server.registerValueTool('broken', { outputSchema: z.null() }, () => {
                calls();
                throw new Error('Invalid id');
            });
            return server;
        },
        { experimentalTypedResults: enabled }
    );
    const client = new Client(
        { name: 'test', version: '1' },
        {
            experimentalTypedResults: true,
            responseCacheStore,
            cachePartition,
            ...(legacy ? { versionNegotiation: { mode: 'legacy' as const } } : {})
        }
    );
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
        fetch: async (url, init) => {
            const request = new Request(url, init);
            const response = await endpoint.fetch(request);
            if (!rewrite || !isJsonContentType(response.headers.get('content-type'))) return response;
            const body = (await response.json()) as { result?: Record<string, unknown> };
            if (body.result) rewrite(request.headers.get('mcp-method') ?? '', body.result);
            return Response.json(body, { status: response.status, headers: response.headers });
        }
    });
    await client.connect(transport);
    return {
        client,
        calls,
        close: async () => {
            await client.close();
            await endpoint.close();
        }
    };
}

it('negotiates typed HTTP, separates metadata, preserves callTool and never replays failures', async () => {
    const { client, calls, close } = await connect(true);
    onTestFinished(close);
    expect(client.getNegotiatedProtocolVersion()).toBe('draft-sep-3676');
    await expect(client.callToolValue({ name: 'rows' })).resolves.toEqual([1, 2]);
    await expect(client.callToolValue({ name: 'info' })).resolves.toBe(false);
    await expect(client.callToolTyped({ name: 'info' })).resolves.toMatchObject({
        resultType: 'complete',
        result: false,
        resultSchema: { type: 'boolean' },
        _meta: { private: 'secret' }
    });
    await expect(client.callTool({ name: 'info' })).resolves.toMatchObject({
        structuredContent: false,
        content: [{ type: 'text', text: 'false' }]
    });
    await expect(client.callToolValue({ name: 'broken' })).rejects.toBeInstanceOf(ToolError);
    expect(calls).toHaveBeenCalledTimes(2);
});

it.each([false, true])('supports earlier servers (force legacy = %s)', async legacy => {
    const { client, calls, close } = await connect(false, legacy);
    onTestFinished(close);
    expect(client.getNegotiatedProtocolVersion()).toBe(legacy ? '2025-11-25' : '2026-07-28');
    await expect(client.callToolTyped({ name: 'rows' })).rejects.toThrow('not negotiated');
    await expect(client.callToolValue({ name: 'rows' })).resolves.toEqual(legacy ? { result: [1, 2] } : [1, 2]);
    expect(calls).toHaveBeenCalledTimes(1);
});

it.each([
    { resultSchema: { type: 'string' } },
    { result: 'invalid', resultSchema: { type: 'string' } },
    { content: [] },
    { structuredContent: {} }
])('rejects malformed responses without replaying the call %j', async patch => {
    const { client, calls, close } = await connect(true, false, (method, reply) => {
        if (method === 'tools/call') Object.assign(reply, patch);
    });
    onTestFinished(close);
    await expect(client.callToolValue({ name: 'rows' })).rejects.toThrow();
    expect(calls).toHaveBeenCalledTimes(1);
});

it('rejects missing draft schemas before dispatch', async () => {
    const { client, calls, close } = await connect(true, false, (method, reply) => {
        if (method === 'tools/list') reply.tools = [{ name: 'rows', inputSchema: { type: 'object' } }];
    });
    onTestFinished(close);
    await expect(client.callToolValue({ name: 'rows' })).rejects.toThrow('outputSchema');
    expect(calls).not.toHaveBeenCalled();
});

it('keeps rendering schema available without leaking metadata, and blocks generic calls before dispatch', async () => {
    const { client, calls, close } = await connect(true);
    onTestFinished(close);
    await expect(client.callToolValueWithSchema({ name: 'info' })).resolves.toEqual({
        result: false,
        resultSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'boolean' }
    });
    await expect(client.request({ method: 'tools/call', params: { name: 'rows' } })).rejects.toThrow('callToolValue');
    await expect(client.request({ method: 'tools/call', params: { name: 'rows' } }, z.unknown())).rejects.toThrow('callToolValue');
    expect(calls).not.toHaveBeenCalled();
});

it('pins a provided definition before any asynchronous work, then validates a fresh invocation independently', async () => {
    const { client, calls, close } = await connect(true);
    onTestFinished(close);
    const { tools } = await client.listTools();
    const toolDefinition = tools.find(tool => tool.name === 'rows')!;
    const pending = client.callToolValue({ name: 'rows' }, { toolDefinition });
    toolDefinition.outputSchema = { type: 'string' };
    await expect(pending).resolves.toEqual([1, 2]);
    await expect(client.callToolValue({ name: 'rows' }, { toolDefinition })).rejects.toThrow('Invalid tool value');
    expect(calls).toHaveBeenCalledTimes(2);
});

it('rejects invalid references before a side effect, including in arguments', async () => {
    const { client, calls, close } = await connect(true);
    onTestFinished(close);
    const { tools } = await client.listTools();
    const rows = tools.find(tool => tool.name === 'rows')!;
    const bad = { $ref: 'https://example.invalid/schema' };
    for (const toolDefinition of [
        { ...rows, outputSchema: bad },
        { ...rows, inputSchema: { ...rows.inputSchema, properties: { x: bad } } }
    ]) {
        await expect(client.callToolValue({ name: 'rows' }, { toolDefinition })).rejects.toThrow();
    }
    expect(calls).not.toHaveBeenCalled();
});

it('isolates discovery across revisions and authorization contexts even when the same server marks tools public', async () => {
    const store = new InMemoryResponseCacheStore();
    const seen: string[] = [];
    for (const [typed, principal] of [
        [false, 'released'],
        [true, 'a'],
        [true, 'b']
    ] as const) {
        const { client, close } = await connect(
            typed,
            false,
            (method, reply) => {
                if (method !== 'tools/list') return;
                seen.push(principal);
                reply.ttlMs = 60_000;
                reply.cacheScope = 'public';
                reply.tools = [{ name: principal, inputSchema: { type: 'object' }, outputSchema: { type: 'string' } }];
            },
            store,
            principal
        );
        onTestFinished(close);
        const { tools } = await client.listTools();
        expect(tools.map(tool => tool.name)).toEqual([principal]);
    }
    expect(seen).toEqual(['released', 'a', 'b']);
});
