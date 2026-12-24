import { createServer } from 'node:http';

import { WebStandardStreamableHTTPServerTransport } from '../../src/server/streamableHttp';
import type { ValidationLimits } from './contract';
import { call, ResourceLimitError, revision, tools } from './contract';

// Isolate the proposed wire shape from the released tools/call codecs.
export async function handle(request: Request, limits?: ValidationLimits): Promise<Response> {
    const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        supportedProtocolVersions: [revision]
    });
    transport.onmessage = message => {
        if (!('method' in message && 'id' in message)) return;
        const { id, method, params } = message;
        const sendError = (code: number, detail: string) => transport.send({ jsonrpc: '2.0', id, error: { code, message: detail } });
        try {
            if (
                request.headers.get('MCP-Protocol-Version') !== revision ||
                params?._meta?.['io.modelcontextprotocol/protocolVersion'] !== revision
            )
                return void sendError(-32_602, 'Expected the negotiated draft version');
            if (method === 'tools/call' && !tools.some(tool => tool.name === params?.name)) return void sendError(-32_602, 'Unknown tool');
            const result =
                method === 'tools/list'
                    ? { resultType: 'complete', cacheScope: 'private', ttlMs: 0, tools }
                    : method === 'tools/call'
                      ? call(String(params?.name), params?.arguments ?? {}, limits)
                      : method === 'server/discover'
                        ? { resultType: 'complete', supportedVersions: [revision], capabilities: { tools: {} } }
                        : undefined;
            if (!result) return void sendError(-32_601, 'Unknown method');
            void transport.send({ jsonrpc: '2.0', id, result });
        } catch (error) {
            if (error instanceof ResourceLimitError) return void sendError(-32_603, 'Server resource limit exceeded');
            void sendError(-32_603, 'Invalid server result');
        }
    };
    await transport.start();
    return transport.handleRequest(request);
}

export function serve(limits?: ValidationLimits) {
    return createServer(async (req, res) => {
        try {
            if (req.method !== 'POST' || req.url !== '/mcp') return void res.writeHead(404).end();
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk);
            const response = await handle(
                new Request('http://127.0.0.1/mcp', {
                    method: 'POST',
                    headers: new Headers(
                        req.headersDistinct
                            ? Object.entries(req.headersDistinct).flatMap(([key, values]) =>
                                  (values ?? []).map((value): [string, string] => [key, value])
                              )
                            : {}
                    ),
                    body: Buffer.concat(chunks)
                }),
                limits
            );
            res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
        } catch {
            res.writeHead(500).end();
        }
    });
}
