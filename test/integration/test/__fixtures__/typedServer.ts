import { createServer } from 'node:http';

import { createMcpHandler } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

import { typedTools } from './typedTools';

if (process.argv.includes('--stdio')) {
    serveStdio(() => typedTools(), { experimentalTypedResults: !process.argv.includes('--released') });
} else {
    const endpoint = createMcpHandler(() => typedTools(), { experimentalTypedResults: true });
    const port = Number(process.env.PORT ?? 4317);
    createServer(async (req, res) => {
        try {
            if (req.method !== 'POST' || req.url !== '/mcp') return void res.writeHead(404).end();
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk);
            const headers = new Headers();
            for (const [name, values] of Object.entries(req.headersDistinct)) for (const value of values ?? []) headers.append(name, value);
            const reply = await endpoint.fetch(
                new Request('http://127.0.0.1:' + port + '/mcp', { method: 'POST', headers, body: Buffer.concat(chunks) })
            );
            res.writeHead(reply.status, Object.fromEntries(reply.headers)).end(await reply.text());
        } catch {
            res.writeHead(500).end();
        }
    }).listen(port, '127.0.0.1');
}
