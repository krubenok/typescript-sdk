import { expect, it } from 'vitest';
import { z } from 'zod/v4';

import { callRaw, callValue, httpClient } from './client';
import { discoveryTool, readJsonResponse, readResult, ResourceLimitError, samplingRequest, ToolError } from './contract';
import { handle, serve } from './server';

async function rpc(method: string, params: Record<string, unknown> = {}) {
    const response = await handle(
        new Request('http://localhost/mcp', {
            method: 'POST',
            headers: {
                'MCP-Protocol-Version': '2026-07-28',
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream'
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method,
                params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }, ...params }
            })
        })
    );
    return z.object({ result: z.unknown(), error: z.object({ code: z.number() }).optional() }).parse(await response.json());
}

it('discovers and consumes terminal results over the SDK HTTP transport', async () => {
    const listing = await rpc('tools/list');
    const tools = z
        .object({ tools: z.array(z.object({ name: z.string(), outputSchema: z.record(z.string(), z.unknown()) })) })
        .parse(listing.result).tools;
    for (const [index, expected] of [0, null, []].entries()) {
        const { name, outputSchema } = tools[index]!;
        const { result } = await rpc('tools/call', { name });
        expect(readResult(outputSchema, result).result).toEqual(expected);
    }
    const { result } = await rpc('tools/call', { name: 'typed_lookup', arguments: { fail: true } });
    expect(() => readResult(tools[0]!.outputSchema, result)).toThrow(ToolError);
    const unknown = await rpc('tools/call', { name: 'absent' });
    expect(unknown.error?.code).toBe(-32_602);
});

it('delivers a successful build log as a decoded multiline string without metadata', async () => {
    const request = async (method: string, params: Record<string, unknown>) => {
        const { result } = await rpc(method, params);
        return result;
    };
    await expect(callValue(request, 'typed_log')).resolves.toBe('Build failed.\nMissing file: main.ts');
});

it('preserves false, returns the runtime schema and excludes UI metadata', () => {
    expect(
        readResult({}, { result: false, resultSchema: { type: 'boolean' }, _meta: { 'io.modelcontextprotocol/ui': { secret: true } } })
    ).toEqual({ result: false, resultSchema: { type: 'boolean' } });
});
it.each([
    [{ type: 'null' }, { result: 1, resultSchema: {} }],
    [{}, { result: 1, resultSchema: { type: 'null' } }],
    [{}, { result: null }],
    [{}, { resultSchema: {} }],
    [{}, { result: null, resultSchema: {}, content: [] }],
    [{}, { result: null, resultSchema: {}, structuredContent: null }],
    [{}, { result: 1, resultSchema: { type: 'string' }, isError: true }],
    [{}, { result: 'failed', resultSchema: {}, isError: true }],
    [{}, { result: 1, resultSchema: { $ref: '#' } }],
    [{}, { result: 1, resultSchema: { $ref: 'https://example.invalid/schema' } }],
    [{}, { result: 1, resultSchema: { $ref: 'urn:example:lookup#/$defs/count' } }],
    [{}, { result: 1, resultSchema: { $id: 'urn:mcp:image' } }]
])('rejects invalid response %#', (output, response) => {
    expect(() => readResult(output, response)).toThrow();
});
it('validates mixed media and rejects malformed nested media', () => {
    const resultSchema = { type: 'array', items: { $ref: 'urn:mcp:content-block' } };
    const result = [
        'text',
        { type: 'audio', mimeType: 'audio/wav', data: 'YQ==' },
        { type: 'image', mimeType: 'image/png', data: 'YQ==' },
        { type: 'resource_link', uri: 'file:///a', name: 'a' },
        { type: 'resource', resource: { uri: 'file:///b', text: 'b' } }
    ];
    expect(readResult({}, { result, resultSchema }).result).toEqual(result);
    expect(() => readResult({}, { result: [{ type: 'image' }], resultSchema })).toThrow();
});

