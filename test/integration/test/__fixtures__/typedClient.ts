import { Client, StreamableHTTPClientTransport, ToolError } from '@modelcontextprotocol/client';

const client = new Client({ name: 'typed-client', version: '1' }, { versionNegotiation: { mode: 'auto' } });
try {
    await client.connect(new StreamableHTTPClientTransport(new URL(process.argv[2]!)));
    if (client.getNegotiatedProtocolVersion() !== '2027-03-30') throw new Error('Typed results were not negotiated');
    const outcomes: Record<string, unknown> = {};
    const { tools } = await client.listTools();
    for (const { name } of tools) {
        if (name === 'report') continue;
        try {
            outcomes[name] = await client.callToolValue({ name });
        } catch (error) {
            outcomes[name] = error instanceof ToolError ? 'tool-error' : 'rejected';
        }
    }
    if (tools.some(tool => tool.name === 'pin')) {
        const refreshed = await client.listTools(undefined, { cacheMode: 'refresh' });
        const toolDefinition = refreshed.tools.find(tool => tool.name === 'pin');
        outcomes.pinAgain = await client.callToolValue({ name: 'pin' }, { toolDefinition });
    }
    await client.callToolValue({ name: 'report', arguments: outcomes });
} finally {
    await client.close();
}
