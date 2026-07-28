# TypeScript client to C# server interoperability

This example proves that the TypeScript 2.0.0 client package can fulfill the
app-enhanced `input_required` result produced by the C# reference implementation.
Both sides use the integrated `io.modelcontextprotocol/ui` shape proposed by
[SEP-3118](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3118).

Start the C# sample from the corresponding branch of
[`krubenok/csharp-sdk`](https://github.com/krubenok/csharp-sdk):

```sh
dotnet run --project samples/AppElicitationServer/AppElicitationServer.csproj
```

Then run:

```sh
pnpm --filter @mcp-examples/apps-elicitation-interop client:csharp
```

The client loads `ui://portfolio/assign-manager` through the originating MCP
connection, creates a bridge session bound to that request and resource, and
returns an accepted result. The MCP 2.0.0 client automatically echoes the
opaque `requestState` and sends the bare `inputResponses` value on its retry.

The included host is headless so the example is deterministic. A graphical
host replaces its returned session with `adaptExtAppsBridge(realBridge)`;
protocol behavior is unchanged.
