import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/core-internal';
import { expect, it, vi } from 'vitest';
import { z } from 'zod/v4';

import { createMcpHandler, McpServer } from '../../src';

const march = '2027-03-30';
const july = '2026-07-28';
const legacy = '2025-11-25';

it('checks value handlers against both the accepted input and the advertised output type', () => {
    const server = new McpServer({ name: 'types', version: '1' });
    server.registerValueTool('nullable', { outputSchema: z.string().nullable() }, () => null);
    // @ts-expect-error undefined cannot be a JSON value, even for an optional schema
    server.registerValueTool('missing', { outputSchema: z.string().optional() }, () => undefined);
    // @ts-expect-error a number cannot be passed back through the string validator
    server.registerValueTool('transform', { outputSchema: z.string().transform(Number) }, () => 42);
});

function setup(modernVersions?: string[]) {
    const calls = vi.fn();
    const format = vi.fn((rows: number[]) => [{ type: 'text' as const, text: rows.join(', ') }]);
    const endpoint = createMcpHandler(
        () => {
            const server = new McpServer({ name: 'test', version: '1' });
            server.registerValueTool(
                'rows',
                {
                    inputSchema: z.object({ id: z.number() }),
                    outputSchema: z.array(z.number()),
                    legacyContent: format
                },
                async ({ id }) => {
                    calls();
                    if (id < 0) throw new Error('Invalid id');
                    return [id, id + 1];
                }
            );
            server.registerValueTool('log', { outputSchema: z.string() }, () => 'a\nb');
            server.registerValueTool('empty', { outputSchema: z.null() }, () => null);
            server.registerTool('existing', { outputSchema: z.object({ ok: z.boolean() }) }, () => ({
                content: [{ type: 'text', text: 'saved' }],
                structuredContent: { ok: false },
                _meta: { ui: 'private' }
            }));
            server.registerTool('text', {}, () => ({ content: [{ type: 'text', text: 'hello' }] }));
            return server;
        },
        { modernVersions }
    );
    async function rpc(version: string, method = 'tools/call', name = 'rows', id = 0, header = version) {
        const modern = version !== legacy;
        const call = method === 'tools/call';
        const response = await endpoint.fetch(
            new Request('http://localhost/mcp', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json, text/event-stream',
                    'MCP-Protocol-Version': header,
                    'Mcp-Method': method,
                    ...(call ? { 'Mcp-Name': name } : {})
                },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method,
                    params: {
                        ...(call ? { name, arguments: { id } } : {}),
                        ...(method === 'initialize'
                            ? { protocolVersion: version, clientInfo: { name: 'legacy', version: '1' }, capabilities: {} }
                            : {}),
                        ...(modern
                            ? {
                                  _meta: {
                                      [PROTOCOL_VERSION_META_KEY]: version,
                                      [CLIENT_INFO_META_KEY]: { name: 'test', version: '1' },
                                      [CLIENT_CAPABILITIES_META_KEY]: {}
                                  }
                              }
                            : {})
                    }
                })
            })
        );
        const text = await response.text();
        return JSON.parse(
            text.startsWith('{')
                ? text
                : (text
                      .split('\n')
                      .find(line => line.startsWith('data:'))
                      ?.slice(5) ?? text)
        ) as {
            result: {
                tools: { name: string; outputSchema: Record<string, unknown> }[];
                supportedVersions: string[];
                [key: string]: unknown;
            };
            error?: { code: number };
        };
    }
    return { rpc, calls, format, endpoint };
}

it('rejects empty, legacy and unknown modern version lists before serving', () => {
    for (const versions of [[], [legacy], [march, '2099-01-01']]) {
        expect(() => setup(versions)).toThrow('modernVersions');
    }
});

it('uses the same version snapshot for discovery and unsupported version errors', async ({ onTestFinished }) => {
    const versions = [march, march];
    const { rpc, endpoint } = setup(versions);
    onTestFinished(() => endpoint.close());
    versions.push(july);
    expect((await rpc(march, 'server/discover')).result.supportedVersions).toEqual([march]);
    expect((await rpc(july)).error).toMatchObject({ code: -32_022, data: { supported: [march] } });
});