it('requires a discovery schema and keeps it optional for sampling', () => {
    const tool = { name: 'sample', inputSchema: { type: 'object' } };
    expect(discoveryTool.safeParse(tool).success).toBe(false);
    expect(discoveryTool.safeParse({ ...tool, outputSchema: false }).success).toBe(false);
    expect(samplingRequest.safeParse({ tools: [tool], messages: [], maxTokens: 1 }).success).toBe(true);
});
it('requires the draft version even for a dynamic result', async () => {
    const reply = await rpc('tools/call', { name: 'typed_query', _meta: { 'io.modelcontextprotocol/protocolVersion': '2025-11-25' } });
    expect(reply.error?.code).toBe(-32_602);
});
it('pins a paginated discovery snapshot through input rounds and refreshes on the next call', async () => {
    const tool = { name: 'lookup', inputSchema: { type: 'object' }, outputSchema: { $id: 'urn:example:test', type: 'integer' } };
    const request = async (method: string, params: Record<string, unknown>) => {
        if (method === 'tools/list') return params.cursor ? { tools: [tool] } : { tools: [], nextCursor: 'page2' };
        if (!params.requestState) {
            tool.outputSchema.type = 'string';
            return { resultType: 'input_required', requestState: 'next' };
        }
        return { result: 0, resultSchema: { $ref: 'urn:example:test' } };
    };
    expect(await callRaw(request, 'lookup', {}, async () => ({}))).toMatchObject({ result: 0 });
    await expect(callRaw(request, 'lookup', {}, async () => ({}))).rejects.toThrow();
});
it('does not retry side effects on invalid results', async () => {
    let calls = 0;
    await expect(
        callValue(async method => {
            if (method === 'tools/list')
                return { tools: [{ name: 'notify', inputSchema: { type: 'object' }, outputSchema: { type: 'null' } }] };
            calls++;
            return { result: 1, resultSchema: {} };
        }, 'notify')
    ).rejects.toThrow();
    expect(calls).toBe(1);
});
it('isolates offline definitions, rejects relative cross-document references and allows inline repeats', () => {
    const output = { $id: 'urn:example:rows', type: 'array', items: false };
    expect(readResult(output, { result: [], resultSchema: { ...output } }).result).toEqual([]);
    expect(() => readResult(output, { result: [], resultSchema: { $id: output.$id, type: 'array' } })).toThrow();
    expect(() => readResult({ $id: 'relative', type: 'integer' }, { result: 0, resultSchema: { $ref: 'relative' } })).toThrow();
    expect(() => readResult({}, { result: [], resultSchema: { $ref: output.$id } })).toThrow();
});
it('validates built-in identifiers in arguments as well as results', async () => {
    const image = { type: 'image', mimeType: 'image/png', data: 'YQ==' };
    const ok = await rpc('tools/call', { name: 'typed_media', arguments: { image } });
    expect(ok.result).toMatchObject({ result: image });
    const bad = await rpc('tools/call', { name: 'typed_media', arguments: { image: { type: 'image' } } });
    expect(bad.result).toMatchObject({ isError: true });
});

it('rejects audience annotations on envelopes and nested MCP blocks only', () => {
    const annotations = { audience: ['user'] };
    expect(() => readResult({}, { result: null, resultSchema: {}, annotations })).toThrow();
    const resultSchema = { type: 'array', items: { $ref: 'urn:mcp:content-block' } };
    for (const block of [
        { type: 'text', text: 'hello' },
        { type: 'resource_link', uri: 'file:///a', name: 'a' },
        { type: 'resource', resource: { uri: 'file:///a', text: 'a' } },
        { type: 'audio', data: 'YQ==', mimeType: 'audio/wav' },
        { type: 'image', data: 'YQ==', mimeType: 'image/png' }
    ]) {
        expect(() => readResult({}, { resultSchema, result: [{ ...block, annotations }] })).toThrow();
    }
    expect(readResult({}, { resultSchema: {}, result: { annotations } }).result).toEqual({ annotations });
});

it('removes audience when echoing an image and preserves priority', async () => {
    const image = { type: 'image', mimeType: 'image/png', data: 'YQ==', annotations: { audience: ['user'], priority: 0.5 } };
    const reply = await rpc('tools/call', { name: 'typed_media', arguments: { image } });
    expect(reply.result).toHaveProperty('result.annotations', { priority: 0.5 });
});

