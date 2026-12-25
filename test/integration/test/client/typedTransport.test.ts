import path from 'node:path';

import { Client, ResourceLimitError, StreamableHTTPClientTransport, ToolError } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { expect, it, onTestFinished } from 'vitest';

import { typedTools } from '../__fixtures__/typedTools';

const nativeImage = { type: 'image', mimeType: 'image/png', data: 'YQ==' };
const lookup = { name: 'typed_lookup' };
const log = { name: 'typed_log' };

it.each([true, false])(
    'negotiates the public client and server over real stdio (draft enabled = %s)',
    async enabled => {
        const client = new Client({ name: 'stdio', version: '1' }, { experimentalTypedResults: true });
        onTestFinished(() => client.close());
        await client.connect(
            new StdioClientTransport({
                command: process.execPath,
                args: ['--import', 'tsx', 'typedServer.ts', '--stdio', ...(enabled ? [] : ['--released'])],
                cwd: path.resolve(__dirname, '../__fixtures__')
            })
        );
        expect(client.getNegotiatedProtocolVersion()).toBe(enabled ? 'draft-sep-3676' : '2026-07-28');
        await expect(client.callToolValue(log)).resolves.toBe('Build failed.\nMissing file: main.ts');
        await expect(client.callToolValue(lookup)).resolves.toBe(0);
        await expect(client.callToolValue({ ...lookup, arguments: { fail: true } })).rejects.toBeInstanceOf(ToolError);
        if (enabled) {
            await expect(client.callToolTyped({ name: 'typed_query' })).resolves.toMatchObject({
                result: [],
                resultSchema: { items: { required: ['id'] } }
            });
            await expect(client.callToolValue({ name: 'typed_pause' })).resolves.toBe(42);
        }
    },
    30_000
);

it('propagates an exceeded stdio buffer budget to the pending tool call', async () => {
    const client = new Client({ name: 'stdio', version: '1' }, { experimentalTypedResults: true });
    onTestFinished(() => client.close());
    await client.connect(
        new StdioClientTransport({
            command: process.execPath,
            args: ['--import', 'tsx', 'typedServer.ts', '--stdio'],
            cwd: path.resolve(__dirname, '../__fixtures__'),
            maxBufferSize: 16 * 1024
        })
    );
    const { tools } = await client.listTools();
    const toolDefinition = tools.find(tool => tool.name === 'typed_media')!;
    const image = { ...nativeImage, data: 'YWFh'.repeat(5000) };
    await expect(client.callToolValue({ name: toolDefinition.name, arguments: { image } }, { toolDefinition })).rejects.toBeInstanceOf(
        ResourceLimitError
    );
}, 30_000);

async function connect(serverLimit?: number, clientLimit?: number) {
    const endpoint = createMcpHandler(() => typedTools(serverLimit), { experimentalTypedResults: true });
    const client = new Client({ name: 'http', version: '1' }, { experimentalTypedResults: { maxResultNodes: clientLimit } });
    onTestFinished(async () => {
        await client.close();
        await endpoint.close();
    });
    await client.connect(
        new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: (url, init) => endpoint.fetch(new Request(url, init)) })
    );
    return client;
}

it('projects native data, dynamic tuples, resource links and errors over HTTP', async () => {
    const client = await connect();
    await expect(client.callToolValue({ name: 'typed_notify' })).resolves.toBeNull();
    await expect(client.callToolValue({ name: 'typed_record' })).resolves.toEqual({ enabled: false, audience: 'developers' });
    await expect(
        client.callToolValue({
            name: 'typed_media',
            arguments: { image: { ...nativeImage, annotations: { priority: 0.5, audience: ['user'] } } }
        })
    ).resolves.toEqual({ ...nativeImage, annotations: { priority: 0.5 } });
    await expect(client.callToolValue({ name: 'typed_media', arguments: { image: { type: 'image' } } })).rejects.toBeInstanceOf(ToolError);
    await expect(client.callToolValue({ name: 'typed_pause' })).resolves.toBe(42);
    const items = [
        'string',
        { type: 'audio', mimeType: 'audio/wav', data: 'YQ==' },
        nativeImage,
        { type: 'resource_link', uri: 'file:///a', name: 'a' },
        { type: 'resource', resource: { uri: 'file:///b', text: 'b' } },
        { type: 'text', text: 'text' }
    ];
    const call = { name: 'typed_mixed', arguments: { items } };
    await expect(client.callToolValue(call)).resolves.toEqual(items);
    const view = await client.callTool(call);
    expect(view.content.map(block => block.type)).toEqual(['text', 'audio', 'image', 'resource_link', 'resource']);
    expect(JSON.stringify(view.content[0])).not.toContain('YQ==');
    expect(JSON.stringify(view.content)).not.toContain('private');
    await expect(client.callToolValue({ name: 'typed_mixed', arguments: { items: [] } })).resolves.toEqual([]);
});

it('distinguishes server and local resource limits', async () => {
    const remote = await connect(0);
    await expect(remote.callToolValue(lookup)).rejects.toThrow('Server resource limit exceeded');
    const local = await connect(undefined, 0);
    await expect(local.callToolValue(lookup)).rejects.toBeInstanceOf(ResourceLimitError);
});
it.each(['application/json', 'text/event-stream'])('rejects oversized %s promptly without retries or truncation', async type => {
    const endpoint = createMcpHandler(() => typedTools(), { experimentalTypedResults: true });
    const client = new Client({ name: 'http', version: '1' }, { experimentalTypedResults: true });
    onTestFinished(async () => {
        await client.close();
        await endpoint.close();
    });
    let calls = 0;
    await client.connect(
        new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
            maxResponseBytes: 8192,
            fetch: async (url, init) => {
                const request = new Request(url, init);
                if (request.headers.get('mcp-method') !== 'tools/call') return endpoint.fetch(request);
                calls++;
                const payload = 'x'.repeat(8193);
                return new Response(type === 'application/json' ? JSON.stringify(payload) : 'data: ' + payload + '\n\n', {
                    headers: { 'content-type': type }
                });
            }
        })
    );
    await expect(client.callToolValue(lookup, { timeout: 2500 })).rejects.toBeInstanceOf(ResourceLimitError);
    expect(calls).toBe(1);
});

it('rejects an in-band revision switch once stdio is pinned to a tool operation', async () => {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', 'typedServer.ts', '--stdio'],
        cwd: path.resolve(__dirname, '../__fixtures__')
    });
    onTestFinished(() => transport.close());
    await transport.start();
    const request = async (id: number, version: string) => {
        const reply = new Promise<unknown>((resolve, reject) => {
            transport.onmessage = message => {
                if ('id' in message && message.id === id) resolve(message);
            };
            transport.onerror = reject;
        });
        await transport.send({
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: {
                name: 'typed_notify',
                _meta: {
                    'io.modelcontextprotocol/protocolVersion': version,
                    'io.modelcontextprotocol/clientCapabilities': {},
                    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }
                }
            }
        });
        return reply;
    };
    await expect(request(1, 'draft-sep-3676')).resolves.toMatchObject({ result: { result: null } });
    await expect(request(2, '2026-07-28')).resolves.toMatchObject({ error: { code: -32_022 } });
    await expect(request(3, 'draft-sep-3676')).resolves.toMatchObject({ result: { result: null } });
}, 20_000);
