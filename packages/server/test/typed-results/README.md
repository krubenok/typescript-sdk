# Unified typed tool results prototype

This runnable [draft SEP](https://github.com/krubenok/modelcontextprotocol/blob/sep/unified-typed-tool-results/seps/0000-unified-typed-tool-results.md) experiment uses the SDK's Web Standard HTTP transport, with explicit handlers and a small consumer in place of the published tool codecs. The conformance fork currently calls 2026-07-28 its draft. The loopback fixture uses that tag solely to exercise the proposal. Do not advertise these results to existing peers.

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

Use `callValue` for native program values or `callRaw` for the runtime schema as well. Each invocation fetches a fresh definition, pins a private copy across input rounds and discards it on completion. There is no shared cache or generated stub. A string execution failure raises `ToolError`. A protocol failure remains a transport error. The prototype checks the draft version on the request and keeps the released codecs and deprecated sampling shape unchanged. Tasks and sampling replay are excluded.

The offline registry derives its five definitions from SDK content schemas. JSON size, depth, page and continuation limits bound prototype workloads. Run only against trusted test peers. Production integration still needs a designated revision, hardened schema compilation and regular expression limits, and host-specific media handling.
