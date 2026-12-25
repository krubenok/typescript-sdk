# SEP-3676 unified typed tool results prototype

For one HTTP endpoint serving existing and draft clients, see the [SDK migration example](../../README.md#one-tool-for-released-clients-and-sep-3676).

This runnable [draft SEP](https://github.com/krubenok/modelcontextprotocol/blob/sep/unified-typed-tool-results/seps/3676-unified-typed-tool-results.md) experiment uses the SDK's Web Standard HTTP transport, with explicit handlers and a small consumer in place of the published tool codecs. The conformance fork currently calls 2026-07-28 its draft. The loopback fixture uses that tag solely to exercise the proposal. Do not advertise these results to existing peers.

From the SDK root with Node 24 and pnpm 10.26.1, run the tests and start the loopback fixture.

```sh
pnpm install --frozen-lockfile
cd packages/server
pnpm exec vitest run test/typed-results
pnpm exec tsx test/typed-results/start.ts
```

In the [matching conformance checkout](https://github.com/krubenok/conformance/tree/sep/unified-typed-tool-results), run the existing CLI in another terminal.

```sh
npm ci
npm run build
node dist/index.js server --url http://127.0.0.1:4317/mcp --scenario typed-results --spec-version draft
sdk=../typescript-sdk
node dist/index.js client --command "$sdk/node_modules/.bin/tsx --tsconfig $sdk/packages/server/tsconfig.json $sdk/packages/server/test/typed-results/probe.ts" --scenario typed-results-client --spec-version draft
```

Set `sdk` to your SDK checkout if the repositories are in different directories. The server scenario exercises a union branch reference, an explicit null, an empty query with integer ID columns, an image echo and both error channels. The client scenario observes discovery, checks both schemas independently, attempts registry shadowing and counts calls to detect retries.

Use `callValue` for native program values or `callRaw` for the runtime schema as well. Each invocation fetches a fresh definition, pins a private copy across input rounds and discards it on completion. The request function scopes a single cached discovery snapshot. A changed schema or tool replaces it. Each live schema object retains its own compiled validator and at most one runtime validator. Runtime identifiers are isolated from discovery and other calls. Use `prepareResult` to compile a discovered schema before first use. A string execution failure raises `ToolError`. A protocol failure remains a transport error. The prototype checks the draft version on the request and keeps the released codecs and deprecated sampling shape unchanged. Tasks and sampling replay are excluded.

The offline registry derives its five definitions from SDK content schemas. JSON size, depth, page and continuation limits bound prototype workloads. Run only against trusted test peers. Production integration still needs a designated revision, hardened schema compilation and regular expression limits, and host-specific media handling.

## Delivery and OpenCode evaluation

The `typed_log` fixture returns the SEP’s two-line build log as a successful string. Both conformance scenarios check that the newline survives and that the result is a string, even when the text describes a failed build. A direct chat host can pass the decoded string to the model without calling `JSON.stringify` a second time. The harness does not inspect host rendering.

The [PTC-Bench replay](https://github.com/krubenok/harbor/tree/1a1f8efbcaa2737d80d8251a818e05643dfdc0aa/induction/sep3676/ptc) pins [0752547](https://github.com/krubenok/typescript-sdk/commit/0752547), before the log fixture was added. [OpenCode](https://github.com/krubenok/opencode/blob/818a73471664b3724f550ca3d6cee4e5941e6262/packages/core/src/mcp/sep3676.ts) bundles the validator from `contract.ts` and uses its own HTTP adapter with the experimental `draft-sep-3676` tag. Its persistent Code Mode returns the native value by default. The optional `{ withSchema: true }` argument is handled locally by OpenCode. It does not change the MCP request. The evaluation servers are Python simulators. The TypeScript loopback client and server above are tested separately by conformance.

## Local limits

The HTTP client counts decoded bytes before JSON parsing. Its default is 16 MiB per response, including discovery. Set an independent application policy on either side of a call.

```ts
const request = httpClient(url, { maxResponseBytes: 32 * 1024 * 1024 });
const value = await callValue(request, 'typed_query', {}, { maxResultNodes: 100_000 });
```

Pass validation limits to `callValue` (fourth argument), `callRaw` (after the continuation callback), `readResult` (third argument), or `serve` (first argument). By default the SDK checks JSON depth (64, with root at zero), schema nodes (10,000) and schema characters (4,000,000). Configure these with `maxDepth`, `maxSchemaNodes` and `maxSchemaChars`. The advertised schema and the envelope including runtime schema and metadata each get a separate budget. The result shares the depth check and has optional `maxResultNodes` and `maxResultChars` limits. Each value including a container counts once. Characters count string values and object keys in UTF-16 code units.

Local exhaustion throws `ResourceLimitError`. A server that exhausts its own budget reports a server error. Neither side truncates values. The host controls how much of an accepted result enters model context.
