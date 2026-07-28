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
  @krubenok/mcp-apps-elicitation-client@0.1.0-preview.5
```

GitHub Packages requires an authentication token with `read:packages`, including for public npm
packages.

By default, `withAppElicitationClientCapabilities()` advertises both the SEP-3118 candidate shape and
the temporary gate required by
`Krubenok.ModelContextProtocol.Extensions.Apps.Elicitation@0.2.0-preview.1`:

```json
{
    "elicitation": { "form": {} },
    "extensions": {
        "io.modelcontextprotocol/ui": {
            "mimeTypes": ["text/html;profile=mcp-app"],
            "elicitation": {}
        },
        "io.modelcontextprotocol/ui-elicitation": {
            "requires": ["io.modelcontextprotocol/ui"]
        }
    }
}
```

The nested `io.modelcontextprotocol/ui.elicitation` setting is the canonical SEP-3118 candidate.
`io.modelcontextprotocol/ui-elicitation` is an early prototype identifier emitted only for short-term
cross-SDK compatibility and can be removed after SEP approval and migration of the public C# preview.
Its `requires` array is a compatibility hint, not normative SEP dependency semantics. The helper
preserves unrelated capabilities and extension settings, merges MIME and `requires` arrays without
duplicates, and is idempotent.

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

`adaptExtAppsBridge()` and the compatibility helpers below are structural adapters for
`@modelcontextprotocol/ext-apps@1.7.5`; they do not add a runtime dependency on ext-apps or force its
v1 MCP SDK peer into the TypeScript SDK 2.0 dependency graph.

Call `preserveAppElicitationCapability(bridge)` immediately after `new AppBridge(...)` and before
`bridge.connect(...)`. It replaces only the constructor-registered `ui/initialize` handler through
the private `_baseReplaceRequestHandler` seam and delegates to the original private `_oninitialize`
method with the bridge receiver. Its nested-passthrough zod schema preserves
`params.appCapabilities.elicitation` and unknown future fields in `appInfo`, `appCapabilities`,
and `params`, while the outer `{ method, params }` object strips unknown JSON-RPC envelope fields
identically to ext-apps 1.7.5. The replacement persists for the bridge lifetime. It throws
`TypeError` if either structural seam is unavailable. Remove this helper when the minimum ext-apps
version accepts and preserves the standardized elicitation capability itself.

After `connect()` starts, use `onAppInitialized(bridge, callback)` for race-safe readiness. It first
attaches the `initialized` listener, then checks the actual private `_initializedReceived` flag,
invokes the callback at most once, and returns a cleanup function. `hasReceivedAppInitialized()`
returns `true` only when that flag is present and exactly `true`; if the private flag is unavailable,
it returns `false` and `onAppInitialized()` remains event-only. Do not substitute
`getAppCapabilities()`: ext-apps populates capabilities during `ui/initialize`, before
`ui/notifications/initialized`, and resets `_initializedReceived` at the start of `connect()`.
`onAppInitialized()` still throws `TypeError` when the required event subscription API is
unavailable.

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