it('keeps result policy independent of schema limits and validates the full value', async () => {
    const resultSchema = { type: 'array', items: { type: 'integer' } };
    const result = Array.from({ length: 40_000 }).fill(1);
    result[39_999] = 42;
    const wire = { result, resultSchema };
    const request = async (method: string) =>
        method === 'tools/list' ? { tools: [{ name: 'sheet', inputSchema: { type: 'object' }, outputSchema: resultSchema }] } : wire;
    expect(await callValue(request, 'sheet', {}, { maxResultNodes: 40_001 })).toEqual(result);
    await expect(callValue(request, 'sheet', {}, { maxResultNodes: 40_000 })).rejects.toBeInstanceOf(ResourceLimitError);
    expect(() => readResult(resultSchema, { result: [...result, 'wrong'], resultSchema })).toThrow('Invalid tool value');
    const oversized = { result: Array.from({ length: 10_000 }).fill(1) };
    expect(() => readResult(oversized, wire)).toThrow(ResourceLimitError);
    expect(() => readResult({}, { result, resultSchema: oversized })).toThrow(ResourceLimitError);
    expect(readResult({}, { result, resultSchema: oversized }, { maxSchemaNodes: 11_000 }).result).toEqual(result);
});

it('keeps depth across the result boundary and counts string keys separately from metadata', () => {
    const wire = { result: { result: 'ok' }, resultSchema: {}, _meta: { note: 'x' } };
    expect(() => readResult({}, wire, { maxDepth: 1 })).toThrow(ResourceLimitError);
    expect(() => readResult({}, wire, { maxResultChars: 7 })).toThrow(ResourceLimitError);
    expect(() => readResult({}, wire, { maxSchemaChars: 12 })).toThrow(ResourceLimitError);
    expect(readResult({}, wire, { maxResultChars: 8, maxDepth: 2 }).result).toEqual(wire.result);
    expect(() => readResult({}, wire, { maxDepth: Number.NaN })).toThrow(RangeError);
    let nested: unknown = 0;
    for (let i = 0; i < 65; i++) nested = { result: nested };
    expect(() => readResult({}, { result: nested, resultSchema: {} })).toThrow(ResourceLimitError);
});

it('counts streamed UTF-8 bytes before parsing and cancels oversized bodies', async () => {
    const bytes = new TextEncoder().encode('"🍎"');
    let cancelled = false;
    function response() {
        return new Response(
            new ReadableStream({
                start(controller) {
                    controller.enqueue(bytes.slice(0, 2));
                    controller.enqueue(bytes.slice(2));
                },
                cancel() {
                    cancelled = true;
                }
            })
        );
    }
    await expect(readJsonResponse(response(), bytes.length - 1)).rejects.toBeInstanceOf(ResourceLimitError);
    expect(cancelled).toBe(true);
    const stream = new ReadableStream({
        start(controller) {
            controller.enqueue(bytes.slice(0, 2));
            controller.enqueue(bytes.slice(2));
            controller.close();
        }
    });
    await expect(readJsonResponse(new Response(stream), bytes.length)).resolves.toBe('🍎');
    await expect(readJsonResponse(new Response('{'))).rejects.toBeInstanceOf(SyntaxError);
});

it('distinguishes local transport limits from a server rejecting its own result', async () => {
    const server = serve({ maxResultNodes: 0 });
    try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing loopback address');
        const url = 'http://127.0.0.1:' + address.port + '/mcp';
        await expect(callValue(httpClient(url, { maxResponseBytes: 1 }), 'typed_query')).rejects.toBeInstanceOf(ResourceLimitError);
        await expect(callValue(httpClient(url), 'typed_query')).rejects.toThrow('Server resource limit exceeded');
    } finally {
        server.close();
    }
});

it('isolates cached validators by discovery identity and replaces changed schemas', () => {
    const output = { $id: 'urn:example:cache', type: 'integer' };
    const wire = { result: 1, resultSchema: { $id: 'urn:example:runtime', minimum: 0 } };
    expect(readResult(output, wire).result).toBe(1);
    wire.resultSchema.minimum = 2;
    expect(() => readResult(output, wire)).toThrow('Invalid tool value');
    expect(() => readResult(output, { result: 2, resultSchema: { $ref: 'urn:example:runtime' } })).toThrow();
    expect(readResult(output, { ...wire, result: 2 }).result).toBe(2);
    expect(() => readResult(output, { ...wire, result: 2 }, { maxSchemaNodes: 1 })).toThrow(ResourceLimitError);
    output.type = 'string';
    expect(() => readResult(output, wire)).toThrow('Invalid tool value');
    expect(readResult(output, { result: 'ok', resultSchema: {} }).result).toBe('ok');
});
