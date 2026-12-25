# `@modelcontextprotocol/client`

The MCP (Model Context Protocol) TypeScript client SDK. Build MCP clients that connect to MCP servers.

<!-- prettier-ignore -->
> [!WARNING]
> **v2 is the stable release line**, implementing the [2026-07-28 MCP spec](https://modelcontextprotocol.io/specification/2026-07-28). Migrating from v1? Start with the [migration guide](https://ts.sdk.modelcontextprotocol.io/v2/migration/).

<!-- prettier-ignore -->
> [!NOTE]
> This is **v2** of the MCP TypeScript SDK. It replaces the monolithic `@modelcontextprotocol/sdk` package from v1. See the **[migration guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/migration/upgrade-to-v2.md)** if you're coming from v1.

## Install

```bash
npm install @modelcontextprotocol/client
```

TypeScript ≥6.0 no longer auto-includes `@types/*` — add `"types": ["node"]` to your `tsconfig.json` `compilerOptions` (the published `.d.mts` references `Buffer`).

## Calling tools across protocol versions

On this branch, opt into [SEP-3676](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3676) on the client. The adopting revision is unassigned. Automatic discovery prefers `draft-sep-3676`, then follows the SDK's released-version negotiation. The [matching HTTP server](../server/README.md#one-tool-for-released-clients-and-sep-3676) enables the draft separately.

```ts
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const client = new Client({ name: 'catalog-reader', version: '1.0.0' }, { experimentalTypedResults: true });
await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost:3000/mcp')));
try {
    const tags = await client.callToolValue({ name: 'tags', arguments: { category: 'fruit' } });
    console.log(tags);
} finally {
    await client.close();
}
```

Choose one method per invocation. Each executes the tool.

- `callToolValue` returns the validated draft value without envelope metadata and throws `ToolError` for execution failures. Earlier revisions return `structuredContent` when present, otherwise a single text string or the content blocks. A 2025 object such as `{ result: ["apple"] }` stays intact because `result` could be a domain field.
- `callToolValueWithSchema` requires the draft and provides `{ result, resultSchema }` for a host that needs runtime type information. It throws the same `ToolError`. Give the program only `result`. Keep the schema in the host.
- `callToolTyped` requires the draft. It returns a validated `TypedToolResult` including `resultSchema`, optional `_meta` and `isError`. It rejects earlier revisions before invoking the tool.
- `callTool` preserves its existing API. On the draft the client presents strings directly, extracts schema-identified media into attachment blocks, and sets `structuredContent` to the native value on success. Keep any returned `_meta` in the host. Earlier servers supply their original presentation.

The SDK fetches all discovery pages before the draft call unless you pass a matching `toolDefinition` from the same connection, revision and authorization context. Refresh that definition after a listing or identity change. The client pins its own copy through input rounds, validates against both schemas and rejects mixed envelopes without replaying the tool. Use these methods for draft calls. A generic `request` cannot supply this validation boundary.

HTTP and stdio support the same opt-in. Configure `maxResponseBytes` on `StreamableHTTPClientTransport` for decoded HTTP response bytes or each SSE event. The draft defaults to 16 MiB. Earlier revisions retain their defaults. The stdio transport uses `maxBufferSize` (10 MiB by default). To bound validation and application workloads separately, pass limits such as `experimentalTypedResults: { maxDepth: 48, maxMediaBytes: 2_000_000 }`. No result character or node cap applies by default. A local budget failure raises `ResourceLimitError`. An oversized stdio frame closes the shared channel, so all pending calls receive that error. Values are never shortened to fit a budget.

See the [coverage map and limits](https://github.com/krubenok/typescript-sdk/blob/sep/unified-typed-tool-results/packages/server/test/typed-results/README.md) for executable examples, supported revisions and the host's responsibilities.

## Documentation

- **[Repository README](https://github.com/modelcontextprotocol/typescript-sdk#readme)** — overview, package layout, examples
- **[Client guide](https://ts.sdk.modelcontextprotocol.io/v2/clients/connect)** — connecting, calling tools, OAuth, and middleware
- **[API reference](https://ts.sdk.modelcontextprotocol.io/v2/)**
- **[MCP specification](https://modelcontextprotocol.io)**
