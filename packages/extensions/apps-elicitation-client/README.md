# Experimental MCP Apps elicitation client

`@krubenok/mcp-apps-elicitation-client` provides experimental TypeScript client, host, and app
conventions for [SEP-3118](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3118).
It targets `@modelcontextprotocol/client@2.0.0`.

Install from GitHub Packages:

```ini
# .npmrc
@krubenok:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

```sh
npm install @modelcontextprotocol/client@^2.0.0 \
  @krubenok/mcp-apps-elicitation-client@0.1.0-preview.3
```

GitHub Packages requires an authentication token with `read:packages`, including for public npm
packages.

The helper advertises the existing MCP Apps extension:

```json
{
    "elicitation": { "form": {} },
    "extensions": {
        "io.modelcontextprotocol/ui": {
            "mimeTypes": ["text/html;profile=mcp-app"],
            "elicitation": {}
        }
    }
}
```

Register one handler before connecting the client:

```ts
import { Client } from '@modelcontextprotocol/client';
import { registerAppElicitationClient, withAppElicitationClientCapabilities } from '@krubenok/mcp-apps-elicitation-client';

const client = new Client({ name: 'example-host', version: '0.1.0' }, { capabilities: withAppElicitationClientCapabilities() });

registerAppElicitationClient(client, {
    appHost: {
        async open({ client, request, resourceUri, signal }) {
            // Resolve resourceUri from this client/server connection, create or
            // select an explicitly bound MCP Apps bridge, and return the session.
            return openBoundAppBridge({ client, request, resourceUri, signal });
        }
    },
    renderNative: (request, signal) => renderOrdinaryForm(request.params, signal)
});
```

The same handler receives legacy push-style requests and embedded MRTR requests. If resource
loading, app initialization, bridge negotiation, or app response validation fails, it invokes the
native renderer with the unchanged complete schema.

`adaptExtAppsBridge()` and `registerAppElicitationApp()` provide structural adapters for the current
MCP Apps SDK without forcing its v1 MCP SDK peer into the TypeScript SDK 2.0 dependency graph.
`registerAppElicitationApp()` also scopes a compatibility workaround for
`@modelcontextprotocol/ext-apps@1.7.5`, whose request-handler guard rejects `elicitation/create`
before registration. It bypasses only that method during registration, delegates every other
capability check, and immediately restores the original guard. This workaround can be removed when
the minimum supported ext-apps version accepts `elicitation/create`.
`AppElicitationHost.open()` may create a new bridge or select an existing one, but the returned
session must be explicitly bound to the originating MCP client connection, elicitation request, and
`resourceUri`.

The [cross-SDK example](../../../examples/apps-elicitation-interop) runs this TypeScript client
against the C# reference server. It exercises capability discovery, MRTR auto-fulfillment, resource
loading, schema validation, opaque `requestState` echo, and the final retry.

This is an unofficial public prototype, not an adopted MCP extension or an official SDK package.
