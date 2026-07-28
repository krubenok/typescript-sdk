# Experimental MCP Apps elicitation server

`@krubenok/mcp-apps-elicitation-server` provides experimental TypeScript server conventions for
[SEP-3118](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3118). It targets
`@modelcontextprotocol/server@2.0.0` and the MCP `2026-07-28` MRTR flow.

Install from GitHub Packages:

```ini
# .npmrc
@krubenok:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

```sh
npm install @modelcontextprotocol/server@^2.0.0 \
  @krubenok/mcp-apps-elicitation-server@0.1.0-preview.2
```

GitHub Packages requires an authentication token with `read:packages`, including for public npm
packages.

The package extends the existing `io.modelcontextprotocol/ui` capability. It does not introduce a
second extension identifier. A complete core form schema is always retained, so clients without
MCP Apps elicitation support receive a normal elicitation.

```ts
import { acceptedContent } from '@modelcontextprotocol/server';
import { appElicitationInputRequired, effectiveClientCapabilities } from '@krubenok/mcp-apps-elicitation-server';

server.registerTool('assign-manager', {}, async (_args, ctx) => {
    const accepted = acceptedContent(ctx.mcpReq.inputResponses, 'manager-assignment');
    if (accepted === undefined) {
        return appElicitationInputRequired({
            inputKey: 'manager-assignment',
            params: {
                message: 'Choose a manager.',
                requestedSchema: {
                    type: 'object',
                    properties: {
                        confirmed: { type: 'boolean' },
                        selectedManagerId: { type: 'string' }
                    },
                    required: ['confirmed', 'selectedManagerId']
                }
            },
            clientCapabilities: effectiveClientCapabilities(server.server, ctx),
            resourceUri: 'ui://portfolio/assign-manager',
            requestState: 'assign-manager:v1'
        });
    }

    return { content: [{ type: 'text', text: String(accepted.selectedManagerId) }] };
});
```

`effectiveClientCapabilities()` prefers the request-scoped capability envelope used by stateless
2026-07-28 requests and falls back to the legacy session capabilities. Consequently, the same tool
implementation works with both the MRTR path and older stateful clients.

The package is wire-compatible with the integrated C# implementation: both use the unchanged
`elicitation/create` request, `_meta.ui.resourceUri`, and ordinary bare `inputResponses` values.

This is an unofficial public prototype, not an adopted MCP extension or an official SDK package.
