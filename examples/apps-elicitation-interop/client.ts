/**
 * Cross-SDK wire test for a TypeScript 2.0.0 client and the C# SEP-3118
 * AppElicitationServer sample.
 *
 * The small host below is deliberately headless: it resolves the resource
 * through the originating client, creates a request/resource-bound session,
 * negotiates appCapabilities.elicitation, and returns the value that the
 * sample app would submit. A graphical host can replace this seam with a real
 * MCP Apps bridge via adaptExtAppsBridge().
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
    MCP_APP_HTML_MIME_TYPE,
    registerAppElicitationClient,
    withAppElicitationClientCapabilities
} from '@krubenok/mcp-apps-elicitation-client';

const endpoint = new URL(process.argv[2] ?? 'http://localhost:5100/mcp');
const client = new Client(
    { name: 'typescript-app-elicitation-interop-client', version: '0.1.0' },
    {
        versionNegotiation: { mode: { pin: '2026-07-28' } },
        capabilities: withAppElicitationClientCapabilities()
    }
);

registerAppElicitationClient(client, {
    appHost: {
        async open({ client: originatingClient, request, resourceUri }) {
            const resource = await originatingClient.readResource({ uri: resourceUri });
            const appHtml = resource.contents.find(
                content => 'text' in content && content.mimeType?.toLowerCase() === MCP_APP_HTML_MIME_TYPE
            );
            if (appHtml === undefined) {
                throw new TypeError(`The bound resource ${resourceUri} did not contain MCP App HTML`);
            }
            if (request.params.mode !== 'form') {
                throw new TypeError('This example app only handles form elicitations');
            }
            return {
                getAppCapabilities: () => ({ elicitation: {} }),
                requestElicitation: async () => ({
                    action: 'accept',
                    content: { confirmed: true, selectedManagerId: 'mgr-priya' }
                }),
                close: () => undefined
            };
        }
    },
    renderNative: async request => {
        if (request.params.mode === 'url') return { action: 'accept' };
        return {
            action: 'accept',
            content: { confirmed: true, selectedManagerId: 'mgr-priya' }
        };
    }
});

await client.connect(new StreamableHTTPClientTransport(endpoint));
try {
    const result = await client.callTool({ name: 'assign_account_manager', arguments: {} });
    const text = result.content?.[0]?.type === 'text' ? result.content[0].text : '';
    if (text !== 'Assigned Contoso to mgr-priya.') {
        throw new Error(`Unexpected cross-SDK result: ${text || JSON.stringify(result)}`);
    }
    console.log(text);
} finally {
    await client.close();
}
