# `@modelcontextprotocol/client`

The MCP (Model Context Protocol) TypeScript client SDK. Build MCP clients that connect to MCP servers.

> **This is v2 of the MCP TypeScript SDK, the stable release line**, implementing the [2026-07-28 MCP spec](https://modelcontextprotocol.io/specification/2026-07-28). It replaces the single `@modelcontextprotocol/sdk` package from v1. Start with the [documentation](https://ts.sdk.modelcontextprotocol.io/v2/); coming from v1, see the [migration guide](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2). Found a problem? [Open an issue](https://github.com/modelcontextprotocol/typescript-sdk/issues/new?template=v2-feedback.yml).

## Install

```bash
npm install @modelcontextprotocol/client
```

TypeScript ≥6.0 no longer auto-includes `@types/*` — add `"types": ["node"]` to your `tsconfig.json` `compilerOptions` (the published `.d.mts` references `Buffer`).

## Calling tools across protocol versions

The SDK selects [typed tool results](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3676) when it negotiates the [March 2027 release target](https://modelcontextprotocol.io/development/roadmap#next-release), `2027-03-30`. With `mode: 'auto'`, the client prefers March, negotiates `2026-07-28` with July servers and can still use `initialize` with legacy servers. See the [matching server example](../server/README.md#one-tool-for-released-clients-and-sep-3676).

```ts
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const client = new Client({ name: 'catalog-reader', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost:3000/mcp')));
try {
    const tags = await client.callToolValue({ name: 'tags', arguments: { category: 'fruit' } });
    console.log(tags);
} finally {
    await client.close();
}
```

Omitting `versionNegotiation` keeps the default legacy handshake. To require March, use `versionNegotiation: { mode: { pin: '2027-03-30' } }`. A server that lacks that revision fails discovery before any tool runs. To restrict automatic negotiation, supply `supportedProtocolVersions` in preference order, including any supported legacy revisions.

In `auto` mode the HTTP client sends `server/discover` using July when available so older HTTP transports can read the request. If the server offers both revisions, the client uses March for subsequent requests. A March-only server can return `-32022` with its supported version and the client repeats discovery at March. A version mismatch never triggers a second tool invocation.

Choose one method per invocation. Each executes the tool.

- `callToolValue` returns the validated March value and throws `ToolError` for execution failures. Earlier revisions return `structuredContent` when present, otherwise a single text string or the content blocks. Program delivery strips MCP metadata from blocks and embedded resources. A 2025 object such as `{ result: ["apple"] }` stays intact because `result` could be a domain field.
- `callToolValueWithSchema` requires March and provides `{ result, resultSchema }` for a host that needs runtime type information. It throws the same `ToolError`. Give the program only `result`. Keep the schema in the host.
- `callToolTyped` requires March. It returns a validated `TypedToolResult` including `resultSchema`, optional `_meta` and `isError`. It rejects earlier revisions before invoking the tool.
- `callTool` preserves its existing API. On March calls the client presents strings directly, extracts schema-identified media into attachment blocks, and sets `structuredContent` to the native value on success. Keep any returned `_meta` in the host. Earlier servers supply their original presentation.

The SDK fetches all discovery pages before a typed call unless you pass a matching `toolDefinition` from the same connection, revision and authorization context. Refresh that definition after a listing or identity change. The client pins its own copy through input rounds and validates against both schemas. A malformed terminal result raises `SdkError` with code `SdkErrorCode.InvalidResult` without replaying the tool. Use these methods for typed calls. A generic `request` cannot supply this validation boundary.

Typed calls use automatic input rounds. Leave `inputRequired.autoFulfill` enabled and omit `allowInputRequired`. If the connection changes while handling an input request, the SDK stops the call. Outgoing `tools/call` middleware can edit arguments for the same tool. On March calls, `next` returns the validated typed envelope before the client projects it for chat or program use. Middleware that reads `content` should check the negotiated revision first.

HTTP and stdio use the same negotiation settings. Configure `maxResponseBytes` on `StreamableHTTPClientTransport` for decoded HTTP response bytes or each SSE event. March defaults to 16 MiB. Earlier revisions retain their defaults. The stdio transport uses `maxBufferSize` (10 MiB by default). To bound validation and application workloads separately, pass limits such as `typedResultLimits: { maxDepth: 48, maxMediaBytes: 2_000_000 }`. No result character or node cap applies by default. A local budget failure raises `ResourceLimitError`. An oversized stdio frame closes the shared channel, so all pending calls receive that error. Values are never shortened to fit a budget.

See the [coverage map and limits](https://github.com/krubenok/typescript-sdk/blob/sep/unified-typed-tool-results/packages/server/test/typed-results/README.md) for executable examples, supported revisions and the host's responsibilities.

## Documentation

- **[Repository README](https://github.com/modelcontextprotocol/typescript-sdk#readme)** — overview, package layout, examples
- **[Client guide](https://ts.sdk.modelcontextprotocol.io/v2/clients/connect)** — connecting, calling tools, OAuth, and middleware
- **[API reference](https://ts.sdk.modelcontextprotocol.io/v2/)**
- **[MCP specification](https://modelcontextprotocol.io)**
