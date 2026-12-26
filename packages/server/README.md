# `@modelcontextprotocol/server`

The MCP (Model Context Protocol) TypeScript server SDK. Build MCP servers that expose tools, resources, and prompts.

> **This is v2 of the MCP TypeScript SDK, the stable release line**, implementing the [2026-07-28 MCP spec](https://modelcontextprotocol.io/specification/2026-07-28). It replaces the single `@modelcontextprotocol/sdk` package from v1. Start with the [documentation](https://ts.sdk.modelcontextprotocol.io/v2/); coming from v1, see the [migration guide](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2). Found a problem? [Open an issue](https://github.com/modelcontextprotocol/typescript-sdk/issues/new?template=v2-feedback.yml).

## Install

```bash
npm install @modelcontextprotocol/server
```

TypeScript ≥6.0 no longer auto-includes `@types/*` — add `"types": ["node"]` to your `tsconfig.json` `compilerOptions` (the published `.d.mts` references `Buffer`).

Optional framework adapters: [`@modelcontextprotocol/express`](https://www.npmjs.com/package/@modelcontextprotocol/express), [`@modelcontextprotocol/fastify`](https://www.npmjs.com/package/@modelcontextprotocol/fastify), [`@modelcontextprotocol/hono`](https://www.npmjs.com/package/@modelcontextprotocol/hono),
[`@modelcontextprotocol/node`](https://www.npmjs.com/package/@modelcontextprotocol/node).

## One tool for released clients and SEP-3676

The [March 2027 release target](https://modelcontextprotocol.io/development/roadmap#next-release) uses [typed tool results](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3676) on `2027-03-30`. The HTTP and stdio entry points continue to serve `2026-07-28` and legacy clients by default. After reviewing the tools on an endpoint, list the modern revisions it serves in `modernVersions`. Discovery and version errors report exactly that list. The `legacy` option controls the earlier handshake separately.

Use `registerValueTool` to return the domain value once. The SDK infers the handler's input and return types from the schemas.

```ts
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';

export const endpoint = createMcpHandler(
    () => {
        const server = new McpServer({ name: 'catalog', version: '1.0.0' });
        server.registerValueTool(
            'tags',
            {
                inputSchema: z.object({ category: z.string() }),
                outputSchema: z.array(z.string()),
                legacyContent: tags => [{ type: 'text', text: tags.join(', ') }]
            },
            ({ category }) => (category === 'fruit' ? ['apple', 'pear'] : [])
        );
        return server;
    },
    { modernVersions: ['2027-03-30', '2026-07-28'] }
);
```

Omit `legacyContent` for plain strings and JSON text for other values. Supply it to preserve an existing summary or rich content blocks. It runs only for earlier revisions. For the fruit example, discovery and calls agree on each revision.

| Revision   | Advertised output    | Completed result                                                         |
| ---------- | -------------------- | ------------------------------------------------------------------------ |
| 2025-11-25 | Object with `result` | `content` plus `structuredContent: { result: ["apple", "pear"] }`        |
| 2026-07-28 | Array of strings     | `content` plus `structuredContent: ["apple", "pear"]`                    |
| 2027-03-30 | Array of strings     | `result: ["apple", "pear"]` plus the advertised schema as `resultSchema` |

**Migrating existing tools.** Keep `registerTool` if you already return `content` and `structuredContent`. Before serving March, review every tool with an output schema. March exposes its entire structured value to programs and potentially models. Move private UI data into `_meta`. The SDK preserves `_meta` separately and discards the legacy presentation on March calls. For execution errors, use a safe first text block or throw a safe message. A failed call never triggers a retry on another revision.

Tools without a convertible `outputSchema` remain available to earlier clients only. To migrate a text-only tool, register it with `outputSchema: z.string()` and return the string from a value handler. Use an `McpServer` factory for March. For stdio pass that factory to `serveStdio(factory, { modernVersions: ['2027-03-30', '2026-07-28'] })` from `@modelcontextprotocol/server/stdio`. The revision is pinned for the connection. For HTTP the SDK selects the revision per request.

**Dynamic tools and existing catalogs.** Use `registerTypedTool` when the tool definition is already JSON Schema or the server has a more specific schema after execution. The handler receives validated arguments. It can return a value and a per-call schema, include host metadata, or ask for more input before completing.

```ts
server.registerTypedTool('list_rows', { inputSchema: { type: 'object' }, outputSchema: {} }, () => ({
    result: [],
    resultSchema: {
        type: 'array',
        items: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] }
    }
}));
```

Omit `resultSchema` to reuse the advertised schema or let the SDK narrow an unambiguous root union. The server checks the actual result against both schemas. To set local budgets pass `typedResultLimits` to the `McpServer` constructor. See the [conformance fixtures and coverage map](https://github.com/krubenok/typescript-sdk/blob/sep/unified-typed-tool-results/packages/server/test/typed-results/README.md) for errors, media, dynamic results and input rounds.

## Documentation

- **[Repository README](https://github.com/modelcontextprotocol/typescript-sdk#readme)** — overview, package layout, examples
- **[Server guide](https://ts.sdk.modelcontextprotocol.io/v2/servers/tools)** — tools, resources, prompts, and the rest of the server surface
- **[Serving guide](https://ts.sdk.modelcontextprotocol.io/v2/serving/http)** — stdio, HTTP, the framework adapters, sessions, and authorization
- **[API reference](https://ts.sdk.modelcontextprotocol.io/v2/)**
- **[MCP specification](https://modelcontextprotocol.io)**