it('negotiates discovery and projects one value per request across all three revisions', async ({ onTestFinished }) => {
    const { rpc, calls, format, endpoint } = setup([march, july]);
    onTestFinished(() => endpoint.close());
    const initialized = await rpc(legacy, 'initialize');
    expect(initialized.result.protocolVersion).toBe(legacy);
    const discovery = await rpc(july, 'server/discover');
    expect(discovery.result.supportedVersions).toEqual([march, july]);
    const [old, current, typed] = await Promise.all([rpc(legacy, 'tools/list'), rpc(july, 'tools/list'), rpc(march, 'tools/list')]);
    expect(old.result.tools[0]?.outputSchema).toMatchObject({ type: 'object', properties: { result: { type: 'array' } } });
    expect(current.result.tools[0]?.outputSchema.type).toBe('array');
    expect(typed.result.tools[0]?.outputSchema.type).toBe('array');
    expect(typed.result.tools.map(t => t.name)).not.toContain('text');
    expect(current.result.tools.map(t => t.name)).toContain('text');
    const [a, b, c] = await Promise.all([rpc(legacy), rpc(july), rpc(march)]);
    expect(a.result).toMatchObject({ structuredContent: { result: [0, 1] }, content: [{ type: 'text', text: '0, 1' }] });
    expect(b.result).toMatchObject({ structuredContent: [0, 1], content: [{ type: 'text', text: '0, 1' }] });
    for (const reply of [a, b]) {
        expect(reply.result).not.toHaveProperty('result');
        expect(reply.result).not.toHaveProperty('resultSchema');
    }
    const rows = typed.result.tools[0];
    if (!rows) throw new Error('Missing typed tool');
    expect(c.result).toMatchObject({ result: [0, 1], resultSchema: rows.outputSchema });
    expect(calls).toHaveBeenCalledTimes(3);
    expect(format).toHaveBeenCalledTimes(2);
});

it('honors existing output and metadata, raw strings and null', async ({ onTestFinished }) => {
    const { rpc, endpoint } = setup([march, july]);
    onTestFinished(() => endpoint.close());
    const original = await rpc(legacy, 'tools/call', 'existing');
    expect(original.result).toMatchObject({
        content: [{ text: 'saved' }],
        structuredContent: { ok: false }
    });
    const upgraded = await rpc(march, 'tools/call', 'existing');
    const typed = upgraded.result;
    expect(typed).toMatchObject({ result: { ok: false }, _meta: { ui: 'private' } });
    expect(typed).not.toHaveProperty('content');
    expect(typed).not.toHaveProperty('structuredContent');
    const log = await rpc(july, 'tools/call', 'log');
    expect(log.result).toMatchObject({ content: [{ text: 'a\nb' }], structuredContent: 'a\nb' });
    const typedLog = await rpc(march, 'tools/call', 'log');
    expect(typedLog.result.result).toBe('a\nb');
    const typedEmpty = await rpc(march, 'tools/call', 'empty');
    expect(typedEmpty.result.result).toBeNull();
    const legacyEmpty = await rpc(legacy, 'tools/call', 'empty');
    expect(legacyEmpty.result).toMatchObject({
        content: [{ text: 'null' }],
        structuredContent: { result: null }
    });
});

it('rejects unknown, mixed and unconfigured versions before executing a tool', async ({ onTestFinished }) => {
    const { rpc, endpoint, calls } = setup([march, july]);
    const disabled = setup();
    onTestFinished(async () => {
        await endpoint.close();
        await disabled.endpoint.close();
    });
    const off = await disabled.rpc(march);
    expect(off.error?.code).toBe(-32_022);
    const unknown = await rpc('2099-01-01');
    expect(unknown.error?.code).toBe(-32_022);
    const mismatch = await rpc(march, 'tools/call', 'rows', 0, july);
    expect(mismatch.error).toBeDefined();
    const untyped = await rpc(march, 'tools/call', 'text');
    expect(untyped.error?.code).toBe(-32_602);
    expect(calls).not.toHaveBeenCalled();
    expect(disabled.calls).not.toHaveBeenCalled();
});

it('uses the negotiated error shape without replaying the invocation', async ({ onTestFinished }) => {
    const { rpc, endpoint, calls } = setup([march, july]);
    onTestFinished(() => endpoint.close());
    const failure = await rpc(march, 'tools/call', 'rows', -1);
    const typed = failure.result;
    expect(typed).toMatchObject({ isError: true, result: 'Invalid id', resultSchema: { type: 'string' } });
    expect(typed).not.toHaveProperty('content');
    const oldFailure = await rpc(legacy, 'tools/call', 'rows', -1);
    expect(oldFailure.result).toMatchObject({ isError: true, content: [{ text: 'Invalid id' }] });
    expect(calls).toHaveBeenCalledTimes(2);
});
