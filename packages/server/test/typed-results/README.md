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
```

The six scenario checks and the wire check should pass. The lookup returns zero through an offline reference to a union branch in the listing. Calling it with `{ "fail": true }` instead produces a string error. The notification returns explicit null. The dynamic query returns an empty array with a concrete integer item schema.

For a consumer, retain the listed tool for the duration of a call. Pass its output schema and the inner JSON-RPC result to `readResult`. Use the returned `.result` as the program value or inspect `.resultSchema` when the data is ambiguous. ToolError represents an execution failure. JSON-RPC errors stay outside this adapter. See contract.test.ts for a complete round trip.

The built-in registry models required media and resource fields. Production integration still needs generated revision-specific definitions, schema compilation limits, SDK version dispatch, and host decisions about media rendering and replay. This fixture accepts trusted local test traffic only.
