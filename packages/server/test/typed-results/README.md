# SEP-3676 reference implementation

These tests target [SEP-3676](https://github.com/krubenok/modelcontextprotocol/blob/ebe4380dec4d26226627a25a6666dd9fc0134c7a/seps/3676-unified-typed-tool-results.md) for the [planned `2027-03-30` revision](https://modelcontextprotocol.io/development/roadmap#next-release). The client uses `versionNegotiation` and the server advertises its `modernVersions`. The negotiated protocol version alone selects the tool contract. The fixtures exercise this SEP independently of other work planned for March.

Start with the [server migration example](../../README.md#one-tool-for-released-clients-and-sep-3676) and [client methods](../../../client/README.md#calling-tools-across-protocol-versions). The [tool catalog](../../../../test/integration/test/__fixtures__/typedTools.ts), [server](../../../../test/integration/test/__fixtures__/typedServer.ts) and [client](../../../../test/integration/test/__fixtures__/typedClient.ts) import the SDK's public packages. The fixtures supply data and report application-visible outcomes. The packages implement negotiation, framing, discovery, continuations, validation and delivery.

## Run against the conformance fork

Use Node 24 and pnpm 10.26.1. In the SDK checkout on `sep/unified-typed-tool-results`, run the following commands. Leave the loopback server running.

```sh
pnpm install --frozen-lockfile
pnpm --filter @modelcontextprotocol/core --filter @modelcontextprotocol/client --filter @modelcontextprotocol/server build
(cd packages/core-internal && pnpm exec vitest run test/validators/typedResults.test.ts)
(cd packages/client && pnpm exec vitest run test/client/responseLimit.test.ts)
(cd packages/server && pnpm exec vitest run test/typed-results)
(cd test/integration && pnpm exec vitest run test/client/typedResults.test.ts test/client/typedTransport.test.ts)
node_modules/.bin/tsx test/integration/test/__fixtures__/typedServer.ts
```

In a second terminal use the [conformance fork](https://github.com/krubenok/conformance/tree/sep/unified-typed-tool-results) on the same branch name. Adjust `sdk` to your checkout. The runner's `draft` switch selects these scenarios. Only these scenarios send `2027-03-30` in the HTTP header and request metadata.

```sh
sdk="$(cd ../typescript-sdk && pwd)"
npm ci
npm run build
node dist/index.js server --url http://127.0.0.1:4317/mcp --scenario typed-results --spec-version draft
node dist/index.js client --command "$sdk/node_modules/.bin/tsx $sdk/test/integration/test/__fixtures__/typedClient.ts" --scenario typed-results-client --spec-version draft
```

Each direction has 18 SEP checks and one wire-schema check. The [requirement manifest](https://github.com/krubenok/conformance/blob/sep/unified-typed-tool-results/src/seps/sep-3676.yaml) explains the individual checks, the union narrowing recommendation and the six areas where tests on one protocol exchange cannot establish compliance.

## Requirement coverage

The table abbreviates check IDs by dropping `sep-3676-`. The SDK tests below also cover behavior outside the two draft HTTP scenarios.

| Requirement                                | SDK implementation and tests                                                                                                                                                                                                                                                                                                                 | Conformance checks                                                                                                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Revision selection and discovery           | HTTP per-request selection, stdio connection pinning, discovery across pages and rejection of missing output schemas. The compatibility tests serve 2025-11-25, 2026-07-28 and 2027-03-30 with one registration.                                                                                                                             | `revision`, `discovery`, `dialect`, `client-fetch`, `client-version`                                                                                               |
| Fixed, nullable, union and dynamic success | `registerValueTool` infers fixed types. `registerTypedTool` accepts JSON Schema and an optional runtime schema. The SDK checks the instance against both, reusing one validator for identical schemas. It tries to narrow an unambiguous root union of at most 64 branches and can retain the full union when safe narrowing is unavailable. | `lookup`, `narrow`, `notify`, `log`, `query`, `record`, `empty`, `client-value`, `client-log`, `client-inline`, `client-dynamic`, `client-envelope`, `client-both` |
| Input rounds and changes to discovery      | The client snapshots a definition before sending. It reuses it through input rounds, refreshes for the next call and bypasses shared discovery storage on March calls. It never replays a side effect to fix invalid results.                                                                                                                | `pause`, `client-pin`, `client-refresh`, `client-once`                                                                                                             |
| Offline validation and media               | The bundled JSON Schema 2020-12 validator preloads all five MCP identifiers. It isolates schema documents, checks nested bindings and unused references, and rejects conflicting IDs, registry shadowing and unresolved targets. Audience restrictions apply to MCP results. Input blocks and domain records retain their own fields.        | `media`, `mixed`, `input-media`, `input-mixed`, `client-media`, `client-audience`, `client-isolation`, `client-offline`, `client-registry`                         |
| Errors                                     | Rejected arguments and execution failures produce a string and the exact string schema. Program callers catch `ToolError`. An unknown tool at the server produces JSON-RPC `-32602`. Other protocol, transport and local policy exceptions remain separate.                                                                                  | `execution-error`, `argument-error`, `unknown`, `client-error`, `client-bad-error`                                                                                 |

### Review alongside the wire checks

- [Shared validation tests](../../../core-internal/test/validators/typedResults.test.ts) cover recursion, schema budgets, offline references, JSON values, domain fields and MCP metadata. [Client transport tests](../../../client/test/client/responseLimit.test.ts) cover streamed UTF-8 and individual SSE events. [Server migration tests](compatibility.test.ts) cover the two earlier encodings and endpoints that serve only released versions.
- [Client integration](../../../../test/integration/test/client/typedResults.test.ts) covers discovery, cache isolation across principals and revisions, and pre-dispatch checks. [Transport integration](../../../../test/integration/test/client/typedTransport.test.ts) covers real stdio, HTTP, nested attachments, local resource failures and the protocol error channel. Applications generating stubs should invalidate them when listings or credentials change. Never reuse a supplied definition across those boundaries.
- A host can obtain the validated envelope with `callToolTyped` for trusted UI code. Pass only the value from `callToolValue` to programs. For rendering, `callTool` presents decoded strings and replaces schema-identified media with attachment references in the text. Leave `_meta` out of model context. The host must authorize each URI, attachment and action independently, limit what a program emits, and keep secrets out of error messages. An authorized iframe receives UI state through [ext-apps](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/draft/apps.mdx).
- The validation defaults bound depth (64), nodes per schema or envelope (10,000), characters (4,000,000), pattern length (1,024) and cumulative pattern input per validation (1,048,576). The result has separate optional `maxResultNodes`, `maxResultChars` and `maxMediaBytes` budgets. HTTP has a configurable response limit and stdio a configurable buffer. Hosts control model context independently. These budgets cannot preempt a single expensive JavaScript regular expression or cap all compilation time. Ajv requires dynamic code generation. For untrusted catalogs use isolation and an external deadline where appropriate.
- Task-augmented calls, deprecated sampling replay and a server formatting preference are outside this SEP. Earlier protocol revisions retain their existing tool and sampling formats.

## End-to-end evidence

The [PTC-Bench comparison](https://github.com/krubenok/harbor/blob/8655818c86e7d5c997493db7f50b92466f6acbf7/induction/sep3676/optimization/defaults.md) used OpenCode in persistent Code Mode with the public `Client` and `McpServer` on both arms. The [reproduction guide](https://github.com/krubenok/harbor/blob/8655818c86e7d5c997493db7f50b92466f6acbf7/induction/sep3676/optimization/reproduction.md) pins the [SDK revision used for live inference](https://github.com/krubenok/typescript-sdk/commit/c49337bc33cfa7f6685fb7f3409a3e35b065e60a). The original [package checks and offline replay](https://github.com/krubenok/harbor/tree/8655818c86e7d5c997493db7f50b92466f6acbf7/induction/sep3676/sdk-ptc) use the negotiation options from that pinned build. Use the fixtures above to verify the March target without model access. Model scores measure workflow quality. Use the checks above to verify protocol behavior.
